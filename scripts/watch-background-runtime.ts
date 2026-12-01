// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBackgroundWorkers } from "./prepare-background-runtime";

/** Watch source dependencies, never runtime data or generated worker files. */
export function watchBackgroundRuntime(
  output: string,
  initialInputs: string[]
) {
  return watchBuildInputs(initialInputs, {
    async rebuild() {
      const result = await buildBackgroundWorkers(output);
      if (result.changed) {
        await Bun.write(path.join(output, ".dev-revision"), String(Date.now()));
        console.info("[Backend] 构建完成，正在重启后端");
      }
      return result.inputs;
    },
    label: "Backend",
  });
}

/** Serialize source builds and retain directory watches when an import is temporarily broken. */
export function watchBuildInputs(
  initialInputs: string[],
  options: {
    rebuild(): Promise<string[]>;
    label: string;
    sourceRoots?: string[];
  }
) {
  const watchers = new Map<
    string,
    { watcher: FSWatcher; recursive: boolean }
  >();
  let inputs = new Set(initialInputs.map((input) => path.resolve(input)));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const sourceRoots =
    options.sourceRoots ??
    ["src/backend", "src/background-runtime", "src/llm-apis", "src/shared"].map(
      (directory) => path.join(root, directory)
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let building = false;
  let dirty = false;
  let closed = false;
  function updateWatchers(next: string[]) {
    inputs = new Set(next.map((input) => path.resolve(input)));
    const candidates = [
      ...sourceRoots,
      ...next
        .filter((input) => /\.[cm]?[jt]sx?$/.test(input))
        .map((input) => path.dirname(path.resolve(input))),
    ].sort((a, b) => a.length - b.length);
    const directories = new Map<string, boolean>();
    for (const candidate of candidates) {
      if (
        ![...directories.keys()].some(
          (parent) =>
            candidate === parent || candidate.startsWith(parent + path.sep)
        )
      )
        directories.set(candidate, true);
    }
    // Config inputs at repository root get a shallow watcher, keeping data/output trees out of scope.
    for (const input of inputs) {
      const directory = path.dirname(input);
      if (
        ![...directories].some(
          ([parent, recursive]) =>
            directory === parent ||
            (recursive && directory.startsWith(parent + path.sep))
        )
      )
        directories.set(directory, false);
    }
    for (const [directory, entry] of watchers) {
      if (
        !directories.has(directory) ||
        directories.get(directory) !== entry.recursive
      ) {
        entry.watcher.close();
        watchers.delete(directory);
      }
    }
    for (const [directory, recursive] of directories) {
      if (watchers.has(directory)) continue;
      const watcher = watch(directory, { recursive }, (event, filename) => {
        if (filename) {
          const knownInput = inputs.has(path.resolve(directory, filename));
          if (!recursive && !knownInput) return;
          const parts = filename.split(/[\\/]/);
          if (
            parts.some((part) =>
              [
                "node_modules",
                ".git",
                ".tmp",
                ".dev-data",
                "target",
                "dist",
                "__tests__",
              ].includes(part)
            )
          )
            return;
          if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(filename)) return;
          // Bun on Windows reports readdir as a change to the directory itself.
          // Keep directory renames so moving a tree or restoring missing imports still rebuilds.
          if (
            !knownInput &&
            !/\.(?:[cm]?[jt]sx?|json)$/.test(filename) &&
            (event !== "rename" || path.extname(filename))
          )
            return;
        }
        dirty = true;
        clearTimeout(timer);
        timer = setTimeout(() => void rebuild(), 200);
      });
      watchers.set(directory, { watcher, recursive });
    }
  }
  async function rebuild() {
    if (closed || building) return;
    building = true;
    dirty = false;
    try {
      const next = await options.rebuild();
      if (!closed) {
        updateWatchers(next);
      }
    } catch (error) {
      console.error(
        `[${options.label}] 更新失败，保留当前实例；修正源码后会自动重试`,
        error
      );
    } finally {
      building = false;
      if (dirty && !closed) timer = setTimeout(() => void rebuild(), 200);
    }
  }
  updateWatchers(initialInputs);
  console.info(`[${options.label}] 已启用源码变更监听`);
  return () => {
    closed = true;
    clearTimeout(timer);
    for (const { watcher } of watchers.values()) watcher.close();
    watchers.clear();
  };
}
