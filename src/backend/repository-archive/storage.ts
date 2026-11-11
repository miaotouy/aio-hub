// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { applicationPath } from "../../background-runtime/host/application-files";
import type { SessionDatabase } from "../chat/database";
import { ToolRuntimeError } from "../tools/types";
import type { DatabaseStorageUsage } from "../../shared/runtime/repository-storage";

function pragma(db: SessionDatabase, name: string) {
  const value = Number(db.prepare("PRAGMA " + name).get()?.[name]);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid database storage measurement");
  return value;
}
async function size(filename: string) {
  try {
    return (await fs.stat(filename)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}
export async function readDatabaseStorage(
  root: string,
  relative: string,
  db: SessionDatabase
): Promise<DatabaseStorageUsage> {
  const filename = applicationPath(root, relative);
  const wal = applicationPath(root, relative + "-wal");
  const pageSize = pragma(db, "page_size");
  const allocatedBytes = pragma(db, "page_count") * pageSize;
  const reusableBytes = pragma(db, "freelist_count") * pageSize;
  const [fileBytes, walBytes] = await Promise.all([size(filename), size(wal)]);
  return { fileBytes, walBytes, allocatedBytes, reusableBytes };
}
/** Maintenance runs on the idle owner connection under the repository admission barrier. */
export async function compactDatabase(
  root: string,
  relative: string,
  db: SessionDatabase
) {
  try {
    const before = await readDatabaseStorage(root, relative, db);
    if (!before.reusableBytes && !before.walBytes)
      return { before, after: before };
    const filename = applicationPath(root, relative);
    if (before.reusableBytes) {
      // SQLite's VACUUM may use both the data volume and the system temporary volume.
      for (const location of [path.dirname(filename), os.tmpdir()]) {
        const disk = await fs.statfs(location);
        if (
          disk.bavail * disk.bsize <
          2 * before.allocatedBytes + 16 * 1024 * 1024
        )
          throw new ToolRuntimeError(
            "REPOSITORY_STORAGE_SPACE",
            "整理需要临时磁盘空间，请先释放数据盘及系统临时目录所在盘的空间后重试"
          );
      }
    }

    const checkpoint = () => {
      if (
        Number(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy) !== 0
      )
        throw new ToolRuntimeError(
          "REPOSITORY_STORAGE_BUSY",
          "数据库仍被其他连接使用，请关闭占用后重试"
        );
    };
    checkpoint();
    if (before.reusableBytes) db.exec("VACUUM main");
    checkpoint();
    return { before, after: await readDatabaseStorage(root, relative, db) };
  } catch (cause) {
    if (cause instanceof ToolRuntimeError) throw cause;
    throw Object.assign(
      new ToolRuntimeError(
        "REPOSITORY_STORAGE_FAILED",
        "数据库整理未完成，请检查磁盘空间、文件权限和占用后重试"
      ),
      { cause }
    );
  }
}
