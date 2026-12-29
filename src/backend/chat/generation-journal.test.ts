// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "./repository";
import { openSessionDatabase } from "./database";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  ChatGenerationCommand,
  ChatGenerationPartUpdate,
  ChatGenerationSnapshot,
} from "../../shared/runtime/chat-generation";

let root: string;
const owners: SessionRepository[] = [];
const repository = (
  getAgent?: ConstructorParameters<typeof SessionRepository>[1]
) => {
  const owner = new SessionRepository(root, getAgent);
  owners.push(owner);
  return owner;
};
const session = (id = "session"): SessionDocument => ({
  id,
  name: "Chat",
  createdAt: "2026-11-07",
  updatedAt: "2026-11-07",
  messageCount: 1,
  rootNodeId: "root",
  activeLeafId: "user",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: ["user"],
      role: "system",
      content: [],
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      role: "user",
      content: textMessageParts("Hello"),
      status: "complete",
    },
  },
});
const document = async (owner: SessionRepository, id = "session") => {
  const saved = (await owner.get(id))!;
  return { ...saved.index, ...saved.detail } as SessionDocument;
};
async function prepare(owner: SessionRepository, id = "session") {
  const saved = await owner.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: session(id),
  });
  const seed = await document(owner, id);
  seed.nodes.user.childrenIds.push("assistant");
  seed.nodes.assistant = {
    id: "assistant",
    parentId: "user",
    childrenIds: [],
    role: "assistant",
    content: [],
    status: "generating",
  };
  seed.activeLeafId = "assistant";
  const command: ChatGenerationCommand = {
    operationId: crypto.randomUUID(),
    sessionId: id,
    expectedSessionRevision: saved.revision,
    targetNodeId: "user",
    mode: "reply",
    agent: { id: "agent", expectedRevision: 3 },
  };
  return {
    command,
    seed: {
      session: seed,
      assistantNodeId: "assistant",
      binding: {
        agentId: "agent",
        agentRevision: 3,
        profileId: "channel:fixture",
        modelId: "provider/model",
      },
    },
  };
}
async function start(owner: SessionRepository, id = "session") {
  const prepared = await prepare(owner, id);
  const journal = owner.generations;
  const receipt = await journal.accept(
    prepared.command,
    prepared.seed,
    journal.ownerId
  );
  const run = await journal.checkpoint({
    id: receipt.id,
    expectedRevision: 1,
    expectedSessionRevision: receipt.acceptedSessionRevision,
    ownerId: journal.ownerId,
    status: "running",
  });
  return { ...prepared, receipt, run, journal };
}
const checkpoint = (run: ChatGenerationSnapshot) => ({
  id: run.id,
  expectedRevision: run.revision,
  expectedSessionRevision: run.sessionRevision,
  ownerId: run.ownerId,
});
const reasoning = (text: string) => ({
  id: "reasoning",
  type: "reasoning" as const,
  text,
});
const write = (
  journal: SessionRepository["generations"],
  run: ChatGenerationSnapshot,
  update: ChatGenerationPartUpdate
) =>
  journal.append({
    id: run.id,
    expectedRevision: run.revision,
    ownerId: run.ownerId,
    nodeId: "assistant",
    update,
  });
