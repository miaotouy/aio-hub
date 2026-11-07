// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "./repository";
import type {
  SessionDocument,
  SessionWriteCommand,
} from "../../shared/runtime/sessions";
export const sessionFixture = (id = "session-test"): SessionDocument => ({
  id,
  name: "Session",
  createdAt: "2026-11-07",
  updatedAt: "2026-11-07",
  messageCount: 0,
  rootNodeId: "root",
  activeLeafId: "root",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: [],
      content: "",
      role: "system",
      status: "complete",
    },
  },
});
let root: string;
const owners: SessionRepository[] = [];
function repository() {
  const value = new SessionRepository(root);
  owners.push(value);
  return value;
}
async function put(relative: string, value: unknown) {
  const filename = path.join(root, relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(
    filename,
    typeof value === "string" ? value : JSON.stringify(value),
    "utf8"
  );
  return filename;
}
const save = (
  owner: SessionRepository,
  session: SessionDocument,
  expectedRevision: number | null = null,
  operationId = crypto.randomUUID()
) => owner.save({ session, expectedRevision, operationId });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-sessions-"));
});
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.close();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
describe("backend session repository", () => {
  it("atomically owns session content and index, rejecting stale windows and replaying accepted operations after deletion/restart", async () => {
    const a = repository(),
      b = repository();
    const first = await save(a, sessionFixture());
    const left = (await a.get(first.id))!,
      right = (await b.get(first.id))!;
    const command: SessionWriteCommand = {
      operationId: "edit-receipt",
      expectedRevision: first.revision,
      session: { ...left.index, ...left.detail, name: "Accepted" },
    };
    const receipt = await a.save(command);
    await expect(
      save(
        b,
        { ...right.index, ...right.detail, name: "Lost update" },
        right.index.repositoryRevision!
      )
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    expect((await b.list()).sessions).toEqual([
      expect.objectContaining({
        name: "Accepted",
        repositoryRevision: receipt.revision,
      }),
    ]);
    const removed = await a.delete({
      id: first.id,
      operationId: "delete",
      expectedRevision: receipt.revision,
    });
    expect(await a.save(command)).toEqual(receipt);
    await expect(save(a, sessionFixture())).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });
    await a.close();
    await b.close();
    const restarted = repository();
    expect(await restarted.save(command)).toEqual(receipt);
    expect(await restarted.get(first.id)).toBeNull();
    expect((await restarted.list()).sessions).toEqual([]);
    expect(
      await restarted.delete({
        id: first.id,
        operationId: "delete",
        expectedRevision: receipt.revision,
      })
    ).toEqual(removed);
    await expect(
      restarted.save({
        ...command,
        session: { ...command.session, name: "Other" },
      })
    ).rejects.toMatchObject({ code: "SESSION_OPERATION_CONFLICT" });
  });
  it("migrates legacy content, favorite metadata and orphan messages while preserving original/corrupt sources and tombstones", async () => {
    const source = sessionFixture("legacy");
    source.nodes.root.childrenIds = [];
    source.nodes.orphan = {
      id: "orphan",
      parentId: "missing",
      childrenIds: [],
      role: "assistant",
      content: "Retained",
      status: "complete",
    };
    const filename = await put("llm-chat/sessions/legacy.json", source);
    const damaged = await put("llm-chat/sessions/broken.json", "{broken");
    await put("llm-chat/sessions-index.json", {
      version: "1",
      sessions: [
        { id: source.id, isFavorite: true, favoriteFolderId: "folder" },
      ],
      currentSessionId: source.id,
      favoriteFolders: [
        {
          id: "folder",
          name: "Saved",
          createdAt: "2026-11-07",
          updatedAt: "2026-11-07",
        },
      ],
    });
    const owner = repository(),
      initial = await owner.list();
    expect(initial).toMatchObject({
      legacySelection: "legacy",
      favoriteFolders: [{ id: "folder" }],
      issues: [{ id: "broken" }],
    });
    const loaded = (await owner.get(source.id))!;
    expect(loaded.index).toMatchObject({
      isFavorite: true,
      favoriteFolderId: "folder",
      messageCount: 1,
    });
    expect(loaded.detail.nodes.orphan).toMatchObject({
      parentId: "root",
      content: "Retained",
    });
    expect(await fs.readFile(filename, "utf8")).toBe(JSON.stringify(source));
    expect(await fs.readFile(damaged, "utf8")).toBe("{broken");
    expect(
      (await fs.readdir(path.join(root, "llm-chat/session-backups"))).length
    ).toBeGreaterThanOrEqual(3);
    await owner.delete({
      id: source.id,
      operationId: "remove-legacy",
      expectedRevision: loaded.index.repositoryRevision!,
    });
    expect((await owner.reconcile()).sessions).toEqual([]);
    await put("llm-chat/sessions/new-file.json", sessionFixture("new-file"));
    expect((await owner.reconcile()).sessions.map((item) => item.id)).toEqual([
      "new-file",
    ]);
  });
  it("keeps reading position out of accepted content and validates tree edits before committing", async () => {
    const owner = repository(),
      source = sessionFixture();
    source.nodes.root.childrenIds = ["a", "b"];
    source.nodes.a = {
      id: "a",
      parentId: "root",
      childrenIds: [],
      role: "assistant",
      content: "A",
      status: "complete",
    };
    source.nodes.b = {
      id: "b",
      parentId: "root",
      childrenIds: [],
      role: "assistant",
      content: "B",
      status: "complete",
    };
    source.activeLeafId = "a";
    source.nodes.root.lastSelectedChildId = "a";
    const first = await save(owner, source);
    const read = (await owner.get(source.id))!;
    const switched = { ...read.index, ...read.detail, activeLeafId: "b" };
    switched.nodes.root.lastSelectedChildId = "b";
    expect((await save(owner, switched, first.revision)).revision).toBe(
      first.revision
    );
    expect(
      (await owner.get(source.id))!.detail.nodes.root.lastSelectedChildId
    ).toBeUndefined();
    switched.nodes.a.parentId = "b";
    await expect(save(owner, switched, first.revision)).rejects.toMatchObject({
      code: "INVALID_SESSION_TREE",
    });
    expect((await owner.get(source.id))!.index.repositoryRevision).toBe(
      first.revision
    );
  });
  it("imports explicit versioned external edits, preserves unimported files and rejects old file baselines", async () => {
    const owner = repository();
    const first = await save(owner, sessionFixture());
    const filename = await owner.materialize(first.id);
    const raw = JSON.parse(await fs.readFile(filename, "utf8"));
    raw.name = "External";
    await fs.writeFile(filename, JSON.stringify(raw), "utf8");
    expect((await owner.get(first.id))!.index.name).toBe("Session");
    expect(await owner.materialize(first.id)).toBe(filename);
    expect(JSON.parse(await fs.readFile(filename, "utf8")).name).toBe(
      "External"
    );
    const command = {
      id: first.id,
      operationId: "external",
      expectedRevision: first.revision,
    };
    const accepted = await owner.refreshFile(command);
    expect((await owner.get(first.id))!.index).toMatchObject({
      name: "External",
      repositoryRevision: accepted.revision,
    });
    await expect(
      owner.refreshFile({
        ...command,
        operationId: "old-file",
        expectedRevision: accepted.revision,
      })
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    await owner.delete({
      id: first.id,
      operationId: "delete-external",
      expectedRevision: accepted.revision,
    });
    expect(await owner.refreshFile(command)).toEqual(accepted);
    expect(JSON.parse(await fs.readFile(filename, "utf8")).name).toBe(
      "External"
    );
  });
});

