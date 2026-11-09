// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDatabase } from "../chat/database";
import { ToolRuntimeError, assertJson } from "../tools/types";
export const invalidDomainArchive = () =>
  new ToolRuntimeError(
    "INVALID_REPOSITORY_ARCHIVE",
    "配置包中的数据库记录无效，请重新选择备份"
  );
export function archiveJson(value: unknown) {
  const parsed: unknown = JSON.parse(String(value));
  assertJson(parsed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw invalidDomainArchive();
  return parsed as Record<string, unknown>;
}
export function receiptRows(
  db: SessionDatabase,
  source: string,
  target: string,
  table: string,
  columns: string[]
) {
  const rows = db
    .prepare(`SELECT ${columns.join(",")} FROM ${source}.${table}`)
    .all();
  const ids = new Set<string>();
  const find = db.prepare(
    `SELECT fingerprint FROM ${target}.${table} WHERE id=?`
  );
  return rows.filter((row) => {
    if (
      typeof row.id !== "string" ||
      !row.id ||
      ids.has(row.id) ||
      typeof row.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.fingerprint)
    )
      throw invalidDomainArchive();
    ids.add(row.id);
    const prior = find.get(row.id);
    if (prior && prior.fingerprint !== row.fingerprint)
      throw new ToolRuntimeError(
        "REPOSITORY_OPERATION_CONFLICT",
        "备份操作标识与当前记录冲突，请选择其他备份"
      );
    if (row.receipt_json !== null && row.receipt_json !== undefined)
      archiveJson(row.receipt_json);
    return !prior;
  });
}
export function insertRows(
  db: SessionDatabase,
  target: string,
  table: string,
  columns: string[],
  rows: Record<string, string | number | null>[]
) {
  const put = db.prepare(
    `INSERT INTO ${target}.${table}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`
  );
  for (const row of rows) put.run(...columns.map((column) => row[column]));
}