const append = (
  journal: SessionRepository["generations"],
  run: ChatGenerationSnapshot,
  text: string,
  offset = 0,
  partId = "text"
) => write(journal, run, { type: "part-delta", partId, delta: text, offset });
async function startPart(
  journal: SessionRepository["generations"],
  run: ChatGenerationSnapshot,
  text: string,
  index = 0,
  partId = "text",
  type: "text" | "reasoning" = "text"
) {
  run = await write(journal, run, {
    type: "part-start",
    index,
    part: { id: partId, type, text: "" },
  });
  return append(journal, run, text, 0, partId);
}
async function archive(owner: SessionRepository) {
  const filename = await owner.exportRepository();
  const relative = `llm-chat/session-transfer/${crypto.randomUUID()}.sqlite`;
  await fs.copyFile(filename, path.join(root, relative));
  return relative;
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-generation-"));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const owner of owners.splice(0)) await owner.close();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});

it("observes a session revision and its active runs, including its deletion", async () => {
  const owner = repository(),
    journal = owner.generations;
  expect(await owner.observeHead("missing")).toBeNull();
  const { command, seed } = await prepare(owner);
  expect(await owner.observeHead(command.sessionId)).toMatchObject({
    runCount: 0,
    activeRunIds: [],
  });
  const receipt = await journal.accept(command, seed, journal.ownerId);
  await start(owner, "other-session");
  const activeHead = {
    revision: receipt.acceptedSessionRevision,
    deleted: false,
    runCount: 1,
    activeRunIds: [receipt.id],
  };
  expect(await owner.observeHead(command.sessionId)).toEqual(activeHead);
  let run = await journal.get(receipt.id);
  for (const status of ["running", "waitingApproval"] as const) {
    run = await journal.checkpoint({ ...checkpoint(run), status });
    expect(await owner.observeHead(command.sessionId)).toEqual(activeHead);
  }
  await journal.cancel(receipt.id);
  const saved = (await owner.get(command.sessionId))!;
  expect(await owner.observeHead(command.sessionId)).toEqual({
    revision: saved.index.repositoryRevision,
    deleted: false,
    runCount: 1,
    activeRunIds: [],
  });
  const removed = await owner.delete({
    id: command.sessionId,
    operationId: "delete-observed-session",
    expectedRevision: saved.index.repositoryRevision!,
  });
  expect(await owner.observeHead(command.sessionId)).toEqual({
    revision: removed.revision,
    deleted: true,
    runCount: 1,
    activeRunIds: [],
  });
});

it("advances saved session activity on acceptance, output checkpoints and completion", async () => {
  const owner = repository();
  const prepared = await prepare(owner);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-03T06:00:00Z"));
  const journal = owner.generations;
  const receipt = await journal.accept(
    prepared.command,
    prepared.seed,
    journal.ownerId
  );
  const expectActivity = async () => {
    const saved = (await owner.get("session"))!;
    expect(saved.index.updatedAt).toBe(new Date().toISOString());
    expect(saved.detail.updatedAt).toBe(saved.index.updatedAt);
  };
  await expectActivity();
  let run = await journal.get(receipt.id);
  run = await journal.checkpoint({ ...checkpoint(run), status: "running" });
  const lagging = await document(owner);
  vi.setSystemTime(new Date("2026-12-03T06:10:00Z"));
  run = await startPart(journal, run, "answer");
  run = await journal.checkpoint({ ...checkpoint(run), session: lagging });
  await expectActivity();
  vi.setSystemTime(new Date("2026-12-03T06:20:00Z"));
  const final = await document(owner);
  final.nodes.assistant.status = "complete";
  await journal.checkpoint({
    ...checkpoint(run),
    status: "completed",
    session: final,
  });
  await expectActivity();
});

it("accepts session and run atomically, replays receipts before mutable dependencies and survives deletion/restart", async () => {
  const owner = repository(),
    journal = owner.generations;
  const prepared = await prepare(owner);
  await expect(
    journal.accept(
      prepared.command,
      { ...prepared.seed, assistantNodeId: "missing" },
      journal.ownerId
    )
  ).rejects.toMatchObject({ code: "INVALID_CHAT_GENERATION" });
  expect((await owner.get("session"))!.index.repositoryRevision).toBe(1);
  expect(await journal.list()).toEqual([]);
  const receipt = await journal.accept(
    prepared.command,
    prepared.seed,
    journal.ownerId
  );
  expect((await owner.get("session"))!.detail.nodes.assistant.status).toBe(
    "generating"
  );
  expect(
    await journal.accept(prepared.command, undefined, journal.ownerId)
  ).toEqual(receipt);
  await owner.delete({
    id: "session",
    operationId: "delete",
    expectedRevision: receipt.acceptedSessionRevision,
  });
  expect((await journal.get(receipt.id)).status).toBe("interrupted");
  await owner.close();
  const restarted = repository();
  expect(
    await restarted.generations.accept(
      prepared.command,
      undefined,
      restarted.generations.ownerId
    )
  ).toEqual(receipt);
  expect(await restarted.get("session")).toBeNull();
  await expect(
    restarted.generations.accept(
      { ...prepared.command, mode: "continue" },
      undefined,
      restarted.generations.ownerId
    )
  ).rejects.toMatchObject({ code: "SESSION_OPERATION_CONFLICT" });
});

it("journals exact UTF-16 offsets and merges accepted text into lagging checkpoints including terminal saves", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  let run = initial;
  const lagging = await document(owner);
  const initialCursor = (await journal.read(run.id)).cursor;
  run = await startPart(journal, run, "你😀");
  await expect(append(journal, run, "bad", 2)).rejects.toMatchObject({
    code: "CHAT_GENERATION_OFFSET_CONFLICT",
  });
  run = await append(journal, run, "好", 3);
  run = await startPart(journal, run, "思考😀", 1, "reasoning", "reasoning");
  const streamed = await journal.read(run.id, initialCursor);
  expect(streamed.events).toMatchObject([
    { type: "part-start", part: { id: "text", type: "text" }, index: 0 },
    { type: "part-delta", partId: "text", delta: "你😀", offset: 0 },
    { type: "part-delta", partId: "text", delta: "好", offset: 3 },
    {
      type: "part-start",
      part: { id: "reasoning", type: "reasoning" },
      index: 1,
    },
    { type: "part-delta", partId: "reasoning", delta: "思考😀", offset: 0 },
  ]);
  run = await journal.checkpoint({ ...checkpoint(run), session: lagging });
  expect((await document(owner)).nodes.assistant).toMatchObject({
    content: [...textMessageParts("你😀好"), reasoning("思考😀")],
  });
  const beforeFinal = await document(owner);
  run = await startPart(journal, run, "！", 2, "tail");
  beforeFinal.nodes.assistant.status = "complete";
  run = await journal.checkpoint({
    ...checkpoint(run),
    status: "completed",
    session: beforeFinal,
  });
  expect(run.status).toBe("completed");
  expect((await document(owner)).nodes.assistant.content).toEqual([
    ...textMessageParts("你😀好"),
    reasoning("思考😀"),
    ...textMessageParts("！", "tail"),
  ]);
  expect((await document(owner)).history).toHaveLength(1);
  await expect(append(journal, run, "late", 5)).rejects.toMatchObject({
    code: "CHAT_GENERATION_TERMINAL",
  });
});