it("exports a transaction-consistent snapshot and restores through the owner while invalidating stale writers", async () => {
  const owner = repository();
  const command = {
    session: sessionFixture("archived"),
    expectedRevision: null,
    operationId: "original-archive-save",
  };
  const first = await owner.save(command);
  const stale = (await owner.get(first.id))!;
  const snapshot = await owner.exportRepository();
  await save(
    owner,
    { ...stale.index, ...stale.detail, name: "Live edit" },
    first.revision
  );
  const local = await save(owner, sessionFixture("local"));
  const relative = "llm-chat/session-transfer/import-test.sqlite";
  await fs.copyFile(snapshot, path.join(root, relative));
  const merge = { operationId: "merge-archive", relative, merge: true };
  await owner.importRepository(merge);
  expect((await owner.get(first.id))!.index.name).toBe("Live edit");
  const restore = { ...merge, operationId: "restore-archive", merge: false };
  const receipt = await owner.importRepository(restore);
  expect((await owner.get(first.id))!.index.name).toBe("Session");
  expect((await owner.get(first.id))!.index.repositoryRevision).toBeGreaterThan(
    first.revision
  );
  expect(await owner.get(local.id)).toBeNull();
  await expect(
    save(
      owner,
      { ...stale.index, ...stale.detail, name: "Stale" },
      first.revision
    )
  ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
  await fs.unlink(path.join(root, relative));
  expect(await owner.importRepository(restore)).toEqual(receipt);
  expect(await owner.save(command)).toEqual(first);
  await owner.close();
  const restarted = repository();
  expect(await restarted.importRepository(restore)).toEqual(receipt);
  expect(await restarted.get(local.id)).toBeNull();
});

it("requires explicit import to restore a deleted portable session and keeps late saves rejected", async () => {
  const owner = repository(),
    document = sessionFixture("restored");
  const first = await save(owner, document);
  await owner.delete({
    id: document.id,
    operationId: "remove-restored",
    expectedRevision: first.revision,
  });
  await expect(save(owner, document)).rejects.toMatchObject({
    code: "SESSION_NOT_FOUND",
  });
  const command = {
    session: document,
    operationId: "explicit-restore",
    expectedRevision: null,
  };
  const restored = await owner.importSession(command);
  expect(restored.revision).toBeGreaterThan(first.revision);
  await expect(
    save(owner, { ...document, name: "Late" }, first.revision)
  ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
  expect(await owner.importSession(command)).toEqual(restored);
});

it("migrates a durable legacy deletion even when its old content file survived a crash", async () => {
  const document = sessionFixture("legacy-deleted");
  await put(`llm-chat/sessions/${document.id}.json`, document);
  await put(`llm-chat/sessions-tombstones/${document.id}.json`, {
    sessionId: document.id,
    _persistence: { schema: 1, revision: Number.MAX_SAFE_INTEGER },
  });
  const owner = repository();
  expect((await owner.list()).sessions).toEqual([]);
  expect(await owner.get(document.id)).toBeNull();
  expect((await owner.reconcile()).sessions).toEqual([]);
  expect(
    JSON.parse(
      await fs.readFile(
        path.join(root, `llm-chat/sessions/${document.id}.json`),
        "utf8"
      )
    )
  ).toEqual(document);
});

it("owns request diagnostics with the session deletion boundary, lazily migrates old files and rejects stale writes", async () => {
  const owner = repository(),
    document = sessionFixture("diagnostics");
  const saved = await save(owner, document);
  const file = {
    schemaVersion: 1 as const,
    sessionId: document.id,
    updatedAt: 1,
    attempts: [],
    _persistence: { revision: 2 },
  };
  await put(`llm-chat/request-snapshots/${document.id}.json`, file);
  expect(await owner.readSnapshots(document.id)).toEqual(file);
  const next = { ...file, updatedAt: 3, _persistence: { revision: 3 } };
  await owner.writeSnapshots(next);
  await owner.writeSnapshots(next);
  await expect(owner.writeSnapshots(file)).rejects.toMatchObject({
    code: "SESSION_REVISION_CONFLICT",
  });
  await owner.delete({
    id: document.id,
    operationId: "delete-diagnostics",
    expectedRevision: saved.revision,
  });
  expect(await owner.readSnapshots(document.id)).toBeNull();
  await expect(
    owner.writeSnapshots({ ...file, _persistence: { revision: 4 } })
  ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  await owner.importSession({
    session: document,
    expectedRevision: null,
    operationId: "restore-diagnostics",
  });
  const empty = (await owner.readSnapshots(document.id))!;
  expect(empty.attempts).toEqual([]);
  await owner.writeSnapshots({
    ...empty,
    updatedAt: 5,
    _persistence: { revision: empty._persistence!.revision + 1 },
  });
  expect((await owner.readSnapshots(document.id))!.updatedAt).toBe(5);
});
