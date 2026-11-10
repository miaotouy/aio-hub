// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  TranscriptionJournal,
  type TranscriptionJob,
} from "../chat/transcription-journal";
import { createDefaultTranscriptionConfig } from "../../shared/transcription/settings";
import { openSessionDatabase } from "../chat/database";
import { prepareTranscriptionRestore } from "../chat/transcription-archive";
let root: string, journal: TranscriptionJournal;
const job = (): TranscriptionJob => ({
  id: "task",
  operationId: "operation",
  assetId: "asset",
  fingerprint: "a".repeat(64),
  status: "completed",
  revision: 4,
  attempts: 1,
  createdAt: 1,
  completedAt: 2,
  config: {
    ...createDefaultTranscriptionConfig(),
    customPrompt: "saved-private-config".repeat(20_000),
  },
  fallbackModelIdentifier: "private-fallback",
  resultReference: {
    assetId: "asset",
    path: "derived/images/2026-11/asset/transcription.md",
    provider: "fixture",
    updatedAt: "2026-11-10T00:00:00Z",
  },
  overrideConfig: { customPrompt: "public override" },
  legacyResultText: "legacy result",
  resultPath: "derived/images/2026-11/asset/transcription.md",
  asset: {
    assetType: "image",
    filename: "fixture.png",
    path: "images/2026-11/fixture.png",
  },
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-history-retention-"));
  journal = new TranscriptionJournal(root);
});
afterEach(async () => {
  await journal.close();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-history-retention-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("releases hidden execution payload while retaining public task details and durable operation lookup", async () => {
  const original = job();
  await journal.accept(original);
  await journal.hide([original.id]);
  const retained = (await journal.operation(original.operationId))!;
  expect(retained).toEqual(
    expect.objectContaining({
      id: original.id,
      operationId: original.operationId,
      assetId: original.assetId,
      fingerprint: original.fingerprint,
      status: "completed",
      revision: 5,
      hiddenAt: expect.any(Number),
      overrideConfig: original.overrideConfig,
      asset: original.asset,
      legacyResultText: original.legacyResultText,
      resultPath: original.resultPath,
    })
  );
  expect(Buffer.byteLength(JSON.stringify(retained))).toBeLessThan(
    Buffer.byteLength(JSON.stringify(original)) / 20
  );
  expect(await journal.list()).toEqual([]);
  await journal.close();
  journal = new TranscriptionJournal(root);
  expect(await journal.get(original.id)).toEqual(retained);
  expect(await journal.operation(original.operationId)).toEqual(retained);
  expect(await journal.list()).toEqual([]);
});
it("migrates existing hidden payload once and leaves the current visible task configuration intact", async () => {
  const original = job();
  await journal.accept(original);
  await journal.close();
  const db = await openSessionDatabase(
    path.join(root, "transcription/tasks.sqlite")
  );
  const hidden = { ...original, hiddenAt: 100 };
  try {
    db.prepare(
      "UPDATE transcription_tasks SET body_json=? WHERE id='task'"
    ).run(JSON.stringify(hidden));
    db.prepare("INSERT INTO transcription_tasks VALUES(?,?,?,?,?)").run(
      "visible",
      "visible",
      "other",
      "completed",
      JSON.stringify({
        ...original,
        id: "visible",
        operationId: "visible",
        assetId: "other",
      })
    );
    db.exec(
      "DELETE FROM transcription_metadata WHERE key='hidden-receipts-v1'"
    );
  } finally {
    db.close();
  }
  journal = new TranscriptionJournal(root);
  const retained = (await journal.operation(original.operationId))!;
  expect(retained.config).toBeUndefined();
  expect(retained.revision).toBe(hidden.revision);
  expect((await journal.get("visible"))?.config).toEqual(original.config);
  expect((await journal.list()).map((item) => item.id)).toEqual(["visible"]);
});
it("restores compact and legacy hidden receipts and rejects a visible task with missing execution configuration", async () => {
  const db = await openSessionDatabase(":memory:");
  try {
    for (const name of ["incoming", "restored"])
      db.exec(
        "ATTACH DATABASE ':memory:' AS " +
          name +
          ";CREATE TABLE " +
          name +
          ".transcription_tasks(id TEXT,operation_id TEXT,asset_id TEXT,status TEXT,body_json TEXT);CREATE TABLE " +
          name +
          ".transcription_result_deletions(operation_id TEXT PRIMARY KEY,asset_id TEXT,status TEXT,body_json TEXT)"
      );
    const full = { ...job(), hiddenAt: 100 },
      compact = {
        ...full,
        id: "compact",
        operationId: "compact",
        config: undefined,
      };
    const put = db.prepare(
      "INSERT INTO incoming.transcription_tasks VALUES(?,?,?,?,?)"
    );
    for (const value of [full, compact])
      put.run(
        value.id,
        value.operationId,
        value.assetId,
        value.status,
        JSON.stringify(value)
      );
    prepareTranscriptionRestore(db, "incoming", "restored")();
    const restored = db
      .prepare("SELECT body_json FROM restored.transcription_tasks")
      .all()
      .map((row) => JSON.parse(String(row.body_json)));
    expect(restored).toHaveLength(2);
    for (const value of restored) {
      expect(value.config).toBeUndefined();
      expect(value.legacyResultText).toBe("legacy result");
      expect(value.overrideConfig).toEqual(full.overrideConfig);
    }
    const invalid = {
      ...compact,
      id: "invalid",
      operationId: "invalid",
      hiddenAt: undefined,
    };
    put.run(
      invalid.id,
      invalid.operationId,
      invalid.assetId,
      invalid.status,
      JSON.stringify(invalid)
    );
    expect(() =>
      prepareTranscriptionRestore(db, "incoming", "restored")
    ).toThrow();
  } finally {
    db.close();
  }
});