it("retains surrogate pairs split across deltas through archive and terminal recovery", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  let run = await startPart(journal, initial, "\ud83d");
  await journal.compactStreams(run.id, run.revision, run.ownerId);
  run = await append(journal, run, "\ude00好", 1);
  expect(run.streamBytes).toBe(7);
  expect((await journal.read(run.id)).projection?.[0].parts[0].text).toBe(
    "😀好"
  );
  const relative = await archive(owner);
  await owner.importRepository({
    operationId: "split-surrogate",
    relative,
    merge: false,
  });
  const restored = await journal.get(run.id);
  expect(restored.streamBytes).toBe(7);
  expect((await journal.read(run.id)).projection?.[0].parts[0].text).toBe(
    "😀好"
  );
});

it("reconciles retained-event gaps from a full durable projection and pages current cursors without duplicates", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  let run = initial;
  const cursor = (await journal.read(run.id)).cursor;
  run = await startPart(journal, run, "x");
  for (let i = 1; i < 270; i++) run = await append(journal, run, "x", i);
  const result = await journal.read(run.id, cursor);
  expect(result).toMatchObject({
    reconcile: true,
    hasMore: false,
    projection: [
      {
        nodeId: "assistant",
        parts: textMessageParts("x".repeat(270)),
        activePartIds: ["text"],
      },
    ],
  });
  const page1 = await journal.read(run.id, {
    ownerId: run.ownerId,
    sequence: run.sequence - 256,
  });
  expect(page1.reconcile).toBe(false);
  expect(page1.events).toHaveLength(128);
  expect(page1.hasMore).toBe(true);
  const page2 = await journal.read(run.id, page1.cursor);
  expect(page2.events).toHaveLength(128);
  expect(page2.events[0].sequence).toBe(
    page1.events[page1.events.length - 1].sequence + 1
  );
  expect(page2.hasMore).toBe(false);
  expect((await journal.read(run.id, page2.cursor)).events).toEqual([]);
}, 30_000);

