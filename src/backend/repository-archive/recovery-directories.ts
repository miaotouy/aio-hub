// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import {
  applicationPath,
  applicationDomainPath,
} from "../../background-runtime/host/application-files";
import type {
  RepositoryInputStatus,
  RepositoryRecoveryDirectory,
} from "../../shared/runtime/repository-archive";
import { REPOSITORY_INPUT_ROOT } from "../../shared/runtime/repository-archive";

const LEGACY_ROOTS = [
  "backend/repository-restores/exports",
  "llm-chat/session-transfer",
  "backend/tool-transfer",
  "backend/repository-transfer",
];
const BACKUP_NAMES = new Set([
  "backups",
  "repository-backups",
  "schema-backups",
  "session-backups",
  "legacy-backups",
  "package-backups",
]);
const stamp = (info: import("node:fs").Stats) =>
  JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}
/** Size projection never follows a link inside a listed directory. Legacy records are opaque bytes. */
async function inspect(directory: string) {
  const files: { filename: string; version: string }[] = [];
  let bytes = 0,
    count = 0,
    problem: string | undefined;
  const visit = async (filename: string, depth: number): Promise<void> => {
    if (++count > 40000 || depth > 40) {
      problem = "目录内容较多，已显示部分占用，请打开文件夹查看";
      return;
    }
    const info = await stat(filename);
    if (!info) return;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
      problem = "目录包含链接或特殊文件，请打开文件夹查看";
      return;
    }
    if (info.isFile()) {
      bytes += info.size;
      if (
        /^journal\.sqlite(?:-wal|-shm|-journal)?$/.test(path.basename(filename))
      )
        files.push({ filename, version: stamp(info) });
      return;
    }
    for (const name of await fs.readdir(filename)) {
      if (count >= 40000) {
        problem = "目录内容较多，已显示部分占用，请打开文件夹查看";
        break;
      }
      await visit(path.join(filename, name), depth + 1);
    }
  };
  try {
    await visit(directory, 0);
  } catch {
    problem = "部分内容暂时无法读取，请打开文件夹查看";
  }
  return { bytes, problem, files };
}
export async function readRecoveryDirectories(
  root: string,
  inputs: RepositoryInputStatus[]
): Promise<RepositoryRecoveryDirectory[]> {
  const result: RepositoryRecoveryDirectory[] = [];
  const seen = new Set<string>();
  const add = async (
    directory: string,
    kind: RepositoryRecoveryDirectory["kind"],
    input?: RepositoryInputStatus
  ) => {
    if (seen.has(directory) || !(await stat(directory))) return;
    seen.add(directory);
    const info = await inspect(directory);
    result.push({
      path: directory,
      kind,
      bytes: info.bytes,
      ...(input?.active ? { active: true } : {}),
      ...((input?.problem ?? info.problem)
        ? { problem: input?.problem ?? info.problem }
        : {}),
    });
  };
  for (const input of inputs) await add(input.directory, "input", input);
  // Old/unregistered directories are displayed without adopting their former recovery state.
  const inputRoot = applicationPath(root, REPOSITORY_INPUT_ROOT);
  if ((await stat(inputRoot))?.isDirectory()) {
    for (const name of await fs.readdir(inputRoot))
      if (!name.startsWith("journal.sqlite"))
        await add(path.join(inputRoot, name), "legacy");
  } else if (await stat(inputRoot)) await add(inputRoot, "legacy");
  for (const relative of LEGACY_ROOTS)
    await add(applicationPath(root, relative), "legacy");
  const backupParents = [root];
  for (const entry of await fs.readdir(root, { withFileTypes: true }))
    if (
      entry.isDirectory() ||
      (entry.isSymbolicLink() &&
        (
          await fs.stat(path.join(root, entry.name)).catch(() => undefined)
        )?.isDirectory())
    )
      backupParents.push(path.join(root, entry.name));
  // Backend package backups are one level deeper than the public tool domains.
  backupParents.push(applicationPath(root, "backend/plugins"));
  for (const parent of backupParents)
    for (const name of BACKUP_NAMES)
      await add(path.join(parent, name), "backup");
  return result;
}
/** Only obsolete private journal files are disposable here. Backups and opaque user files stay visible. */
export async function cleanupLegacyRecoveryFiles(root: string) {
  for (const relative of LEGACY_ROOTS) {
    const directory = applicationPath(root, relative);
    for (const file of (await inspect(directory)).files) {
      const relativeFile = path
        .relative(root, file.filename)
        .split(path.sep)
        .join("/");
      const filename = await applicationDomainPath(root, relativeFile);
      const current = await stat(filename);
      if (
        current?.isFile() &&
        !current.isSymbolicLink() &&
        stamp(current) === file.version
      )
        await fs.unlink(filename);
    }
  }
}
