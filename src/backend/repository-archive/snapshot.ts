// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { lstatSync } from "node:fs";
import path from "node:path";
import type { SessionDatabase } from "../chat/database";
import { applicationPath } from "../../background-runtime/host/application-files";

/** Prepared files let the owner capture multiple databases synchronously without yielding. */
export interface PreparedRepositorySnapshot {
  readonly path: string;
  write(): void;
  dispose(): Promise<void>;
}
export async function prepareRepositorySnapshot(
  root: string,
  relative: string,
  database: () => SessionDatabase
): Promise<PreparedRepositorySnapshot> {
  const target = await applicationPath(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  // VACUUM INTO accepts an empty file. Reserving it first keeps sensitive content private from creation.
  const file = await fs.open(target, "wx", 0o600);
  const identity = await file.stat().finally(() => file.close());
  let used = false,
    disposed = false;
  let removing: Promise<void> | undefined;
  const same = (info: { dev: number; ino: number }) =>
    info.dev === identity.dev && info.ino === identity.ino;
  return {
    path: target,
    write() {
      if (used || disposed || removing)
        throw new Error("备份快照已使用或释放，请重新导出");
      const info = lstatSync(target);
      if (!info.isFile() || info.isSymbolicLink() || info.size || !same(info))
        throw new Error("备份临时文件已变化，请重新导出");
      used = true;
      const statement = database().prepare("VACUUM INTO ?");
      try {
        statement.run(target);
      } finally {
        // Bun soft-close retains a connection while prepared statements remain reachable.
        statement.finalize?.();
      }
    },
    dispose() {
      if (removing) return removing;
      removing = (async () => {
        if (disposed) return;
        let info;
        try {
          info = await fs.lstat(target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            disposed = true;
            return;
          }
          throw error;
        }
        if (!same(info) || !info.isFile() || info.isSymbolicLink())
          throw new Error("备份临时文件已变化，请检查备份目录");
        await fs.unlink(target);
        disposed = true;
      })().catch((error) => {
        removing = undefined;
        throw error;
      });
      return removing;
    },
  };
}
