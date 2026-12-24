// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import ignore from "ignore";
import type { FileSearchHit } from "../../shared/file-operator/types";
import type { FileAccess } from "./file-access";
import { isSearchIgnored, type IgnoreScope } from "./search-ignore";

const maxEntries = 20_000;
const timeoutMs = 10_000;
const maxIgnoreBytes = 64 * 1024;
const expectedFileError = (error: unknown) =>
  ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(
    (error as NodeJS.ErrnoException).code ?? ""
  );

export function fileNamePattern(pattern: string) {
  const wild = /[*?]/.test(pattern);
  return new RegExp(
    (wild ? "^" : "") +
      pattern
        .split("")
        .map((c) =>
          c === "*"
            ? ".*"
            : c === "?"
              ? "."
              : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        )
        .join("") +
      (wild ? "$" : ""),
    "i"
  );
}

export async function searchFiles(
  root: string,
  pattern: string,
  recursive: boolean,
  limit: number,
  access: FileAccess,
  signal: AbortSignal
) {
  const expression = fileNamePattern(pattern);
  const hits: FileSearchHit[] = [];
  const deadline = performance.now() + timeoutMs;
  let scanned = 0;
  let unavailable = 0;
  const scan: { stopReason: "results" | "entries" | "time" | null } = {
    stopReason: null,
  };
  const stopped = () => {
    signal.throwIfAborted();
    if (!scan.stopReason && performance.now() >= deadline)
      scan.stopReason = "time";
    return scan.stopReason !== null;
  };
  const pending: { relative: string; scopes: IgnoreScope[] }[] = [
    { relative: "", scopes: [] },
  ];
  while (pending.length && !stopped()) {
    const { relative, scopes } = pending.pop()!;
    const directory = path.join(root, relative);
    try {
      await access.guard([directory]);
      if (path.relative(directory, await fs.realpath(directory))) continue;
      const ignorePath = path.join(directory, ".gitignore");
      let rules: string | undefined;
      const info = await fs.lstat(ignorePath).catch((error) => {
        if (!expectedFileError(error)) throw error;
        return undefined;
      });
      if (
        info?.isFile() &&
        info.size <= Math.min(maxIgnoreBytes, access.security.maxSize) &&
        (await access.security.allowsChild(ignorePath))
      ) {
        rules = await fs
          .readFile(ignorePath, { encoding: "utf8", signal })
          .catch((error) => {
            if (!expectedFileError(error)) throw error;
            return undefined;
          });
      }
      const active = rules
        ? [
            ...scopes,
            {
              base: relative,
              matcher: ignore({ ignorecase: process.platform === "win32" }).add(
                rules
              ),
            },
          ]
        : scopes;
      for await (const entry of await fs.opendir(directory)) {
        if (stopped()) break;
        if (++scanned > maxEntries) {
          scan.stopReason = "entries";
          break;
        }
        const isDirectory = entry.isDirectory();
        if (!isDirectory && !entry.isFile()) continue;
        const name =
          process.platform === "win32" ? entry.name.toLowerCase() : entry.name;
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        if (
          name === ".git" ||
          (isDirectory && name === "node_modules") ||
          isSearchIgnored(rel, isDirectory, active)
        )
          continue;
        const matches = expression.test(entry.name);
        if (!matches && !(recursive && isDirectory)) continue;
        const filename = path.join(directory, entry.name);
        if (!(await access.security.allowsChild(filename)) || stopped())
          continue;
        const stat = await fs.lstat(filename);
        if (stat.isSymbolicLink()) continue;
        if (matches) {
          if (hits.length === limit) {
            scan.stopReason = "results";
            break;
          }
          hits.push({
            name: entry.name,
            relativePath: path.relative(root, filename),
            absolutePath: filename,
            isDir: stat.isDirectory(),
            size: stat.size,
          });
        }
        if (recursive && stat.isDirectory())
          pending.push({ relative: rel, scopes: active });
      }
    } catch (error) {
      if (!relative || !expectedFileError(error)) throw error;
      unavailable++;
    }
  }
  stopped();
  await access.guard();
  const warnings: string[] = [];
  if (scan.stopReason === "time")
    warnings.push("已达到搜索时限，结果可能不完整，请缩小搜索目录。");
  if (scan.stopReason === "entries")
    warnings.push("已达到目录扫描上限，结果可能不完整，请缩小搜索目录。");
  if (unavailable)
    warnings.push(`已跳过 ${unavailable} 个无法读取或在扫描期间变化的目录。`);
  return {
    directoryPath: root,
    hits,
    pattern,
    truncated: scan.stopReason === "results",
    stopReason: scan.stopReason,
    warnings,
  };
}