it.each(["completed", "cancelled", "error", "interrupted"] as const)(
  "retires %s delta bodies while reconnecting from final durable output",
  async (status) => {
    const owner = repository();
    const { journal, run: initial } = await start(owner);
    const beforeStreaming = (await journal.read(initial.id)).cursor;
    let run = await startPart(journal, initial, "正文😀".repeat(1024));
    run = await startPart(journal, run, "思考😀", 1, "reasoning", "reasoning");
    const beforeTerminal = (await journal.read(run.id)).cursor;
    let parts = [
      ...textMessageParts("正文😀".repeat(1024)),
      reasoning("思考😀"),
    ];
    if (status === "completed") {
      const final = await document(owner);
      parts = final.nodes.assistant.content = [
        ...textMessageParts("asset://final-output"),
        reasoning("思考😀"),
      ];
      run = await journal.checkpoint({
        ...checkpoint(run),
        session: final,
        status,
        replaceOutput: true,
      });
    } else if (status === "cancelled") run = await journal.cancel(run.id);
    else run = await journal.seal(run.id, run.ownerId, status, "已结束");
    for (const cursor of [beforeStreaming, beforeTerminal]) {
      const read = await journal.read(run.id, cursor);
      expect(read).toMatchObject({
        snapshot: { status, sequence: run.sequence },
        reconcile: true,
        hasMore: false,
        events: [],
        projection: [{ nodeId: "assistant", parts }],
      });
      expect(await journal.read(run.id, read.cursor)).toMatchObject({
        reconcile: false,
        hasMore: false,
        events: [],
      });
    }
    const db = await openSessionDatabase(
      path.join(root, "llm-chat/session-repository.sqlite"),
      { readonly: true }
    );
    try {
      expect(
        db
          .prepare(
            "SELECT count(*) AS count FROM chat_generation_events WHERE run_id=?"
          )
          .get(run.id)?.count
      ).toBe(0);
    } finally {
      db.close();
    }
  }
);

it("retires legacy terminal events once without changing active cursors, outputs or replay receipts", async () => {
  const owner = repository();
  const { journal, run: initial, command, receipt } = await start(owner);
  const cursor = (await journal.read(initial.id)).cursor;
  const run = await startPart(journal, initial, "历史正文😀".repeat(1024));
  const legacy = (await journal.read(run.id, cursor)).events;
  await journal.cancel(run.id);
  const active = await start(owner, "active-session");
  const activeCursor = (await journal.read(active.run.id)).cursor;
  await startPart(journal, active.run, "仍在生成😀");
  const activeRead = await journal.read(active.run.id, activeCursor);
  await owner.close();
  const filename = path.join(root, "llm-chat/session-repository.sqlite");
  const oldDb = await openSessionDatabase(filename);
  try {
    oldDb
      .prepare("DELETE FROM metadata WHERE id=?")
      .run("terminalGenerationEventsRetired");
    for (const event of legacy)
      oldDb
        .prepare(
          "INSERT INTO chat_generation_events(run_id,sequence,body_json) VALUES(?,?,?)"
        )
        .run(run.id, event.sequence, JSON.stringify(event));
  } finally {
    oldDb.close();
  }
  const restarted = repository();
  expect(await restarted.generations.read(run.id, cursor)).toMatchObject({
    snapshot: { status: "cancelled" },
    reconcile: true,
    projection: [{ parts: textMessageParts("历史正文😀".repeat(1024)) }],
  });
  expect(await restarted.generations.read(active.run.id, activeCursor)).toEqual(
    activeRead
  );
  expect(
    await restarted.generations.accept(
      command,
      undefined,
      restarted.generations.ownerId
    )
  ).toEqual(receipt);
  const db = await openSessionDatabase(filename, { readonly: true });
  try {
    expect(
      db
        .prepare(
          "SELECT count(*) AS count FROM chat_generation_events WHERE run_id=?"
        )
        .get(run.id)?.count
    ).toBe(0);
    expect(
      db
        .prepare(
          "SELECT count(*) AS count FROM chat_generation_events WHERE run_id=?"
        )
        .get(active.run.id)?.count
    ).toBeGreaterThan(0);
    expect(
      db
        .prepare("SELECT value_json FROM metadata WHERE id=?")
        .get("terminalGenerationEventsRetired")?.value_json
    ).toBe("true");
  } finally {
    db.close();
  }
});

