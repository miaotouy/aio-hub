// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "../chat/database";

export interface RepositoryDomainRestore {
  readonly source: string;
  readonly target: string;
  prepare(db: SessionDatabase, source: string, target: string): () => void;
}
/** The tool owner has closed its connection and holds its write queue until this participant returns. */
export interface RepositoryRestoreCompanion {
  readonly relative: string;
  readonly source: string;
  readonly target: string;
  prepare(db: SessionDatabase): () => number;
  readonly domains?: readonly RepositoryDomainRestore[];
}
function journal(db: SessionDatabase, schema: string, mode: "DELETE" | "WAL") {
  const row = db.prepare(`PRAGMA ${schema}.journal_mode=${mode}`).get();
  if (String(Object.values(row ?? {})[0]).toUpperCase() !== mode)
    throw new Error("数据库正在使用中，请关闭其他备份或查询后重试导入");
}
/** Rollback journals let SQLite's super-journal commit all writable repositories atomically. */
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
  const writable: string[] = [];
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
      writable.push("tool_repository");
    }
    const applyTools = companion?.prepare(db);
    const domainActions: (() => void)[] = [];
    for (const [index, domain] of (companion?.domains ?? []).entries()) {
      const target = `repository_${index}`,
        source = "restored_domain";
      attach(domain.target, target);
      writable.push(target);
      journal(db, target, "DELETE");
      db.exec(`PRAGMA ${target}.synchronous=FULL`);
      attach(domain.source, source);
      domainActions.push(domain.prepare(db, source, target));
      db.exec(`DETACH DATABASE ${source}`);
      attached.splice(attached.indexOf(source), 1);
    }
    result = action(
      companion
        ? () => {
            const count = applyTools!();
            for (const apply of domainActions) apply();
            return count;
          }
        : undefined
    );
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
  for (const target of writable.reverse())
    clean(() => journal(db, target, "WAL"));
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
