// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { relativeApplicationPath } from "../../background-runtime/host/application-files";
import type { ReplacementInfo } from "../file-operator/transfer-journal";
import { ToolRuntimeError } from "../tools/types";
export const INPUT_LIMITS = {
  maxFile: 2 * 1024 ** 3,
  maxTotal: 4 * 1024 ** 3,
  maxEntries: 40000,
  maxManifest: 64 * 1024 ** 2,
};
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_INPUT_RETAINED", message);
}
export interface Entry {
  name: string;
  directory: boolean;
  version: string;
  size?: number;
  sha256?: string;
}

export const identity = (s: Stats) => JSON.stringify([s.dev, s.ino]);

export const version = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.mode]);

export async function stat(filename: string) {
  return fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

export async function tree(
  filename: string,
  limits = INPUT_LIMITS
): Promise<Entry[]> {
  const entries: Entry[] = [];
  let total = 0;
  if (!(await stat(filename))) return entries;
  const visit = async (current: string, name: string): Promise<void> => {
    if (entries.length >= limits.maxEntries)
      fail("导入暂存条目过多，请打开文件夹检查");
    const before = await fs.lstat(current);
    if (before.isSymbolicLink() || (!before.isFile() && !before.isDirectory()))
      fail("导入暂存包含链接或特殊文件，请保留原件并检查该路径");
    if (name && before.isDirectory())
      fail("导入暂存包含额外目录，请打开文件夹检查");
    const entry: Entry = {
      name,
      directory: before.isDirectory(),
      version: version(before),
    };
    entries.push(entry);
    if (before.isDirectory()) {
      for (const child of (await fs.readdir(current)).sort()) {
        relativeApplicationPath(child);
        await visit(
          path.join(current, child),
          name ? name + "/" + child : child
        );
      }
    } else {
      total += before.size;
      if (before.size > limits.maxFile || total > limits.maxTotal)
        fail("导入暂存超过容量限制，请打开文件夹检查");
      const handle = await fs.open(current, "r");
      try {
        if (version(before) !== version(await handle.stat()))
          fail("读取期间文件已变化，请保留现场后重试");
        const hash = createHash("sha256"),
          buffer = Buffer.alloc(256 * 1024);
        let offset = 0;
        while (offset < before.size) {
          const { bytesRead } = await handle.read(
            buffer,
            0,
            Math.min(buffer.length, before.size - offset),
            offset
          );
          if (!bytesRead) fail("文件读取尚未完成，请保留现场后重试");
          hash.update(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
        if (version(before) !== version(await handle.stat()))
          fail("读取期间文件已变化，请保留现场后重试");
        entry.size = before.size;
        entry.sha256 = hash.digest("hex");
      } finally {
        await handle.close();
      }
    }
    if (version(before) !== version(await fs.lstat(current)))
      fail("读取期间现场已变化，请保留原件后重试");
  };
  await visit(filename, "");
  return entries;
}

function numbers(entry: Entry): number[] {
  const values: unknown = JSON.parse(entry.version);
  if (
    !Array.isArray(values) ||
    values.length !== 6 ||
    !values.every(
      (value) => typeof value === "number" && Number.isFinite(value)
    )
  )
    fail("清理身份记录已损坏，请保留副本及恢复记录并检查");
  return values;
}

function directoryVersion(entry: Entry) {
  const [dev, ino, , , , mode] = numbers(entry);
  return JSON.stringify([dev, ino, mode]);
}

export function entriesMap(entries: Entry[]) {
  if (!Array.isArray(entries) || entries.length > 40000)
    fail("清理条目记录已损坏，请保留恢复记录并检查");
  const map = new Map<string, Entry>();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      typeof entry.directory !== "boolean" ||
      map.has(entry.name)
    )
      fail("清理条目记录已损坏，请保留恢复记录并检查");
    if (entry.name) relativeApplicationPath(entry.name);
    numbers(entry);
    if (
      !entry.directory &&
      (!Number.isSafeInteger(entry.size) ||
        entry.size! < 0 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256 ?? ""))
    )
      fail("清理内容记录已损坏，请保留恢复记录并检查");
    if (
      entry.name &&
      !map.get(
        entry.name.includes("/")
          ? entry.name.slice(0, entry.name.lastIndexOf("/"))
          : ""
      )?.directory
    )
      fail("清理目录记录已损坏，请保留恢复记录并检查");
    map.set(entry.name, entry);
  }
  return map;
}

export async function remaining(
  filename: string,
  expected: Entry[],
  limits = INPUT_LIMITS
) {
  const known = entriesMap(expected),
    actual = await tree(filename, limits);
  for (const entry of actual) {
    const old = known.get(entry.name);
    if (
      !old ||
      old.directory !== entry.directory ||
      (entry.directory
        ? directoryVersion(old) !== directoryVersion(entry)
        : old.version !== entry.version ||
          old.size !== entry.size ||
          old.sha256 !== entry.sha256)
    )
      fail(`现场有新增、替换或修改内容，已保留剩余文件，请检查 ${filename}`);
  }
  const present = new Set(actual.map((entry) => entry.name));
  return expected.filter((entry) => present.has(entry.name));
}

export function owned(filename: string, entries: Entry[]) {
  return new Map(
    entries.map((entry) => {
      const [dev, ino, size, mtimeMs, ctimeMs, mode] = numbers(entry);
      const info: ReplacementInfo = {
        dev,
        ino,
        size,
        mtimeMs,
        ctimeMs,
        mode,
        atimeMs: 0,
        directory: entry.directory,
      };
      return [
        entry.name ? path.join(filename, ...entry.name.split("/")) : filename,
        info,
      ];
    })
  );
}
