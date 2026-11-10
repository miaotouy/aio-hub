// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { assetPath, type AssetStore, type CatalogEntry } from "./asset-store";
import { canonicalPath } from "../host/application-files";
import { transcriptionResultPath } from "../host/transcription-result";
import type { Asset } from "../../types/asset-management";
export interface AssetRemovalTarget {
  root: string;
  assetId: string;
  path?: string;
  sourceModule?: string;
}
export type AssetRemovalPreparation =
  | { kind: "retained"; asset: Asset }
  | { kind: "remove"; target: AssetRemovalTarget };
export interface AssetRemovalResult {
  removed: boolean;
  asset: Asset | null;
}
export type AssetRemovalWork<T> =
  | { kind: "retained"; value: T }
  | { kind: "remove"; commit(): Promise<{ value: T; removed: boolean }> };
export type AssetRemovalScope = <T>(
  assetId: string,
  prepare: () => Promise<AssetRemovalWork<T>>
) => Promise<T>;
const identity = (filename: string) =>
  process.platform === "win32" ? filename.toLowerCase() : filename;
/** Preserve physical references from every remaining original, thumbnail and derived key. */
export async function removeOwnedFiles(
  store: AssetStore,
  entry: CatalogEntry,
  trash: (filename: string) => Promise<void>
) {
  const protectedFiles = new Set<string>();
  for (const other of store.entries.values()) {
    if (other.id === entry.id) continue;
    for (const relative of [
      other.path,
      ".thumbnails/" + other.id + ".jpg",
      ...Object.values(other.derived ?? {}).flatMap((info) =>
        info.path ? [info.path] : []
      ),
    ])
      protectedFiles.add(
        identity(await canonicalPath(await assetPath(store.root, relative)))
      );
  }
  const source = identity(
    await canonicalPath(await assetPath(store.root, entry.path))
  );
  const visited = new Set<string>();
  async function recycle(relative: string, finalSource = false) {
    const filename = await assetPath(store.root, relative),
      resolved = identity(await canonicalPath(filename));
    // Catalog/index internals are never user-owned derivative content.
    const internal = path
      .relative(identity(await canonicalPath(store.root)), resolved)
      .split(path.sep);
    if (
      [".catalog", ".incoming"].includes(internal[0]) ||
      identity(path.basename(filename)) === ".index.json"
    )
      throw Error("资产附属路径指向内部索引，请检查原记录");
    if (
      (!finalSource && resolved === source) ||
      protectedFiles.has(resolved) ||
      visited.has(resolved)
    )
      return;
    visited.add(resolved);
    let stat;
    try {
      stat = await fs.lstat(filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink())
      throw Error("资产附属路径需为普通文件，请检查原记录");
    await trash(filename);
  }
  // Explicit metadata remains authoritative for non-transcription derived files.
  for (const info of Object.values(entry.derived ?? {}))
    if (info.path) await recycle(info.path);
  // Immutable edit versions and pre-publication files outlive a single metadata pointer.
  let relative: string | undefined;
  try {
    relative = path.posix.dirname(transcriptionResultPath(entry));
  } catch {
    /* Legacy custom paths may not have a transcription namespace. */
  }
  if (relative) {
    let ancestor = "",
      safe = true;
    for (const part of relative.split("/")) {
      ancestor += (ancestor ? "/" : "") + part;
      try {
        const stat = await fs.lstat(await assetPath(store.root, ancestor));
        if (!stat.isDirectory() || stat.isSymbolicLink()) safe = false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        safe = false;
      }
      if (!safe) break;
    }
    if (safe) {
      const directory = await fs.opendir(await assetPath(store.root, relative));
      for await (const file of directory)
        if (
          file.isFile() &&
          (file.name === "transcription.md" ||
            /^transcription-edit-[a-zA-Z0-9_-]{1,256}[.]md$/.test(file.name))
        )
          await recycle(relative + "/" + file.name);
    }
  }
  await recycle(".thumbnails/" + entry.id + ".jpg");
  // Recycle the source last; an earlier failure keeps it available for explicit retry.
  await recycle(entry.path, true);
}
