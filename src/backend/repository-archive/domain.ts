// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isRepositoryInputPath } from "../../shared/runtime/repository-archive";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { applicationPath } from "../../background-runtime/host/application-files";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainKey,
} from "../../shared/runtime/repository-archive";
import type { SessionDatabase } from "../chat/database";
import {
  prepareRepositorySnapshot,
  type PreparedRepositorySnapshot,
} from "./snapshot";
import type { RepositoryDomainRestore } from "./restore";
export interface RepositoryDomain {
  key: RepositoryDomainKey;
  storageUsage(compact?: boolean): Promise<{
    before: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
    after: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
  }>;
  prepareSnapshot(relative?: string): Promise<PreparedRepositorySnapshot>;
  withRestore<T>(
    relative: string,
    merge: boolean,
    action: (participant: RepositoryDomainRestore) => Promise<T>
  ): Promise<T>;
}
/** Each domain supplies its existing queue and connection; the archive never replaces an open database file. */
export function repositoryDomain(
  root: string,
  key: RepositoryDomainKey,
  database: () => Promise<
    SessionDatabase | { db: SessionDatabase; release(): void }
  >,
  scope: <T>(action: (db: SessionDatabase) => Promise<T>) => Promise<T>,
  prepare: (
    db: SessionDatabase,
    source: string,
    target: string,
    merge: boolean
  ) => () => void
): RepositoryDomain {
  return {
    key,
    async storageUsage(compact = false) {
      const { readDatabaseStorage, compactDatabase } =
        await import("./storage");
      if (compact)
        return scope((db) =>
          compactDatabase(root, REPOSITORY_DOMAIN_PATHS[key], db)
        );
      const owner = await database();
      const db = "db" in owner ? owner.db : owner;
      try {
        const before = await readDatabaseStorage(
          root,
          REPOSITORY_DOMAIN_PATHS[key],
          db
        );
        return { before, after: before };
      } finally {
        if ("db" in owner) owner.release();
      }
    },
    async prepareSnapshot(relative?: string) {
      const owner = await database();
      const db = "db" in owner ? owner.db : owner;
      let released = false;
      const release = () => {
        if (!released && "db" in owner) {
          released = true;
          owner.release();
        }
      };
      try {
        const prepared = await prepareRepositorySnapshot(
          root,
          relative ?? `backend/repository-transfer/${randomUUID()}.sqlite`,
          () => db
        );
        return {
          ...prepared,
          write() {
            try {
              prepared.write();
            } finally {
              release();
            }
          },
          async dispose() {
            release();
            await prepared.dispose();
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    },
    async withRestore(relative, merge, action) {
      if (
        !/^backend\/repository-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
          relative
        ) &&
        !isRepositoryInputPath(relative, "domain")
      )
        throw Error("数据库备份暂存路径无效");
      const source = await applicationPath(root, relative);
      for (const suffix of ["-wal", "-shm", "-journal"])
        await applicationPath(root, relative + suffix);
      const info = await fs.lstat(source);
      if (!info.isFile() || info.isSymbolicLink() || !info.size)
        throw Error("数据库备份文件无效");
      const target = await applicationPath(root, REPOSITORY_DOMAIN_PATHS[key]);
      return scope(async (db) => {
        // Keep the owning connection open and idle. Bun's soft-close can retain statement locks.
        db.exec("PRAGMA journal_mode=DELETE");
        try {
          return await action({
            source,
            target,
            prepare: (connection, from, to) =>
              prepare(connection, from, to, merge),
          });
        } finally {
          db.exec("PRAGMA journal_mode=WAL");
        }
      });
    },
  };
}
