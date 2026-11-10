// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import { readDatabaseStorage, compactDatabase } from "./storage";
import * as storageWorker from "./storage-worker";
let root: string, db: SessionDatabase;
const relative = "test.sqlite";
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-storage-"))
  );
  db = await openSessionDatabase(path.join(root, relative));
  db.exec(
    "PRAGMA busy_timeout=10; PRAGMA user_version=7; CREATE TABLE receipts(id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE INDEX receipt_body ON receipts(body);"
  );
  const insert = db.prepare("INSERT INTO receipts VALUES(?,?)");
  insert.run("retained", "accepted identity and cleared-result marker");
  insert.run("removed", "large output".repeat(200000));
  db.exec(
    "PRAGMA wal_checkpoint(TRUNCATE); DELETE FROM receipts WHERE id='removed';"
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  db.close(true);
  await fs.rm(root, { recursive: true, force: true });
});
function saved() {
  return {
    rows: db.prepare("SELECT * FROM receipts ORDER BY id").all(),
    schema: db
      .prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY name")
      .all(),
    version: db.prepare("PRAGMA user_version").get(),
  };
}
it("reclaims deleted pages and WAL while preserving logical records, schema, version and the owning connection", async () => {
  const original = saved();
  const before = await readDatabaseStorage(root, relative, db);
  expect(before.reusableBytes).toBeGreaterThan(1024 * 1024);
  const compacted = await compactDatabase(root, relative, db);
  expect(compacted.before).toEqual(before);
  expect(compacted.after.fileBytes + compacted.after.walBytes).toBeLessThan(
    before.fileBytes + before.walBytes
  );
  expect(compacted.after.reusableBytes).toBe(0);
  expect(saved()).toEqual(original);
  expect((await compactDatabase(root, relative, db)).before).toEqual(
    compacted.after
  );
  db.prepare("INSERT INTO receipts VALUES(?,?)").run("later", "new operation");
  db.close(true);
  db = await openSessionDatabase(path.join(root, relative));
  expect(
    db.prepare("SELECT body FROM receipts WHERE id='retained'").get()?.body
  ).toBe(original.rows[0].body);
  expect(
    db.prepare("SELECT body FROM receipts WHERE id='later'").get()?.body
  ).toBe("new operation");
});
it("preserves records on insufficient free space and permits a later retry", async () => {
  const original = saved();
  const disk = vi
    .spyOn(fs, "statfs")
    .mockResolvedValueOnce({ bavail: 0, bsize: 4096 } as Awaited<
      ReturnType<typeof fs.statfs>
    >);
  await expect(compactDatabase(root, relative, db)).rejects.toMatchObject({
    code: "REPOSITORY_STORAGE_SPACE",
  });
  expect(saved()).toEqual(original);
  disk.mockRestore();
  expect((await compactDatabase(root, relative, db)).after.reusableBytes).toBe(
    0
  );
});
it("reports an external reader that pins WAL and remains usable after the reader releases", async () => {
  const original = saved();
  const reader = await openSessionDatabase(path.join(root, relative));
  reader.exec("BEGIN");
  reader.prepare("SELECT * FROM receipts").all();
  let heartbeats = 0;
  const timer = setInterval(() => {
    heartbeats++;
  }, 10);
  try {
    await expect(compactDatabase(root, relative, db)).rejects.toMatchObject({
      code: "REPOSITORY_STORAGE_BUSY",
    });
    expect(saved()).toEqual(original);
    expect(heartbeats).toBeGreaterThan(0);
  } finally {
    clearInterval(timer);
    reader.exec("ROLLBACK");
    reader.close(true);
  }
  expect((await compactDatabase(root, relative, db)).after.reusableBytes).toBe(
    0
  );
});

it("retains records after a failed VACUUM and retries using the same connection", async () => {
  const original = saved();
  const failure = vi
    .spyOn(storageWorker, "compactOnWorker")
    .mockRejectedValueOnce(Error("maintenance worker exited"));
  await expect(compactDatabase(root, relative, db)).rejects.toMatchObject({
    code: "REPOSITORY_STORAGE_FAILED",
  });
  expect(saved()).toEqual(original);
  failure.mockRestore();
  expect((await compactDatabase(root, relative, db)).after.reusableBytes).toBe(
    0
  );
});
