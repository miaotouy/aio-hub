// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { MessagePart } from "@aiohub/llm-core";
import type { ChatGenerationPartUpdate } from "../../shared/runtime/chat-generation";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { textMessageParts } from "../../shared/chat/content";
import { openSessionDatabase } from "./database";
import { fingerprint } from "./document";
import { SessionRepository } from "./repository";

const fixture = (): SessionDocument => ({
  id: "session",
  name: "Conversation",
  createdAt: "2026-11-18",
  updatedAt: "2026-11-18",
  messageCount: 1,
  rootNodeId: "root",
  activeLeafId: "user",
  historyIndex: -1,
  history: [],
  nodes: {
    root: {
      id: "root",
      role: "system",
      parentId: null,
      childrenIds: ["user"],
      content: [],
      status: "complete",
    },
    user: {
      id: "user",
      role: "user",
      parentId: "root",
      childrenIds: [],
      content: textMessageParts("Question"),
      status: "complete",
    },
  },
});
async function withRepository(
  test: (open: () => SessionRepository, root: string) => Promise<void>
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-ordered-chat-"));
  const owners: SessionRepository[] = [];
  try {
    await test(() => {
      const owner = new SessionRepository(root);
      owners.push(owner);
      return owner;
    }, root);
  } finally {
    for (const owner of owners) await owner.close();
    const relative = path.relative(os.tmpdir(), root);
    if (
      relative.startsWith("aio-ordered-chat-") &&
      !path.isAbsolute(relative)
    ) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
}

it("journals interleaved content by block offsets and preserves it after restart", async () => {
  await withRepository(async (open) => {
    const repo = open();
    const base = fixture();
    const initial = await repo.save({
      operationId: "save",
      expectedRevision: null,
      session: base,
    });
    const journal = repo.generations;
    const seed = structuredClone(base);
    seed.nodes.user.childrenIds = ["answer"];
    seed.nodes.answer = {
      id: "answer",
      parentId: "user",
      role: "assistant",
      childrenIds: [],
      content: [],
      status: "waiting",
    };
    const receipt = await journal.accept(
      {
        operationId: "reply",
        sessionId: base.id,
        expectedSessionRevision: initial.revision,
        targetNodeId: "user",
        mode: "reply",
        agent: { id: "agent", expectedRevision: 1 },
      },
      {
        session: seed,
        assistantNodeId: "answer",
        binding: {
          agentId: "agent",
          agentRevision: 1,
          profileId: "test",
          modelId: "test",
        },
      },
      journal.ownerId
    );
    let run = await journal.checkpoint({
      id: receipt.id,
      expectedRevision: 1,
      ownerId: journal.ownerId,
      expectedSessionRevision: receipt.acceptedSessionRevision,
      status: "running",
    });
    const before = (await journal.read(run.id)).cursor;
    const append = async (update: ChatGenerationPartUpdate) => {
      run = await journal.append({
        id: run.id,
        ownerId: run.ownerId,
        expectedRevision: run.revision,
        nodeId: "answer",
        update,
      });
    };
    const expected: MessagePart[] = [
      { id: "body-a", type: "text", text: "A😀!" },
      { id: "thought", type: "reasoning", text: "B" },
      { id: "body-c", type: "text", text: "C" },
    ];
    for (const [index, part] of expected.entries()) {
      await append({ type: "part-start", index, part: { ...part, text: "" } });
      if (index === 0) {
        await append({
          type: "part-delta",
          partId: part.id,
          offset: 0,
          delta: "A😀",
        });
        await expect(
          append({ type: "part-delta", partId: part.id, offset: 2, delta: "!" })
        ).rejects.toMatchObject({ code: "CHAT_GENERATION_OFFSET_CONFLICT" });
        await append({
          type: "part-delta",
          partId: part.id,
          offset: 3,
          delta: "!",
        });
      } else
        await append({
          type: "part-delta",
          partId: part.id,
          offset: 0,
          delta: part.text,
        });
      await append({ type: "part-end", partId: part.id });
    }
    const live = await journal.read(run.id, before);
    expect(
      live.events
        .filter(({ type }) => type === "part-start")
        .map(({ part }) => part?.id)
    ).toEqual(expected.map(({ id }) => id));
    expect((await journal.read(run.id)).projection).toEqual([
      { nodeId: "answer", activePartIds: [], parts: expected },
    ]);
    const saved = (await repo.get(base.id))!;
    saved.detail.nodes.answer.status = "complete";
    await journal.checkpoint({
      id: run.id,
      expectedRevision: run.revision,
      ownerId: run.ownerId,
      expectedSessionRevision: run.sessionRevision,
      session: { ...saved.index, ...saved.detail },
      status: "completed",
    });
    await repo.close();
    const reopened = open();
    expect((await reopened.get(base.id))!.detail.nodes.answer.content).toEqual(
      expected
    );
  });
});

it("migrates schema v2 message copies and generation streams without changing the session revision", async () => {
  await withRepository(async (open, root) => {
    const repo = open();
    await repo.save({
      operationId: "save",
      expectedRevision: null,
      session: fixture(),
    });
    await repo.close();
    const db = await openSessionDatabase(
      path.join(root, "llm-chat/session-repository.sqlite")
    );
    const original = JSON.parse(
      String(
        db
          .prepare("SELECT document_json FROM sessions WHERE id='session'")
          .get()!.document_json
      )
    );
    original.nodes.root.content = "";
    original.nodes.user.content = "old answer";
    original.nodes.user.metadata = { reasoningContent: "old thought" };
    original.history = [
      {
        isSnapshot: true,
        actionTag: "NODE_EDIT",
        timestamp: 1,
        snapshot: structuredClone(original.nodes),
      },
    ];
    original.historyIndex = 0;
    db.prepare(
      "UPDATE sessions SET document_json=?,content_hash=? WHERE id='session'"
    ).run(JSON.stringify(original), fingerprint(original));
    db.exec(`DROP TABLE chat_generation_streams;
      CREATE TABLE chat_generation_streams(run_id TEXT NOT NULL,node_id TEXT NOT NULL,content TEXT NOT NULL,reasoning TEXT NOT NULL,content_offset INTEGER NOT NULL,reasoning_offset INTEGER NOT NULL,bytes INTEGER NOT NULL,PRIMARY KEY(run_id,node_id));
      PRAGMA user_version=2;`);
    db.prepare("INSERT INTO chat_generation_streams VALUES(?,?,?,?,?,?,?)").run(
      "run",
      "user",
      "old answer",
      "old thought",
      10,
      11,
      21
    );
    db.prepare("INSERT INTO chat_generations VALUES(?,?,?,?)").run(
      "run",
      "session",
      "completed",
      JSON.stringify({
        id: "run",
        sessionId: "session",
        nodeIds: ["user"],
        status: "completed",
        revision: 4,
        sequence: 13,
        ownerId: "old-epoch",
        streamBytes: 21,
        checkpointOutputHashes: {
          user: {
            contentHash: fingerprint("old answer"),
            reasoningHash: fingerprint("old thought"),
          },
        },
      })
    );
    db.close();
    const migrated = open();
    const saved = (await migrated.get("session"))!;
    const expected = [
      { id: "legacy-reasoning", type: "reasoning", text: "old thought" },
      { id: "legacy-text", type: "text", text: "old answer" },
    ];
    expect(saved.index.repositoryRevision).toBe(1);
    expect(saved.detail.nodes.user.content).toEqual(expected);
    expect(saved.detail.history[0]).toMatchObject({
      snapshot: { user: { content: expected } },
    });
    expect(saved.detail.nodes.user.metadata).not.toHaveProperty(
      "reasoningContent"
    );
    const stream = await migrated.generations.read("run", {
      ownerId: "old-epoch",
      sequence: 13,
    });
    expect(stream.reconcile).toBe(true);
    expect(stream.projection).toEqual([
      { nodeId: "user", activePartIds: [], parts: expected },
    ]);
    expect(stream.snapshot.checkpointOutputHashes?.user.contentHash).toBe(
      fingerprint(expected)
    );
    expect(
      await fs.readdir(path.join(root, "llm-chat/schema-backups"))
    ).toEqual([expect.stringMatching(/^v2-.*\.sqlite$/)]);
  });
});
