// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "../chat/database";

/** The tool owner has closed its connection and holds its write queue until this participant returns. */
export interface RepositoryRestoreCompanion {
  readonly relative: string;
  readonly source: string;
  readonly target: string;
  prepare(db: SessionDatabase): () => number;
}
function journal(db: SessionDatabase, schema: string, mode: "DELETE" | "WAL") {
  const row = db.prepare(`PRAGMA ${schema}.journal_mode=${mode}`).get();
  if (String(Object.values(row ?? {})[0]).toUpperCase() !== mode)
    throw new Error("数据库正在使用中，请关闭其他备份或查询后重试导入");
}
/** Rollback journals allow SQLite's super-journal to commit both writable databases atomically. */
export function restoreTransaction<T>(
  db: SessionDatabase,
  source: string,
  companion: RepositoryRestoreCompanion | undefined,
  action: (applyTools?: () => number) => T
): T {
  const attached: string[] = [];
  const attach = (filename: string, alias: string) => {
    db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(filename);
    attached.push(alias);
  };
  let failed = false;
  let failure: unknown;
  let result!: T;
  try {
    attach(source, "restored");
    if (companion) {
      attach(companion.source, "restored_tools");
      attach(companion.target, "tool_repository");
      // Both live stores are idle here. A busy reader fails before any import mutation.
      journal(db, "main", "DELETE");
      journal(db, "tool_repository", "DELETE");
      db.exec("PRAGMA tool_repository.synchronous=FULL");
    }
    result = action(companion?.prepare(db));
  } catch (error) {
    failed = true;
    failure = error;
  }
  const failures: unknown[] = [];
  const clean = (action: () => void) => {
    try {
      action();
    } catch (error) {
      failures.push(error);
    }
  };
  if (attached.includes("tool_repository"))
    clean(() => journal(db, "tool_repository", "WAL"));
  for (const alias of attached.reverse())
    clean(() => {
      db.exec(`DETACH DATABASE ${alias}`);
    });
  if (companion) clean(() => journal(db, "main", "WAL"));
  if (failed) throw failure;
  if (failures.length)
    throw Object.assign(
      new Error("配置已恢复，数据库重新打开失败，请重启应用"),
      { cause: failures[0] }
    );

  return result;
}
