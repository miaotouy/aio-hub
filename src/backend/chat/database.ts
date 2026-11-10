// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Common synchronous transaction surface implemented by Bun and Node's built-in SQLite. */
type Value = string | number | null;
export interface SessionDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...values: Value[]): Record<string, Value> | undefined;
    all(...values: Value[]): Record<string, Value>[];
    run(...values: Value[]): unknown;
    finalize?(): void;
  };
  /** Force-finalize statements before handing a closed SQLite file to physical storage. */
  close(finalizeStatements?: boolean): void;
}
export async function openSessionDatabase(
  filename: string,
  options: { readonly?: boolean } = {}
): Promise<SessionDatabase> {
  // Production always runs in Bun. Node's built-in driver exercises the same SQL
  // transactions in the repository test runner without loading a native addon.
  const db = !(globalThis as { Bun?: unknown }).Bun
    ? new (await import("node:sqlite")).DatabaseSync(filename, {
        readOnly: !!options.readonly,
      })
    : new (await import("bun:sqlite")).Database(
        filename,
        options.readonly ? { readonly: true } : { create: true }
      );
  db.exec(
    options.readonly
      ? "PRAGMA busy_timeout=5000; PRAGMA query_only=ON;"
      : "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;"
  );
  return db as unknown as SessionDatabase;
}