it("rolls back stale checkpoints and keeps later user edits authoritative when cancellation seals output", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  const run = await startPart(journal, initial, "partial");
  const lagging = await document(owner);
  const edited = { ...lagging, name: "User edit" };
  await owner.save({
    operationId: "edit",
    expectedRevision: run.sessionRevision,
    session: edited,
  });
  await expect(
    journal.checkpoint({
      ...checkpoint(run),
      session: lagging,
      status: "completed",
    })
  ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
  // Supplying a newer version alone cannot silently rebase an old full-session buffer.
  await expect(
    journal.checkpoint({
      ...checkpoint(run),
      expectedSessionRevision: run.sessionRevision + 1,
      session: lagging,
    })
  ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
  expect(await journal.get(run.id)).toEqual(run);
  const cancelled = await journal.cancel(run.id);
  expect(cancelled.status).toBe("cancelled");
  expect(await journal.cancel(run.id)).toEqual(cancelled);
  expect((await document(owner)).name).toBe("User edit");
  expect((await journal.read(run.id)).projection![0].parts).toEqual(
    textMessageParts("partial")
  );
  await expect(append(journal, run, "late", 7)).rejects.toMatchObject({
    code: "CHAT_GENERATION_TERMINAL",
  });
});

it("preserves partial output on cancellation and restart while invalidating the old owner's cursor and writer", async () => {
  const owner = repository();
  const { journal, run: initial, command, receipt } = await start(owner);
  let run = await startPart(journal, initial, "unfinished");
  run = await startPart(journal, run, "reason", 1, "reasoning", "reasoning");
  const cursor = (await journal.read(run.id)).cursor;
  await owner.close();
  const restarted = repository(),
    next = restarted.generations;
  expect(await next.recover()).toBe(1);
  expect(await next.recover()).toBe(0);
  expect((await next.read(run.id, cursor)).reconcile).toBe(true);
  expect((await document(restarted)).nodes.assistant).toMatchObject({
    content: [...textMessageParts("unfinished"), reasoning("reason")],
    status: "error",
  });
  await expect(
    next.checkpoint({ ...checkpoint(run), status: "running" })
  ).rejects.toMatchObject({ code: "CHAT_GENERATION_TERMINAL" });
  expect(await next.accept(command, undefined, next.ownerId)).toEqual(receipt);
  const another = await start(restarted, "cancel-session");
  const partial = await startPart(
    another.journal,
    another.run,
    "cancelled content"
  );
  await another.journal.cancel(partial.id);
  expect(
    (await document(restarted, "cancel-session")).nodes.assistant
  ).toMatchObject({
    content: textMessageParts("cancelled content"),
    status: "error",
  });
});

it("requires an explicit terminal replacement for final asset transforms and rolls back conflicting output", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  const run = await startPart(
    journal,
    initial,
    "data:image/png;base64,fixture"
  );
  const final = await document(owner);
  final.nodes.assistant.content = textMessageParts("asset://image");
  final.nodes.assistant.status = "complete";
  await expect(
    journal.checkpoint({
      ...checkpoint(run),
      session: final,
      status: "completed",
    })
  ).rejects.toMatchObject({ code: "CHAT_GENERATION_OUTPUT_CONFLICT" });
  expect(await journal.get(run.id)).toEqual(run);
  await journal.checkpoint({
    ...checkpoint(run),
    session: final,
    status: "completed",
    replaceOutput: true,
  });
  expect((await journal.read(run.id)).projection![0].parts).toEqual(
    textMessageParts("asset://image")
  );
  expect((await document(owner)).nodes.assistant.content).toEqual(
    textMessageParts("asset://image")
  );
});

