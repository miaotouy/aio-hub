// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "./repository";
import { openSessionDatabase } from "./database";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  ChatGenerationCommand,
  ChatGenerationSnapshot,
} from "../../shared/runtime/chat-generation";

let root: string;
const owners: SessionRepository[] = [];
const repository = () => {
  const owner = new SessionRepository(root);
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
      content: "",
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      role: "user",
      content: "Hello",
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
    content: "",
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
const delta = (
  run: ChatGenerationSnapshot,
  text: string,
  offset = 0,
  isReasoning = false
) => ({
  id: run.id,
  expectedRevision: run.revision,
  ownerId: run.ownerId,
  nodeId: "assistant",
  delta: text,
  offset,
  isReasoning,
});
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
  for (const owner of owners.splice(0)) await owner.close();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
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
  run = await journal.append(delta(run, "你😀"));
  await expect(journal.append(delta(run, "bad", 2))).rejects.toMatchObject({
    code: "CHAT_GENERATION_OFFSET_CONFLICT",
  });
  run = await journal.append(delta(run, "好", 3));
  run = await journal.append(delta(run, "思考😀", 0, true));
  const streamed = await journal.read(run.id, initialCursor);
  expect(
    streamed.events.map((e) => [e.delta, e.offset, e.isReasoning])
  ).toEqual([
    ["你😀", 0, false],
    ["好", 3, false],
    ["思考😀", 0, true],
  ]);
  run = await journal.checkpoint({ ...checkpoint(run), session: lagging });
  expect((await document(owner)).nodes.assistant).toMatchObject({
    content: "你😀好",
    metadata: { reasoningContent: "思考😀" },
  });
  const beforeFinal = await document(owner);
  run = await journal.append(delta(run, "！", 4));
  beforeFinal.nodes.assistant.status = "complete";
  run = await journal.checkpoint({
    ...checkpoint(run),
    status: "completed",
    session: beforeFinal,
  });
  expect(run.status).toBe("completed");
  expect((await document(owner)).nodes.assistant.content).toBe("你😀好！");
  expect((await document(owner)).history).toHaveLength(1);
  await expect(journal.append(delta(run, "late", 5))).rejects.toMatchObject({
    code: "CHAT_GENERATION_TERMINAL",
  });
});

it("reconciles retained-event gaps from a full durable projection and pages current cursors without duplicates", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  let run = initial;
  const cursor = (await journal.read(run.id)).cursor;
  for (let i = 0; i < 270; i++) run = await journal.append(delta(run, "x", i));
  const result = await journal.read(run.id, cursor);
  expect(result).toMatchObject({
    reconcile: true,
    hasMore: false,
    projection: [
      { nodeId: "assistant", content: "x".repeat(270), reasoningContent: "" },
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
    let run = await journal.append(delta(initial, "正文😀".repeat(1024)));
    run = await journal.append(delta(run, "思考😀", 0, true));
    const beforeTerminal = (await journal.read(run.id)).cursor;
    let content = "正文😀".repeat(1024);
    if (status === "completed") {
      const final = await document(owner);
      content = final.nodes.assistant.content = "asset://final-output";
      final.nodes.assistant.metadata = { reasoningContent: "思考😀" };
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
        projection: [
          { nodeId: "assistant", content, reasoningContent: "思考😀" },
        ],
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
  const run = await journal.append(delta(initial, "历史正文😀".repeat(1024)));
  const legacy = (await journal.read(run.id, cursor)).events;
  await journal.cancel(run.id);
  const active = await start(owner, "active-session");
  const activeCursor = (await journal.read(active.run.id)).cursor;
  await journal.append(delta(active.run, "仍在生成😀"));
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
    projection: [{ content: "历史正文😀".repeat(1024) }],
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
  const run = await journal.append(delta(initial, "partial"));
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
  expect((await journal.read(run.id)).projection![0].content).toBe("partial");
  await expect(journal.append(delta(run, "late", 7))).rejects.toMatchObject({
    code: "CHAT_GENERATION_TERMINAL",
  });
});

it("preserves partial output on cancellation and restart while invalidating the old owner's cursor and writer", async () => {
  const owner = repository();
  const { journal, run: initial, command, receipt } = await start(owner);
  let run = await journal.append(delta(initial, "unfinished"));
  run = await journal.append(delta(run, "reason", 0, true));
  const cursor = (await journal.read(run.id)).cursor;
  await owner.close();
  const restarted = repository(),
    next = restarted.generations;
  expect(await next.recover()).toBe(1);
  expect(await next.recover()).toBe(0);
  expect((await next.read(run.id, cursor)).reconcile).toBe(true);
  expect((await document(restarted)).nodes.assistant).toMatchObject({
    content: "unfinished",
    status: "error",
    metadata: { reasoningContent: "reason" },
  });
  await expect(
    next.checkpoint({ ...checkpoint(run), status: "running" })
  ).rejects.toMatchObject({ code: "CHAT_GENERATION_TERMINAL" });
  expect(await next.accept(command, undefined, next.ownerId)).toEqual(receipt);
  const another = await start(restarted, "cancel-session");
  const partial = await another.journal.append(
    delta(another.run, "cancelled content")
  );
  await another.journal.cancel(partial.id);
  expect(
    (await document(restarted, "cancel-session")).nodes.assistant
  ).toMatchObject({ content: "cancelled content", status: "error" });
});

it("requires an explicit terminal replacement for final asset transforms and rolls back conflicting output", async () => {
  const owner = repository();
  const { journal, run: initial } = await start(owner);
  const run = await journal.append(
    delta(initial, "data:image/png;base64,fixture")
  );
  const final = await document(owner);
  final.nodes.assistant.content = "asset://image";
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
  expect((await journal.read(run.id)).projection![0].content).toBe(
    "asset://image"
  );
  expect((await document(owner)).nodes.assistant.content).toBe("asset://image");
});

it("restores archived partial output and receipts, interrupts removed local runs and leaves merged sessions untouched", async () => {
  const owner = repository();
  const { journal, run: initial, command, receipt } = await start(owner);
  const run = await journal.append(delta(initial, "archived partial"));
  const cursor = (await journal.read(run.id)).cursor;
  const relative = await archive(owner);
  const later = await journal.append(delta(run, " live", 16));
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
    projection: [{ content: "archived partial" }],
  });
  expect((await document(owner)).nodes.assistant).toMatchObject({
    content: "archived partial",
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
  const run = await journal.append(delta(initial, "durable archive"));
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
    content: "durable archive",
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
  expect((await journal.read(run.id)).projection![0].content).toBe(
    "durable archive"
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
      content: "",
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
  expect(applied!.detail.nodes.user.content).toBe("Hello");
});
