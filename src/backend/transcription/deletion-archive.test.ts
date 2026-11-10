// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import { openSessionDatabase } from "../chat/database";
import { prepareTranscriptionRestore } from "../chat/transcription-archive";
import { deletionFingerprint } from "./deletion-records";
import type { TranscriptionResultDeletion } from "../../shared/transcription/results";
const create = (alias: string) =>
  `CREATE TABLE ${alias}.transcription_tasks(id TEXT,operation_id TEXT,asset_id TEXT,status TEXT,body_json TEXT);CREATE TABLE ${alias}.transcription_result_deletions(operation_id TEXT PRIMARY KEY,asset_id TEXT,status TEXT,body_json TEXT);`;
const record = (
  status: TranscriptionResultDeletion["status"],
  operationId: string
): TranscriptionResultDeletion => {
  const command = {
    operationId,
    assetId: "asset",
    expectedRevision: "a".repeat(64),
  };
  return {
    command,
    fingerprint: deletionFingerprint(command),
    target: {
      root: "C:/original/assets",
      directory: "derived/audio/2026-11/asset",
    },
    createdAt: 1,
    status,
    ...(status === "completed"
      ? { receipt: { assetId: "asset", revision: "b".repeat(64), text: null } }
      : {}),
  };
};
it("restores deletion receipts but requires renewed confirmation for destructive pending intents", async () => {
  const db = await openSessionDatabase(":memory:");
  try {
    db.exec(
      "ATTACH DATABASE ':memory:' AS incoming;ATTACH DATABASE ':memory:' AS restored;" +
        create("incoming") +
        create("restored")
    );
    const pending = record("pending", "pending"),
      completed = record("completed", "completed"),
      put = db.prepare(
        "INSERT INTO incoming.transcription_result_deletions VALUES(?,?,?,?)"
      );
    for (const value of [pending, completed])
      put.run(
        value.command.operationId,
        value.command.assetId,
        value.status,
        JSON.stringify(value)
      );
    prepareTranscriptionRestore(db, "incoming", "restored")();
    const rows = db
      .prepare(
        "SELECT body_json FROM restored.transcription_result_deletions ORDER BY operation_id"
      )
      .all()
      .map((row) => JSON.parse(String(row.body_json)));
    expect(rows).toEqual([completed, { ...pending, status: "interrupted" }]);
    // Re-import keeps the existing receipts. A reused identity with changed intent is rejected.
    prepareTranscriptionRestore(db, "incoming", "restored")();
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM restored.transcription_result_deletions"
        )
        .get()?.count
    ).toBe(2);
    const conflict = record("completed", "completed");
    conflict.command.expectedRevision = "c".repeat(64);
    conflict.fingerprint = deletionFingerprint(conflict.command);
    db.prepare(
      "UPDATE incoming.transcription_result_deletions SET body_json=? WHERE operation_id='completed'"
    ).run(JSON.stringify(conflict));
    expect(() =>
      prepareTranscriptionRestore(db, "incoming", "restored")
    ).toThrow("冲突");
  } finally {
    db.close();
  }
});
it("accepts a legacy task archive without deletion tables", async () => {
  const db = await openSessionDatabase(":memory:");
  try {
    db.exec(
      "ATTACH DATABASE ':memory:' AS incoming;ATTACH DATABASE ':memory:' AS restored;" +
        create("incoming") +
        create("restored") +
        "DROP TABLE incoming.transcription_result_deletions;"
    );
    prepareTranscriptionRestore(db, "incoming", "restored")();
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM restored.transcription_result_deletions"
        )
        .get()?.count
    ).toBe(0);
  } finally {
    db.close();
  }
});