it("restores archived partial output and receipts, interrupts removed local runs and leaves merged sessions untouched", async () => {
  const owner = repository();
  const { journal, run: initial, command, receipt } = await start(owner);
  const run = await startPart(journal, initial, "archived partial");
  const cursor = (await journal.read(run.id)).cursor;
  const relative = await archive(owner);
  const later = await append(journal, run, " live", 16);
  const extra = await start(owner, "local-only");
  await owner.importRepository({ operationId: "merge", relative, merge: true });
  expect(await journal.get(run.id)).toEqual(later);
  expect((await journal.get(extra.run.id)).status).toBe("running");
  const restore = { operationId: "restore", relative, merge: false };
  await owner.importRepository(restore);
  const restored = await journal.read(run.id, cursor);
  expect(restored).toMatchObject({
    reconcile: true,
    snapshot: { status: "interrupted" },
    projection: [{ parts: textMessageParts("archived partial") }],
  });
  expect((await document(owner)).nodes.assistant).toMatchObject({
    content: textMessageParts("archived partial"),
    status: "error",
  });
  expect((await journal.get(extra.run.id)).status).toBe("interrupted");
  expect(await owner.get("local-only")).toBeNull();
  expect(await journal.accept(command, undefined, journal.ownerId)).toEqual(
    receipt
  );
  const saved = await journal.get(run.id);
  await owner.importRepository(restore);
  expect(await journal.get(run.id)).toEqual(saved);
});

it("backs up schema v1 before upgrading and accepts old archives without generation tables", async () => {
  const owner = repository();
  await owner.save({
    operationId: "original",
    expectedRevision: null,
    session: session(),
  });
  const relative = await archive(owner);
  await owner.close();
  const filename = path.join(root, "llm-chat/session-repository.sqlite");
  // Simulate the previous released schema with real persisted data and receipt.
  for (const target of [filename, path.join(root, relative)]) {
    const db = await openSessionDatabase(target);
    try {
      db.exec(
        "DROP TABLE chat_generations; DROP TABLE chat_generation_streams; DROP TABLE chat_generation_events; PRAGMA user_version=1;"
      );
    } finally {
      db.close();
    }
  }
  const restarted = repository();
  expect((await restarted.get("session"))!.index.name).toBe("Chat");
  const backups = await fs.readdir(path.join(root, "llm-chat/schema-backups"));
  expect(backups).toHaveLength(1);
  const backup = await openSessionDatabase(
    path.join(root, "llm-chat/schema-backups", backups[0])
  );
  try {
    expect(backup.prepare("PRAGMA user_version").get()!.user_version).toBe(1);
    expect(backup.prepare("SELECT id FROM sessions").get()!.id).toBe("session");
  } finally {
    backup.close();
  }
  await restarted.importRepository({
    operationId: "old-archive",
    relative,
    merge: false,
  });
  expect((await restarted.get("session"))!.index.name).toBe("Chat");
});

