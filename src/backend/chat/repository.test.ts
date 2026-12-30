// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText, textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "./repository";
import { openSessionDatabase } from "./database";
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
      content: [],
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
  it("orders sessions by user sends across branches after backfilling legacy and missing headers", async () => {
    const owner = repository();
    const first = sessionFixture("first");
    first.updatedAt = "2026-11-12";
    first.nodes.root.childrenIds = ["newer", "older"];
    for (const [id, timestamp] of [
      ["newer", "2026-11-09"],
      ["older", "2026-11-08"],
    ]) {
      first.nodes[id] = {
        ...first.nodes.root,
        id,
        role: "user",
        parentId: "root",
        childrenIds: [],
        timestamp,
        updatedAt: first.updatedAt,
      };
    }
    first.nodes.newer.childrenIds = ["reply"];
    first.nodes.reply = {
      ...first.nodes.older,
      id: "reply",
      role: "assistant",
      parentId: "newer",
      timestamp: first.updatedAt,
    };
    await save(owner, first);
    await save(owner, {
      ...sessionFixture("second"),
      createdAt: "2026-11-10",
      updatedAt: "2026-11-10",
    });
    const expected = [
      expect.objectContaining({ id: "second", lastUserMessageAt: null }),
      expect.objectContaining({ id: "first", lastUserMessageAt: "2026-11-09" }),
    ];
    expect((await owner.list()).sessions).toEqual(expected);
    await owner.close();
    const db = await openSessionDatabase(
      path.join(root, "llm-chat/session-repository.sqlite")
    );
    try {
      db.exec(
        "UPDATE session_headers SET index_json=json_remove(index_json,'$.lastUserMessageAt') WHERE id='first'; DELETE FROM session_headers WHERE id='second';"
      );
    } finally {
      db.close();
    }
    expect((await repository().list()).sessions).toEqual(expected);
  });

  it("keeps metadata authoritative through unchanged saves, restart and archive without rewriting the tree", async () => {
    let owner = repository();
    const source = sessionFixture();
    source.nodes.root.content = textMessageParts("large body ".repeat(4096));
    const first = await save(owner, source);
    await owner.getSearchDocument(first.id);
    const db = await openSessionDatabase(
      path.join(root, "llm-chat/session-repository.sqlite")
    );
    try {
      const before = db
        .prepare("SELECT document_json FROM sessions WHERE id=?")
        .get(first.id)!.document_json;
      const read = (await owner.get(first.id))!;
      const index = {
        ...read.index,
        name: "Renamed",
        isFavorite: true,
        favoriteFolderId: "folder",
        updatedAt: "2026-12-09",
      };
      const changed = await owner.updateIndex({
        id: first.id,
        index,
        expectedRevision: first.revision,
        operationId: "metadata",
      });
      expect(
        db
          .prepare("SELECT document_json FROM sessions WHERE id=?")
          .get(first.id)!.document_json
      ).toBe(before);
      const loaded = (await owner.get(first.id))!;
      expect(loaded.index).toMatchObject({
        ...index,
        repositoryRevision: changed.revision,
      });
      expect(loaded.detail.updatedAt).toBe(index.updatedAt);
      expect(
        await save(
          owner,
          { ...loaded.index, ...loaded.detail },
          changed.revision
        )
      ).toEqual(changed);
      expect((await owner.getSearchDocument(first.id))!.name).toBe(index.name);
      const exported = JSON.parse(
        await fs.readFile(await owner.materialize(first.id), "utf8")
      );
      expect(exported).toMatchObject({
        name: index.name,
        isFavorite: true,
        favoriteFolderId: "folder",
        updatedAt: index.updatedAt,
      });
      const archive = await owner.exportRepository();
      const relative = path.relative(root, archive).split(path.sep).join("/");
      await owner.importRepository({
        operationId: "metadata-restore",
        relative,
        merge: false,
      });
      await owner.close();
      owner = repository();
      const restored = (await owner.get(first.id))!;
      expect(restored.index).toMatchObject({
        name: index.name,
        isFavorite: true,
        favoriteFolderId: "folder",
      });
      expect(restored.detail.nodes.root.content).toEqual(
        source.nodes.root.content
      );
      const {
        isFavorite: _favorite,
        favoriteFolderId: _folder,
        ...cleared
      } = restored.index;
      await owner.updateIndex({
        id: first.id,
        index: cleared,
        expectedRevision: restored.index.repositoryRevision!,
        operationId: "metadata-clear",
      });
      expect((await owner.get(first.id))!.index.isFavorite).toBeUndefined();
    } finally {
      db.close();
    }
  });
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
    command.session.nodes.root.content = textMessageParts("Accepted message");
    const receipt = await a.save(command);
    const stale: SessionWriteCommand = {
      operationId: "stale-window-save",
      expectedRevision: right.index.repositoryRevision!,
      session: { ...right.index, ...right.detail, name: "Lost update" },
    };
    stale.session.nodes.root.content = textMessageParts("Conflicting message");
    await expect(b.save(stale)).rejects.toMatchObject({
      code: "SESSION_REVISION_CONFLICT",
    });
    expect((await b.list()).sessions).toEqual([
      expect.objectContaining({
        name: "Accepted",
        repositoryRevision: receipt.revision,
      }),
    ]);
    const latest = (await b.get(first.id))!;
    expect(latest.detail.nodes.root.content).toEqual(
      textMessageParts("Accepted message")
    );
    const checkpoint = { ...latest.index, ...latest.detail };
    checkpoint.nodes.root.content = textMessageParts("Newer message");
    const newer = await save(b, checkpoint, receipt.revision);
    expect(await a.save(command)).toEqual(receipt);
    expect(await a.get(first.id)).toMatchObject({
      index: { repositoryRevision: newer.revision },
      detail: {
        nodes: { root: { content: textMessageParts("Newer message") } },
      },
    });
    const removed = await a.delete({
      id: first.id,
      operationId: "delete",
      expectedRevision: newer.revision,
    });
    expect(await a.save(command)).toEqual(receipt);
    await expect(save(a, sessionFixture())).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });
    await a.close();
    await b.close();
    const restarted = repository();
    await expect(restarted.save(stale)).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });
    expect(await restarted.save(command)).toEqual(receipt);
    expect(await restarted.get(first.id)).toBeNull();
    expect((await restarted.list()).sessions).toEqual([]);
    expect(
      await restarted.delete({
        id: first.id,
        operationId: "delete",
        expectedRevision: newer.revision,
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
      content: textMessageParts("Retained"),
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
      content: [{ type: "text", text: "Retained" }],
    });
    expect(await fs.readFile(filename, "utf8")).toBe(JSON.stringify(source));
    expect(await fs.readFile(damaged, "utf8")).toBe("{broken");
    expect(
      (await fs.readdir(path.join(root, "llm-chat/session-backups"))).length
    ).toBeGreaterThanOrEqual(3);
    const edited = await save(
      owner,
      { ...loaded.index, ...loaded.detail, name: "Edited in SQLite" },
      loaded.index.repositoryRevision!
    );
    await owner.close();
    const restarted = repository();
    expect((await restarted.reconcile()).sessions).toEqual([
      expect.objectContaining({
        id: source.id,
        name: "Edited in SQLite",
        repositoryRevision: edited.revision,
      }),
    ]);
    expect(await fs.readFile(filename, "utf8")).toBe(JSON.stringify(source));
    await restarted.delete({
      id: source.id,
      operationId: "remove-legacy",
      expectedRevision: edited.revision,
    });
    expect((await restarted.reconcile()).sessions).toEqual([]);
    await put("llm-chat/sessions/new-file.json", sessionFixture("new-file"));
    expect(
      (await restarted.reconcile()).sessions.map((item) => item.id)
    ).toEqual(["new-file"]);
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
      content: textMessageParts("A"),
      status: "complete",
    };
    source.nodes.b = {
      id: "b",
      parentId: "root",
      childrenIds: [],
      role: "assistant",
      content: textMessageParts("B"),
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
  it("leaves the saved SQLite message available for reload when only the legacy JSON remains", async () => {
    const source = sessionFixture("legacy-reload");
    source.nodes.root.content = textMessageParts("Legacy message");
    const original = JSON.stringify(source);
    const filename = await put(`llm-chat/sessions/${source.id}.json`, original);
    const owner = repository();
    const migrated = (await owner.get(source.id))!;
    expect(migrated.detail.nodes.root.content).toEqual(
      textMessageParts("Legacy message")
    );
    const latest = { ...migrated.index, ...migrated.detail };
    const savedContent = textMessageParts("Saved SQLite message");
    latest.nodes.root.content = savedContent;
    const saved = await save(owner, latest, migrated.index.repositoryRevision!);

    await expect(
      owner.refreshFile({
        id: source.id,
        operationId: "reload-without-edit-file",
        expectedRevision: saved.revision,
      })
    ).rejects.toMatchObject({ code: "SESSION_FILE_MISSING" });
    expect(await owner.get(source.id)).toMatchObject({
      index: { repositoryRevision: saved.revision },
      detail: { nodes: { root: { content: savedContent } } },
    });
    expect(await fs.readFile(filename, "utf8")).toBe(original);
  });

  it("imports explicit versioned external edits, preserves unimported files and rejects old file baselines", async () => {
    const owner = repository();
    const first = await save(owner, sessionFixture());
    const filename = await owner.materialize(first.id);
    const raw = JSON.parse(await fs.readFile(filename, "utf8"));
    raw.name = "External";
    raw.nodes.root.content = textMessageParts("Edited outside the app");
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
    expect(await owner.get(first.id)).toMatchObject({
      index: { name: "External", repositoryRevision: accepted.revision },
      detail: { nodes: { root: { content: raw.nodes.root.content } } },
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

  it("preserves both the SQLite edit and the external file when their revisions conflict", async () => {
    const owner = repository();
    const source = sessionFixture();
    const first = await save(owner, source);
    const filename = await owner.materialize(first.id);
    const external = JSON.parse(await fs.readFile(filename, "utf8"));
    external.nodes.root.content = textMessageParts("External edit");
    const externalRaw = JSON.stringify(external, null, 2);
    await fs.writeFile(filename, externalRaw, "utf8");
    const liveEdit = textMessageParts("SQLite edit");
    source.nodes.root.content = liveEdit;
    const latest = await save(owner, source, first.revision);
    await owner.close();

    const restarted = repository();
    await expect(
      restarted.refreshFile({
        id: first.id,
        operationId: "refresh-stale-export",
        expectedRevision: first.revision,
      })
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    expect(await restarted.get(first.id)).toMatchObject({
      index: { repositoryRevision: latest.revision },
      detail: { nodes: { root: { content: liveEdit } } },
    });
    expect(await restarted.materialize(first.id)).toBe(filename);
    expect(await fs.readFile(filename, "utf8")).toBe(externalRaw);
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

it("owns request diagnostics with the session deletion boundary, lazily migrates old files and rotates restored captures", async () => {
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
  const epoch = await owner.snapshots.prepare(document.id);
  await owner.snapshots.clear(document.id);
  expect(await owner.snapshots.prepare(document.id)).not.toBe(epoch);
  await owner.delete({
    id: document.id,
    operationId: "delete-diagnostics",
    expectedRevision: saved.revision,
  });
  expect(await owner.readSnapshots(document.id)).toBeNull();
  await expect(owner.snapshots.prepare(document.id)).rejects.toMatchObject({
    code: "SESSION_NOT_FOUND",
  });
  await owner.importSession({
    session: document,
    expectedRevision: null,
    operationId: "restore-diagnostics",
  });
  const empty = (await owner.readSnapshots(document.id))!;
  expect(empty.attempts).toEqual([]);
  expect(await owner.snapshots.prepare(document.id)).not.toBe(epoch);
});

// These cases protect accepted tree/history behavior across commands, stale
// writers and restart. They remain valid when storage/replay implementation changes.
describe("accepted tree commands", () => {
  const populated = () => {
    const value = sessionFixture();
    value.nodes.root.childrenIds = ["a", "b"];
    value.nodes.a = {
      id: "a",
      parentId: "root",
      childrenIds: ["child"],
      role: "assistant",
      content: textMessageParts("Original"),
      status: "complete",
      metadata: { agentId: "agent-test", modelId: "model", isQueued: true },
    };
    value.nodes.child = {
      id: "child",
      parentId: "a",
      childrenIds: [],
      role: "user",
      content: textMessageParts("Follow up"),
      status: "complete",
    };
    value.nodes.b = {
      id: "b",
      parentId: "root",
      childrenIds: [],
      role: "assistant",
      content: textMessageParts("Sibling"),
      status: "complete",
    };
    return value;
  };
  const command = (
    revision: number,
    mutation: import("../../shared/chat/tree").SessionTreeMutation,
    operationId = crypto.randomUUID()
  ) => ({
    id: "session-test",
    expectedRevision: revision,
    operationId,
    mutation,
  });
  it("keeps the original mention endpoint when an edit selects another branch and releases removed sources", async () => {
    const owner = repository();
    const source = populated();
    source.id = "camp";
    await save(owner, source);
    await save(owner, populated());
    const marker = "【@营地·k7m2】";
    const first = { sessionId: source.id, label: "营地", leafId: "a" };
    const edited = await owner.mutateTree(
      command(1, {
        kind: "edit",
        nodeId: "child",
        content: marker,
        sessionMentions: { k7m2: first },
      })
    );
    const second = { ...first, leafId: "b" };
    const fork = await owner.mutateTree(
      command(edited.receipt.revision, {
        kind: "branchFromEdit",
        nodeId: "child",
        content: marker,
        sessionMentions: { k7m2: second },
      })
    );
    const nodes = fork.snapshot!.detail.nodes;
    expect(nodes.child.metadata?.sessionMentions).toEqual({ k7m2: first });
    const id = fork.receipt.targetNodeId!;
    const [key] = Object.keys(nodes[id].metadata!.sessionMentions!);
    expect(key).not.toBe("k7m2");
    expect(getMessageText(nodes[id])).toBe("【@营地·" + key + "】");
    expect(nodes[id].metadata?.sessionMentions).toEqual({ [key]: second });
    const removed = await owner.mutateTree(
      command(fork.receipt.revision, {
        kind: "edit",
        nodeId: id,
        content: "直接回答",
      })
    );
    expect(removed.snapshot!.detail.nodes[id].metadata?.sessionMentions).toBeUndefined();
  });
  it("applies a delayed body edit to the latest tree and keeps independent sidebar changes through undo", async () => {
    const owner = repository();
    await save(owner, populated());
    const { index } = (await owner.get("session-test"))!;
    await owner.updateIndex({
      id: index.id,
      operationId: crypto.randomUUID(),
      expectedRevision: 1,
      index: { ...index, name: "Renamed" },
      fields: ["name"],
    });
    await owner.mutateTree(
      command(1, { kind: "edit", nodeId: "b", content: "Other branch" })
    );
    await owner.updateIndex({
      id: index.id,
      operationId: crypto.randomUUID(),
      expectedRevision: 1,
      index: { ...index, isFavorite: true },
      fields: ["isFavorite"],
    });
    const saved = await owner.mutateTree(
      command(1, { kind: "edit", nodeId: "a", content: "My edit" })
    );
    expect(saved.snapshot!.index).toMatchObject({
      name: "Renamed",
      isFavorite: true,
    });
    expect(getMessageText(saved.snapshot!.detail.nodes.a)).toBe("My edit");
    const undo = await owner.mutateTree(
      command(saved.receipt.revision, { kind: "undo" })
    );
    expect(getMessageText(undo.snapshot!.detail.nodes.a)).toBe("Original");
    expect(getMessageText(undo.snapshot!.detail.nodes.b)).toBe("Other branch");
    expect(undo.snapshot!.index).toMatchObject({
      name: "Renamed",
      isFavorite: true,
    });
  });
  it("accepts one generated branch identity, replays its receipt after restart, and rejects stale windows", async () => {
    const owner = repository();
    await save(owner, populated());
    const input = command(1, {
      kind: "branchFromEdit",
      nodeId: "a",
      content: "Edited",
      nodeData: {
        id: "injected",
        parentId: "child",
        childrenIds: ["root"],
        status: "generating",
        metadata: { modelId: "new", isQueued: true },
      },
    });
    const accepted = await owner.mutateTree(input);
    const id = accepted.receipt.targetNodeId!;
    expect(accepted.snapshot!.detail.nodes[id]).toMatchObject({
      parentId: "root",
      childrenIds: [],
      content: textMessageParts("Edited"),
      status: "complete",
      metadata: { modelId: "new", reasoningActive: false },
    });
    expect(
      accepted.snapshot!.detail.nodes[id].metadata?.isQueued
    ).toBeUndefined();
    expect(accepted.snapshot!.detail.nodes.a.content).toMatchObject([
      { type: "text", text: "Original" },
    ]);
    await owner.close();
    const reopened = repository();
    expect(await reopened.mutateTree(input)).toEqual(accepted);
    await expect(
      reopened.mutateTree(command(1, { kind: "delete", nodeId: "a" }))
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    const undo = await reopened.mutateTree(command(2, { kind: "undo" }));
    expect(undo.snapshot!.detail.nodes).toEqual(populated().nodes);
    // Dropping a message onto its existing parent must leave Redo available.
    const unchanged = await reopened.mutateTree(
      command(3, { kind: "move", nodeId: "child", parentId: "a" })
    );
    expect(unchanged.snapshot).toEqual(undo.snapshot);
    const redo = await reopened.mutateTree(command(3, { kind: "redo" }));
    expect(redo.snapshot!.detail.nodes[id]).toEqual(
      accepted.snapshot!.detail.nodes[id]
    );
    // The old receipt cannot claim a later revision as its accepted snapshot.
    expect(await reopened.mutateTree(input)).toEqual({
      receipt: accepted.receipt,
      snapshot: null,
    });
    await reopened.delete({
      id: "session-test",
      expectedRevision: 4,
      operationId: crypto.randomUUID(),
    });
    expect((await reopened.mutateTree(input)).receipt).toEqual(
      accepted.receipt
    );
    expect(await reopened.get("session-test")).toBeNull();
  });
  it("undoes compression deletion including both parent and returned-child links, and truncates redo on a new edit", async () => {
    const owner = repository(),
      input = populated();
    input.nodes.a.metadata = { isCompressionNode: true };
    await save(owner, input);
    const deleted = await owner.mutateTree(
      command(1, { kind: "delete", nodeId: "a" })
    );
    expect(deleted.snapshot!.detail.nodes.root.childrenIds).toEqual([
      "child",
      "b",
    ]);
    expect(deleted.snapshot!.detail.nodes.child.parentId).toBe("root");
    const undo = await owner.mutateTree(command(2, { kind: "undo" }));
    expect(undo.snapshot!.detail.nodes).toEqual(input.nodes);
    const edited = await owner.mutateTree(
      command(3, { kind: "edit", nodeId: "b", content: "New timeline" })
    );
    expect(edited.snapshot!.detail.historyIndex).toBe(
      edited.snapshot!.detail.history.length - 1
    );
    await expect(
      owner.mutateTree(command(4, { kind: "redo" }))
    ).rejects.toMatchObject({ code: "SESSION_HISTORY_UNAVAILABLE" });
    expect((await owner.get(input.id))!.detail.nodes.b.content).toMatchObject([
      { type: "text", text: "New timeline" },
    ]);
  });
  it("keeps every retained history state replayable after compaction", async () => {
    const owner = repository();
    await save(owner, populated());
    let revision = 1;
    for (let i = 0; i < 65; i++) {
      const result = await owner.mutateTree(
        command(revision, { kind: "edit", nodeId: "a", content: "Edit " + i })
      );
      revision = result.receipt.revision;
    }
    const current = (await owner.get("session-test"))!;
    expect(current.detail.history).toHaveLength(50);
    const first = await owner.mutateTree(
      command(revision, { kind: "jump", historyIndex: 0 })
    );
    expect(first.snapshot!.detail.nodes.a.content).toMatchObject([
      { type: "text", text: "Edit 15" },
    ]);
    const last = await owner.mutateTree(
      command(first.receipt.revision, { kind: "jump", historyIndex: 49 })
    );
    expect(last.snapshot!.detail.nodes.a.content).toMatchObject([
      { type: "text", text: "Edit 64" },
    ]);
    expect(last.snapshot!.detail.nodes.root.childrenIds).toEqual(["a", "b"]);
  });
  it("rejects cyclic/root mutations atomically and preserves child adoption in single-node moves", async () => {
    const owner = repository(),
      input = populated();
    await save(owner, input);
    for (const mutation of [
      { kind: "graft", nodeId: "a", parentId: "child" },
      { kind: "delete", nodeId: "root" },
      { kind: "move", nodeId: "a", parentId: "a" },
    ] as const)
      await expect(
        owner.mutateTree(command(1, mutation))
      ).rejects.toMatchObject({ code: "INVALID_SESSION_TREE_COMMAND" });
    expect((await owner.get(input.id))!.index.repositoryRevision).toBe(1);
    const moved = await owner.mutateTree(
      command(1, { kind: "move", nodeId: "a", parentId: "b" })
    );
    expect(moved.snapshot!.detail.nodes.a).toMatchObject({
      parentId: "b",
      childrenIds: [],
    });
    expect(moved.snapshot!.detail.nodes.child.parentId).toBe("root");
    const undo = await owner.mutateTree(command(2, { kind: "undo" }));
    expect(undo.snapshot!.detail.nodes).toEqual(input.nodes);
  });
  it("keeps accepted history on generation checkpoints and refuses Undo against a diverged tree", async () => {
    const owner = repository();
    await save(owner, populated());
    const edited = await owner.mutateTree(
      command(1, { kind: "edit", nodeId: "a", content: "Edited" })
    );
    const doc = { ...edited.snapshot!.index, ...edited.snapshot!.detail };
    doc.nodes.b.content = textMessageParts("New generation");
    doc.history = [];
    doc.historyIndex = -1;
    await save(owner, doc, 2);
    expect((await owner.get(doc.id))!.detail.history).toEqual(
      edited.snapshot!.detail.history
    );
    await expect(
      owner.mutateTree(command(3, { kind: "undo" }))
    ).rejects.toMatchObject({ code: "SESSION_HISTORY_DIVERGED" });
    const next = await owner.mutateTree(
      command(3, { kind: "edit", nodeId: "a", content: "Later edit" })
    );
    const undo = await owner.mutateTree(
      command(next.receipt.revision, { kind: "undo" })
    );
    expect(undo.snapshot!.detail.nodes.a.content).toMatchObject([
      { type: "text", text: "Edited" },
    ]);
    expect(undo.snapshot!.detail.nodes.b.content).toMatchObject([
      { type: "text", text: "New generation" },
    ]);
  });
});

it("creates a plain sibling from a node without optional metadata or attachments", async () => {
  const owner = repository(),
    input = sessionFixture();
  input.nodes.root.childrenIds = ["plain"];
  input.nodes.plain = {
    id: "plain",
    parentId: "root",
    childrenIds: [],
    role: "user",
    content: textMessageParts("Plain content"),
    timestamp: new Date(Date.now() - 60_000 + 8 * 3600_000)
      .toISOString()
      .replace("Z", "+08:00"),
    status: "complete",
  };
  await save(owner, input);
  const created = await owner.mutateTree({
    id: input.id,
    expectedRevision: 1,
    operationId: crypto.randomUUID(),
    mutation: { kind: "branch", nodeId: "plain" },
  });
  const sibling = created.snapshot!.detail.nodes[created.receipt.targetNodeId!];
  expect(sibling).toMatchObject({
    parentId: "root",
    role: "user",
    content: [{ type: "text", text: "Plain content" }],
    metadata: {},
  });
  expect(sibling.attachments).toBeUndefined();
  expect(created.snapshot!.detail.activeLeafId).toBe(sibling.id);
  const reset = await owner.mutateTree({
    id: input.id,
    expectedRevision: 2,
    operationId: crypto.randomUUID(),
    mutation: { kind: "clearHistory" },
  });
  expect(reset.snapshot!.detail.history).toHaveLength(1);
  expect(reset.snapshot!.detail.historyIndex).toBe(0);
});

it("keeps history replay aligned with canonical VCP tool roles after advanced edits", async () => {
  const owner = repository(),
    input = sessionFixture();
  input.nodes.root.childrenIds = ["tool"];
  input.nodes.tool = {
    id: "tool",
    parentId: "root",
    childrenIds: [],
    role: "tool",
    content: textMessageParts("Old result"),
    status: "complete",
    metadata: { vcpResponse: { requestId: "request", kind: "tool" } },
  };
  await save(owner, input);
  const edited = await owner.mutateTree({
    id: input.id,
    expectedRevision: 1,
    operationId: crypto.randomUUID(),
    mutation: {
      kind: "update",
      nodeId: "tool",
      updates: {
        role: "assistant",
        content: textMessageParts("Updated result"),
      },
    },
  });
  expect(edited.snapshot!.detail.nodes.tool.role).toBe("tool");
  const undone = await owner.mutateTree({
    id: input.id,
    expectedRevision: 2,
    operationId: crypto.randomUUID(),
    mutation: { kind: "undo" },
  });
  expect(undone.snapshot!.detail.nodes.tool).toMatchObject({
    role: "tool",
    content: [{ type: "text", text: "Old result" }],
  });
  const redone = await owner.mutateTree({
    id: input.id,
    expectedRevision: 3,
    operationId: crypto.randomUUID(),
    mutation: { kind: "redo" },
  });
  expect(redone.snapshot!.detail.nodes.tool).toMatchObject({
    role: "tool",
    content: [{ type: "text", text: "Updated result" }],
  });
});

it("keeps Undo available after derived token cache updates and invalidates only changed nodes", async () => {
  const owner = repository(),
    input = sessionFixture();
  input.nodes.root.childrenIds = ["a", "b"];
  for (const id of ["a", "b"])
    input.nodes[id] = {
      id,
      parentId: "root",
      childrenIds: [],
      role: "assistant",
      content: textMessageParts("Original " + id),
      status: "complete",
    };
  await save(owner, input);
  const edited = await owner.mutateTree({
    id: input.id,
    expectedRevision: 1,
    operationId: crypto.randomUUID(),
    mutation: { kind: "edit", nodeId: "a", content: "Edited" },
  });
  const checkpoint = { ...edited.snapshot!.index, ...edited.snapshot!.detail };
  checkpoint.nodes.a.metadata = { contentTokens: 999 };
  checkpoint.nodes.b.metadata = { contentTokens: 123 };
  await save(owner, checkpoint, 2);
  const undone = await owner.mutateTree({
    id: input.id,
    expectedRevision: 3,
    operationId: crypto.randomUUID(),
    mutation: { kind: "undo" },
  });
  expect(undone.snapshot!.detail.nodes.a.content).toMatchObject([
    { type: "text", text: "Original a" },
  ]);
  expect(
    undone.snapshot!.detail.nodes.a.metadata?.contentTokens
  ).toBeUndefined();
  expect(undone.snapshot!.detail.nodes.b.metadata?.contentTokens).toBe(123);
  const redone = await owner.mutateTree({
    id: input.id,
    expectedRevision: 4,
    operationId: crypto.randomUUID(),
    mutation: { kind: "redo" },
  });
  expect(redone.snapshot!.detail.nodes.a.content).toMatchObject([
    { type: "text", text: "Edited" },
  ]);
  expect(redone.snapshot!.detail.nodes.b.metadata?.contentTokens).toBe(123);
});

it.each([
  { name: "primary", primary: true, temporary: true, expected: 1 },
  { name: "backup", primary: false, temporary: false, expected: 7 },
  { name: "latest temporary", primary: false, temporary: true, expected: 9 },
])(
  "selects the $name legacy index while retaining every original source",
  async ({ primary, temporary, expected }) => {
    const document = sessionFixture("recovered");
    await put("llm-chat/sessions/recovered.json", document);
    const index = (revision: number) =>
      JSON.stringify({
        version: "1.1.2",
        sessions: [{ id: document.id }],
        currentSessionId: document.id,
        favoriteFolders: [
          {
            id: "folder-" + revision,
            name: "Recovered " + revision,
            createdAt: "2026-11-10",
            updatedAt: "2026-11-10",
          },
        ],
        _persistence: { revision },
      });
    const sources = new Map([
      ["llm-chat/sessions-index.json", primary ? index(1) : "{broken"],
      ["llm-chat/sessions-index.json.bak", index(7)],
    ]);
    if (temporary) {
      sources.set("llm-chat/.sessions-index.json.old.tmp", index(2));
      sources.set("llm-chat/.sessions-index.json.latest.tmp", index(9));
    }
    for (const [relative, raw] of sources) await put(relative, raw);
    const owner = repository(),
      catalog = await owner.list();
    expect(catalog.sessions.map((s) => s.id)).toEqual([document.id]);
    expect(catalog.favoriteFolders[0].id).toBe("folder-" + expected);
    expect(catalog.legacySelection).toBe(document.id);
    for (const [relative, raw] of sources)
      expect(await fs.readFile(path.join(root, relative), "utf8")).toBe(raw);
    const backups = await fs.readdir(
      path.join(root, "llm-chat/session-backups")
    );
    const rawBackups = await Promise.all(
      backups.map((name) =>
        fs.readFile(path.join(root, "llm-chat/session-backups", name), "utf8")
      )
    );
    expect(rawBackups).toEqual(expect.arrayContaining([...sources.values()]));
  }
);
it("clears only quarantined files through the current owner while retaining diagnostics, original sources and the manifest", async () => {
  await put("llm-chat/sessions/broken.json", "{broken");
  const owner = repository();
  await owner.list();
  const issues = await owner.diagnostics();
  expect(issues.some((issue) => issue.id === "broken")).toBe(true);
  await put("llm-chat/sessions-corrupt/corruption-manifest.json", {
    retained: true,
  });
  const before = await fs.readdir(path.join(root, "llm-chat/sessions-corrupt"));
  expect(before.some((name) => name.startsWith("broken."))).toBe(true);
  expect(await owner.clearQuarantine()).toBe(before.length - 1);
  expect(await owner.clearQuarantine()).toBe(0);
  expect(
    await fs.readdir(path.join(root, "llm-chat/sessions-corrupt"))
  ).toEqual(["corruption-manifest.json"]);
  expect(await owner.diagnostics()).toEqual(issues);
  expect(
    await fs.readFile(path.join(root, "llm-chat/sessions/broken.json"), "utf8")
  ).toBe("{broken");
});

it("reads and writes its live SQLite repository through a mounted session data directory", async () => {
  const app = path.join(root, "app"),
    volume = path.join(root, "session-volume");
  await Promise.all([fs.mkdir(app), fs.mkdir(volume)]);
  await fs.symlink(
    volume,
    path.join(app, "llm-chat"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const owner = new SessionRepository(app);
  owners.push(owner);
  const receipt = await save(owner, sessionFixture("mounted-session"));
  expect((await owner.get("mounted-session"))?.index.repositoryRevision).toBe(
    receipt.revision
  );
  expect(
    (await fs.stat(path.join(volume, "session-repository.sqlite"))).isFile()
  ).toBe(true);
});
