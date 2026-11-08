// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  applicationPath,
  canonicalPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { ToolRuntimeError } from "../tools/types";
export const canvasHash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
export function canvasFailure(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
export const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export async function present(filename: string) {
  try {
    await fs.lstat(filename);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
/** Read bytes and physical identity from one handle, then verify the pathname still owns it. */
export async function readCanvasBytes(filename: string, max = 1024 * 1024) {
  let entry;
  try {
    entry = await fs.lstat(filename, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { bytes: null, revision: canvasHash("missing") };
    throw error;
  }
  if (!entry.isFile() || entry.isSymbolicLink())
    canvasFailure(
      "CANVAS_PATH_INVALID",
      "画布目录包含链接或特殊文件，请检查后重试"
    );
  const handle = await fs.open(filename, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.ino !== entry.ino ||
      before.dev !== entry.dev ||
      before.ctimeNs !== entry.ctimeNs
    )
      canvasFailure(
        "CANVAS_PROJECT_CONFLICT",
        "项目文件正在变化，请刷新后重试"
      );
    if (before.size > BigInt(max))
      canvasFailure("CANVAS_FILE_TOO_LARGE", "画布文件过大，请拆分项目后重试");
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    const current = await fs.lstat(filename, { bigint: true });
    if (
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(bytes.length) !== before.size ||
      current.ino !== before.ino ||
      current.dev !== before.dev ||
      current.ctimeNs !== before.ctimeNs ||
      current.isSymbolicLink()
    )
      canvasFailure(
        "CANVAS_PROJECT_CONFLICT",
        "项目文件正在变化，请刷新后重试"
      );
    return {
      bytes,
      revision: canvasHash(
        JSON.stringify([
          canvasHash(bytes),
          String(before.ino),
          String(before.dev),
          String(before.mtimeNs),
          String(before.ctimeNs),
          String(before.mode),
        ])
      ),
    };
  } finally {
    await handle.close();
  }
}
export function parseCanvasJson(bytes: Uint8Array) {
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .replace(/^\uFEFF/, "")
  ) as unknown;
}
/** Includes Git and metadata; root identity survives the owner's same-volume directory rename. */
export async function canvasTree(base: string) {
  const realBase = await canonicalPath(base);
  if (path.relative(base, realBase))
    canvasFailure(
      "CANVAS_PATH_INVALID",
      "项目目录包含重定向链接，请先处理该链接"
    );
  const rows: unknown[] = [];
  let count = 0,
    total = 0;
  const files: string[] = [];
  const walk = async (
    dir: string,
    prefix: string,
    depth: number
  ): Promise<void> => {
    if (depth > 40)
      canvasFailure("CANVAS_TREE_TOO_DEEP", "项目目录层级过深，请缩小目录结构");
    const before = await fs.lstat(dir, { bigint: true });
    if (!before.isDirectory() || before.isSymbolicLink())
      canvasFailure(
        "CANVAS_PATH_INVALID",
        "项目目录包含链接或特殊文件，请检查后重试"
      );
    rows.push([prefix, "directory", String(before.ino), String(before.dev)]);
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name, "en")
    )) {
      const relative = prefix + entry.name,
        target = await applicationPath(base, relative);
      if (++count > 10000)
        canvasFailure(
          "CANVAS_TREE_TOO_LARGE",
          "项目文件过多，请拆分项目后重试"
        );
      const stat = await fs.lstat(target);
      if (stat.isDirectory() && !stat.isSymbolicLink())
        await walk(target, relative + "/", depth + 1);
      else {
        if (!stat.isFile() || stat.isSymbolicLink())
          canvasFailure(
            "CANVAS_PATH_INVALID",
            "项目目录包含链接或特殊文件，请检查后重试"
          );
        total += stat.size;
        if (total > 256 * 1024 * 1024)
          canvasFailure(
            "CANVAS_TREE_TOO_LARGE",
            "项目数据超过 256 MiB，请拆分项目后重试"
          );
        const value = await readCanvasBytes(target, 64 * 1024 * 1024);
        await applicationPath(base, relative);
        if (!value.bytes)
          canvasFailure(
            "CANVAS_PROJECT_CONFLICT",
            "项目文件正在变化，请刷新后重试"
          );
        rows.push([relative, value.revision]);
        files.push(relative);
      }
    }
    const after = await fs.lstat(dir, { bigint: true });
    if (
      before.ino !== after.ino ||
      before.dev !== after.dev ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      canvasFailure(
        "CANVAS_PROJECT_CONFLICT",
        "项目目录正在变化，请刷新后重试"
      );
  };
  await walk(base, "", 0);
  await applicationPath(path.dirname(base), path.basename(base));
  return { revision: canvasHash(JSON.stringify(rows)), files };
}
export async function backupCanvasBytes(
  root: string,
  name: string,
  bytes: Uint8Array | null
) {
  if (!bytes) return;
  const target = await applicationPath(root, "canvases/backups/" + name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, bytes, { flag: "wx", mode: 0o600 });
}
export { writeAtomic };

/** Private staging copy; links and special files are rejected again at each read boundary. */
export async function copyCanvasTree(
  source: string,
  destination: string,
  signal: AbortSignal
) {
  let total = 0,
    count = 0;
  const walk = async (relative: string, depth: number): Promise<void> => {
    signal.throwIfAborted();
    if (depth > 40)
      canvasFailure("CANVAS_TREE_TOO_DEEP", "项目目录层级过深，请缩小目录结构");
    const from = relative ? await applicationPath(source, relative) : source;
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (++count > 10000)
        canvasFailure(
          "CANVAS_TREE_TOO_LARGE",
          "项目文件过多，请拆分项目后重试"
        );
      const name = relative ? relative + "/" + entry.name : entry.name,
        src = await applicationPath(source, name),
        dst = await applicationPath(destination, name),
        stat = await fs.lstat(src);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        await fs.mkdir(dst, { recursive: false });
        await walk(name, depth + 1);
      } else {
        const data = await readCanvasBytes(src, 64 * 1024 * 1024);
        if (!data.bytes)
          canvasFailure(
            "CANVAS_PROJECT_CONFLICT",
            "项目文件已变化，请刷新后重试"
          );
        total += data.bytes.length;
        if (total > 256 * 1024 * 1024)
          canvasFailure(
            "CANVAS_TREE_TOO_LARGE",
            "项目数据超过 256 MiB，请拆分项目后重试"
          );
        await fs.writeFile(dst, data.bytes, {
          flag: "wx",
          mode: Number(stat.mode) & 0o777,
        });
      }
    }
  };
  await walk("", 0);
}