it("imports new-session generation projections and rolls back a corrupt archive without interrupting live work", async () => {
  const owner = repository();
  const { journal, run: initial, command, receipt } = await start(owner);
  const run = await startPart(journal, initial, "durable archive");
  const relative = await archive(owner);
  const isolated = path.join(root, "import-target");
  await fs.mkdir(path.join(isolated, "llm-chat/session-transfer"), {
    recursive: true,
  });
  await fs.copyFile(path.join(root, relative), path.join(isolated, relative));
  const destination = new SessionRepository(isolated);
  owners.push(destination);
  const mergeRoot = path.join(root, "merge-target");
  await fs.mkdir(path.join(mergeRoot, "llm-chat/session-transfer"), {
    recursive: true,
  });
  await fs.copyFile(path.join(root, relative), path.join(mergeRoot, relative));
  const mergeTarget = new SessionRepository(mergeRoot);
  owners.push(mergeTarget);
  await mergeTarget.save({
    operationId: "existing-local",
    expectedRevision: null,
    session: session(),
  });
  await mergeTarget.importRepository({
    operationId: "keep-local",
    relative,
    merge: true,
  });
  expect(await mergeTarget.generations.list()).toEqual([]);
  await expect(
    mergeTarget.generations.accept(
      command,
      undefined,
      mergeTarget.generations.ownerId
    )
  ).rejects.toMatchObject({ code: "CHAT_GENERATION_NOT_PREPARED" });
  await destination.importRepository({
    operationId: "new-session-import",
    relative,
    merge: true,
  });
  expect((await document(destination)).nodes.assistant).toMatchObject({
    content: textMessageParts("durable archive"),
    status: "error",
  });
  expect(
    await destination.generations.accept(
      command,
      undefined,
      destination.generations.ownerId
    )
  ).toEqual(receipt);
  const archiveDb = await openSessionDatabase(path.join(root, relative));
  try {
    archiveDb
      .prepare("UPDATE chat_generation_streams SET node_id=? WHERE run_id=?")
      .run("unowned-node", run.id);
  } finally {
    archiveDb.close();
  }
  const before = await owner.get("session");
  await expect(
    owner.importRepository({ operationId: "corrupt", relative, merge: false })
  ).rejects.toMatchObject({ code: "INVALID_SESSION_ARCHIVE" });
  expect(await owner.get("session")).toEqual(before);
  expect(await journal.get(run.id)).toEqual(run);
  expect((await journal.read(run.id)).projection![0].parts).toEqual(
    textMessageParts("durable archive")
  );
});
it.each(["cancelled", "interrupted"] as const)(
  "settles accepted Knowledge tool audits on %s without a live executor",
  async (status) => {
    const owner = repository();
    const { command, seed } = await prepare(owner);
    seed.session.nodes.user.childrenIds = ["knowledge"];
    seed.session.nodes.assistant.parentId = "knowledge";
    seed.session.nodes.knowledge = {
      id: "knowledge",
      parentId: "user",
      childrenIds: ["assistant"],
      role: "tool",
      content: [],
      status: "queued",
      metadata: {
        knowledgeReferenceUserMessageId: "user",
        toolCalls: [
          {
            requestId: "lookup",
            toolName: "knowledge.search",
            status: "pending",
          },
        ],
      },
    };
    const receipt = await owner.generations.accept(
      command,
      { ...seed, preparationNodeIds: ["knowledge"] },
      owner.generations.ownerId
    );
    let current = owner;
    if (status === "cancelled") await owner.generations.cancel(receipt.id);
    else {
      await owner.close();
      current = repository();
      expect(await current.generations.recover()).toBe(1);
    }
    expect((await current.generations.get(receipt.id)).status).toBe(status);
    expect((await document(current)).nodes.knowledge).toMatchObject({
      status: "error",
      metadata: {
        toolCalls: [
          {
            status: status === "cancelled" ? "cancelled" : "error",
            resultMetadata: { failureType: status.toUpperCase() },
          },
        ],
      },
    });
    expect(
      await current.generations.accept(
        command,
        undefined,
        current.generations.ownerId
      )
    ).toEqual(receipt);
  }
);
it("keeps token enrichment outside active generation ownership and commits only its exact saved revision", async () => {
  const owner = repository();
  const { journal, run } = await start(owner);
  const before = (await owner.get("session"))!;
  const command = {
    operationId: crypto.randomUUID(),
    id: "session",
    expectedRevision: before.index.repositoryRevision!,
    counts: { user: 7 },
  };
  await expect(
    owner.applyTokenMetadata(command, new AbortController().signal)
  ).rejects.toMatchObject({ code: "SESSION_GENERATING" });
  expect(await owner.get("session")).toEqual(before);
  await journal.cancel(run.id);
  const latest = (await owner.get("session"))!;
  const stopped = new AbortController();
  stopped.abort();
  await expect(
    owner.applyTokenMetadata(
      { ...command, expectedRevision: latest.index.repositoryRevision! },
      stopped.signal
    )
  ).rejects.toMatchObject({ name: "AbortError" });
  const applied = await owner.applyTokenMetadata(
    { ...command, expectedRevision: latest.index.repositoryRevision! },
    new AbortController().signal
  );
  expect(applied!.detail.nodes.user.metadata?.contentTokens).toBe(7);
  expect(applied!.detail.nodes.user.content).toEqual(textMessageParts("Hello"));
});

