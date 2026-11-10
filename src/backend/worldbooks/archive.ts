// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { SessionDatabase } from "../chat/database";
import { isEntityId } from "../../shared/runtime/entity-id";
import {
  archiveJson,
  insertRows,
  invalidDomainArchive,
  receiptRows,
} from "../repository-archive/records";
export function prepareWorldbookRestore(
  db: SessionDatabase,
  source: string,
  target: string,
  merge: boolean,
  validate: (value: unknown) => unknown
) {
  const state = db
    .prepare(`SELECT * FROM ${source}.worldbook_state WHERE id=1`)
    .get();
  if (!state || state.version !== 1 || !isEntityId(state.revision))
    throw invalidDomainArchive();
  const index = archiveJson(state.index_json);
  if (!Array.isArray(index.worldbooks)) throw invalidDomainArchive();
  const rows = db
    .prepare(`SELECT * FROM ${source}.worldbooks ORDER BY ordinal,id`)
    .all();
  const ids = new Set<string>();
  for (const row of rows) {
    if (
      !isEntityId(row.id) ||
      !isEntityId(row.revision) ||
      ids.has(String(row.id)) ||
      !Number.isSafeInteger(row.ordinal) ||
      Number(row.ordinal) < 0
    )
      throw invalidDomainArchive();
    ids.add(String(row.id));
    const metadata = archiveJson(row.metadata_json);
    if (metadata.id !== row.id || typeof metadata.name !== "string")
      throw invalidDomainArchive();
    if (row.content_json !== null)
      validate(JSON.parse(String(row.content_json)));
  }
  const operations = receiptRows(db, source, target, "worldbook_operations", [
    "id",
    "fingerprint",
    "receipt_json",
  ]);
  const hasImports = !!db
    .prepare(
      `SELECT name FROM ${source}.sqlite_master WHERE type='table' AND name='worldbook_imports'`
    )
    .get();
  const imports = hasImports
    ? receiptRows(db, source, target, "worldbook_imports", [
        "id",
        "fingerprint",
        "receipt_json",
      ])
    : [];
  const local = new Set(
    db
      .prepare(`SELECT id FROM ${target}.worldbooks`)
      .all()
      .map((row) => row.id)
  );
  return () => {
    if (!merge) db.exec(`DELETE FROM ${target}.worldbooks`);
    let ordinal = Number(
      db
        .prepare(
          `SELECT COALESCE(MAX(ordinal),-1)+1 AS next FROM ${target}.worldbooks`
        )
        .get()!.next
    );
    for (const row of rows) {
      if (merge && local.has(row.id)) continue;
      insertRows(
        db,
        target,
        "worldbooks",
        ["id", "ordinal", "revision", "metadata_json", "content_json"],
        [{ ...row, ordinal: ordinal++, revision: randomUUID() }]
      );
    }
    db.prepare(
      `UPDATE ${target}.worldbook_state SET revision=?,index_json=? WHERE id=1`
    ).run(
      randomUUID(),
      JSON.stringify(
        merge
          ? archiveJson(
              db
                .prepare(
                  `SELECT index_json FROM ${target}.worldbook_state WHERE id=1`
                )
                .get()!.index_json
            )
          : index
      )
    );
    insertRows(
      db,
      target,
      "worldbook_operations",
      ["id", "fingerprint", "receipt_json"],
      operations
    );
    insertRows(
      db,
      target,
      "worldbook_imports",
      ["id", "fingerprint", "receipt_json"],
      imports
    );
  };
}