it.each(["self", "k7m3x9pa"])(
  "binds streamed %s references at completion and preserves identity across edits, branches and undo",
  async (namespace) => {
    const ref = `agent-asset://${namespace}/setting/雨夜.v2`;
    const original = {
      id: "雨夜.v2",
      entryId: "original",
      group: "setting",
      filename: "night.png",
      path: "assets/night.png",
      type: "image" as const,
    };
    const author = {
      id: "agent",
      assetGroups: [{ id: "setting" }],
      assets: [original],
    } as import("../../shared/agents/types").ChatAgent;
    const library =
      namespace === "self"
        ? author
        : {
            ...author,
            id: "library",
            shortId: namespace,
            assets: [original],
          };
    if (library !== author) {
      author.assets = [{ ...original, entryId: "other" }];
      author.assetLibraries = [{ agentId: library.id, groupIds: ["setting"] }];
    }
    const owner = repository(async (id) =>
      id === author.id ? author : library
    );
    const { journal, run } = await start(owner);
    const draft = await document(owner);
    const streamed = await startPart(
      journal,
      run,
      `![夜](${ref})<img src="${ref}">`
    );
    draft.nodes.assistant.status = "complete";
    draft.nodes.assistant.metadata = { agentId: author.id };
    await journal.checkpoint({
      ...checkpoint(streamed),
      status: "completed",
      session: draft,
    });
    const bindings = { [ref]: { agentId: library.id, entryId: "original" } };
    const read = async (id = "assistant") =>
      (await document(owner)).nodes[id].metadata?.assetBindings;
    expect(await read()).toEqual(bindings);
    library.assets = [
      { ...original, id: "旧名" },
      { ...original, entryId: "new" },
    ];
    const mutate = async (
      mutation: import("../../shared/chat/tree").SessionTreeMutation
    ) =>
      owner.mutateTree({
        id: "session",
        operationId: crypto.randomUUID(),
        expectedRevision: (await owner.get("session"))!.index
          .repositoryRevision!,
        mutation,
      });
    const copy = await mutate({
      kind: "branchFromEdit",
      nodeId: "assistant",
      content: `修改 ![夜](${ref})`,
    });
    const nodeId = copy.receipt.targetNodeId!;
    expect(await read(nodeId)).toEqual(bindings);
    await mutate({ kind: "edit", nodeId, content: "清空引用" });
    expect(await read(nodeId)).toBeUndefined();
    await mutate({ kind: "undo" });
    expect(await read(nodeId)).toEqual(bindings);
    await mutate({ kind: "redo" });
    await mutate({ kind: "edit", nodeId, content: `![新版](${ref})` });
    expect((await read(nodeId))?.[ref].entryId).toBe("new");
    expect(await read()).toEqual(bindings);
  }
);
