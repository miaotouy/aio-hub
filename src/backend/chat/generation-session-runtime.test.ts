// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "./repository";
import type { ChatStreamDelta } from "./execution/response-handler";
import {
  ChatGenerationSessionRuntime,
  type ChatGenerationSessionScope,
} from "./generation-session-runtime";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatGenerationCommand } from "../../shared/runtime/chat-generation";
import { insertCompressionCheckpoint } from "./execution/compression-checkpoint";
let root: string,
  repository: SessionRepository,
  runtime: ChatGenerationSessionRuntime;
const fixture = (): SessionDocument => ({
  id: "session",
  name: "Chat",
  createdAt: "2026-11-08",
  updatedAt: "2026-11-08",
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
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-generation-owner-"));
  repository = new SessionRepository(root);
  runtime = new ChatGenerationSessionRuntime(repository);
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: fixture(),
  });
});
afterEach(async () => {
  await runtime.shutdown();
  await repository.close();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});
const saved = async () => {
  const value = (await repository.get("session"))!;
  return { ...value.index, ...value.detail };
};
async function accept(id: string) {
  const session = await saved();
  const command: ChatGenerationCommand = {
    operationId: crypto.randomUUID(),
    sessionId: "session",
    expectedSessionRevision: session.repositoryRevision!,
    targetNodeId: "user",
    mode: "reply",
    agent: { id: "agent", expectedRevision: 2 },
  };
  const prepare = vi.fn(async (draft: SessionDocument) => {
    draft.nodes.user.childrenIds.push(id);
    draft.nodes[id] = {
      id,
      parentId: "user",
      childrenIds: [],
      role: "assistant",
      content: [],
      status: "waiting",
    };
    return {
      session: draft,
      assistantNodeId: id,
      binding: {
        agentId: "agent",
        agentRevision: 2,
        profileId: "profile",
        modelId: "model",
      },
    };
  });
  const receipt = await runtime.accept(command, prepare);
  return { command, prepare, receipt, scope: runtime.getScope(receipt.id)! };
}
it("projects preparation without changing stored conversation and clears it when the run ends", async () => {
  const { scope, receipt } = await accept("answer");
  await scope.start();
  const revision = (await saved()).repositoryRevision;
  scope.reportPreparation("正在召回 VCP 记忆…");
  expect((await runtime.read(receipt.id)).preparation).toBe(
    "正在召回 VCP 记忆…"
  );
  expect((await saved()).repositoryRevision).toBe(revision);
  scope.reportPreparation();
  expect((await runtime.read(receipt.id)).preparation).toBeUndefined();
  scope.reportPreparation("正在准备上下文…");
  await scope.cancel();
  expect((await runtime.read(receipt.id)).preparation).toBeUndefined();
});

it("keeps previews readable after assistant finalization until the tool checkpoint is published", async () => {
  const { scope, receipt } = await accept("answer");
  await scope.start();
  const read = () => runtime.read(receipt.id);
  const preview = { nodeId: "answer", calls: [{ index: 3, name: "read", text: "{}", length: 2 }] };
  scope.reportNativeToolPreview(preview);
  const answer = scope.session.nodes.answer;
  answer.status = "complete";
  await scope.persistSession(scope.session);
  const before = await read();
  expect(before.nativeToolPreview).toEqual(preview);

  const request = { requestId: "call", toolName: "read", args: {}, status: "pending" as const };
  answer.metadata = { toolCallsRequested: [{ ...request, previewIndex: 3 }] };
  answer.childrenIds.push("tool");
  scope.session.nodes.tool = {
    id: "tool", parentId: answer.id, childrenIds: [], role: "tool", content: [], status: "generating",
    metadata: { toolCalls: [request] },
  };
  expect((await runtime.read(receipt.id, before.cursor)).nativeToolPreview).toEqual(preview);
  await scope.persistSession(scope.session);
  const after = await runtime.read(receipt.id, before.cursor);
  expect(after.nativeToolPreview).toBeUndefined();
  const detail = await saved();
  expect(detail.nodes.tool.parentId).toBe(preview.nodeId);
  expect(detail.nodes.answer.metadata?.toolCallsRequested?.[0]).toMatchObject({
    previewIndex: 3, requestId: "call",
  });
});

it("keeps concurrently admitted children under a new checkpoint and accepts the continuing reply", async () => {
  const { scope } = await accept("answer");
  await scope.start();
  scope.session.nodes.answer.status = "complete";
  await scope.persistSession(scope.session);
  const concurrent = await saved();
  concurrent.nodes.answer.childrenIds.push("queued-user");
  concurrent.nodes["queued-user"] = {
    id: "queued-user",
    parentId: "answer",
    childrenIds: [],
    role: "user",
    content: textMessageParts("Latest correction"),
    status: "complete",
  };
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: concurrent.repositoryRevision!,
    session: concurrent,
  });
  const draft = scope.session;
  insertCompressionCheckpoint(draft, {
    id: "checkpoint",
    parentId: "answer",
    childrenIds: [],
    role: "system",
    content: textMessageParts("Handoff"),
    status: "complete",
    metadata: {
      isCompressionNode: true,
      compressedNodeIds: ["user", "answer"],
    },
  });
  await scope.persistSession(draft);
  const checkpointed = await saved();
  expect(checkpointed.nodes["queued-user"].parentId).toBe("checkpoint");
  expect(checkpointed.nodes.checkpoint.childrenIds).toContain("queued-user");
  await scope.refreshSession();
  scope.session.nodes.checkpoint.childrenIds.push("continued");
  scope.session.nodes.continued = {
    id: "continued",
    parentId: "checkpoint",
    childrenIds: [],
    role: "assistant",
    content: textMessageParts("Continued"),
    status: "complete",
  };
  await scope.persistSession(scope.session);
  expect((await saved()).nodes.continued.parentId).toBe("checkpoint");
});

it("reparents only the generation successor when a sibling is admitted after the summary snapshot", async () => {
  const a = await accept("a");
  await a.scope.start();
  const b = await accept("b");
  const draft = structuredClone(a.scope.session);
  insertCompressionCheckpoint(draft, {
    id: "summary",
    parentId: "user",
    childrenIds: [],
    role: "system",
    content: textMessageParts("User task summarized"),
    status: "complete",
    metadata: {
      isCompressionNode: true,
      compressedNodeIds: ["user"],
      compressionBranch: { successorId: "a" },
    },
  });
  await a.scope.persistSession(draft);
  const result = await saved();
  expect(result.nodes.a.parentId).toBe("summary");
  expect(result.nodes.b.parentId).toBe("user");
  expect(result.nodes.summary.childrenIds).toEqual(["a"]);
  expect(result.nodes.user.childrenIds).toEqual(
    expect.arrayContaining(["summary", "b"])
  );
  await b.scope.cancel();
});

it("skips a summary over edited source history while keeping its generation usable", async () => {
  const { scope } = await accept("answer");
  await scope.start();
  const draft = structuredClone(scope.session);
  insertCompressionCheckpoint(draft, {
    id: "summary",
    parentId: "user",
    childrenIds: [],
    role: "system",
    content: textMessageParts("Old task"),
    status: "complete",
    metadata: {
      isCompressionNode: true,
      compressedNodeIds: ["user"],
      compressionBranch: { successorId: "answer" },
    },
  });
  const current = await saved();
  current.nodes.user.content = textMessageParts("Corrected task");
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: current.repositoryRevision!,
    session: current,
  });
  await expect(scope.persistSession(draft)).rejects.toMatchObject({
    code: "COMPRESSION_SOURCE_CHANGED",
  });
  expect(scope.snapshot.status).toBe("running");
  await scope.refreshSession();
  await scope.finish("completed");
  const result = await saved();
  expect(result.nodes.summary).toBeUndefined();
  expect(result.nodes.user.content).toEqual(textMessageParts("Corrected task"));
  expect(result.nodes.answer.parentId).toBe("user");
});

const partStart = (
  nodeId: string,
  index = 0,
  type: "text" | "reasoning" = "text"
): ChatStreamDelta => ({
  sessionId: "session",
  nodeId,
  update: { type: "part-start", index, part: { id: type, type, text: "" } },
});
const delta = (
  nodeId: string,
  text: string,
  offset = 0,
  partId = "text"
): ChatStreamDelta => ({
  sessionId: "session",
  nodeId,
  update: { type: "part-delta", partId, delta: text, offset },
});
async function streamPart(
  scope: ChatGenerationSessionScope,
  nodeId: string,
  text: string
) {
  await scope.append(partStart(nodeId));
  await scope.append(delta(nodeId, text));
}

it("commits parallel sibling lanes and unrelated user edits without replacing live node identities", async () => {
  const a = await accept("a"),
    b = await accept("b");
  const node = a.scope.session.nodes.a;
  await Promise.all([a.scope.start(), b.scope.start()]);
  await Promise.all([
    streamPart(a.scope, "a", "First"),
    streamPart(b.scope, "b", "Second"),
  ]);
  a.scope.session.nodes.a.content = textMessageParts("First");
  const second = [
    ...textMessageParts("Second"),
    { id: "reasoning" as const, type: "reasoning" as const, text: "thinking" },
  ];
  await b.scope.append(partStart("b", 1, "reasoning"));
  await b.scope.append(delta("b", "thinking", 0, "reasoning"));
  b.scope.session.nodes.b.content = second;
  a.scope.session.nodes.a.metadata = { agentId: "agent" };
  await Promise.all([
    a.scope.persistSession(a.scope.session),
    b.scope.persistSession(b.scope.session),
  ]);
  const current = await saved();
  current.name = "User title";
  current.isFavorite = true;
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: current.repositoryRevision!,
    session: current,
  });
  await Promise.all([a.scope.finish("completed"), b.scope.finish("completed")]);
  const result = await saved();
  expect(result).toMatchObject({
    name: "User title",
    isFavorite: true,
    nodes: {
      a: { content: textMessageParts("First"), status: "complete" },
      b: { content: second, status: "complete" },
    },
  });
  expect(result.nodes.user.childrenIds).toEqual(["a", "b"]);
  expect(a.scope.session.nodes.a).toBe(node);
  expect(runtime.getScope(a.receipt.id)).toBeUndefined();
  expect(
    (await repository.generations.list()).map((run) => run.status)
  ).toEqual(["completed", "completed"]);
});

it("serializes Unicode deltas and lagging checkpoints, retaining durable tails at completion", async () => {
  const { scope, receipt } = await accept("a");
  await scope.start();
  const text = "x".repeat(8191) + "😀" + "字".repeat(10000);
  await scope.append(partStart("a"));
  const appending = scope.append(delta("a", text));
  scope.session.nodes.a.content = textMessageParts("x");
  const saving = scope.persistSession(scope.session);
  await Promise.all([appending, saving]);
  await scope.persistSession(scope.session);
  await scope.finish("completed");
  expect((await saved()).nodes.a.content).toEqual(textMessageParts(text));
  const read = await repository.generations.read(receipt.id);
  expect(read.projection![0].parts).toEqual(textMessageParts(text));
  expect(read.snapshot.streamBytes).toBe(
    new TextEncoder().encode(text).byteLength
  );
});

it("registers new tool-cycle nodes and authorizes intermediate output transforms per node", async () => {
  const { scope, receipt } = await accept("a");
  await scope.start();
  await streamPart(scope, "a", "data:image/png;base64,fixture");
  scope.session.nodes.a.content = textMessageParts("asset://saved-image");
  await scope.replaceOutput(scope.session, ["a"]);
  scope.session.nodes.a.childrenIds.push("tool");
  scope.session.nodes.tool = {
    id: "tool",
    parentId: "a",
    childrenIds: ["next"],
    role: "tool",
    content: textMessageParts("tool result"),
    status: "complete",
  };
  scope.session.nodes.next = {
    id: "next",
    parentId: "tool",
    childrenIds: [],
    role: "assistant",
    content: [],
    status: "generating",
  };
  await scope.persistSession(scope.session);
  await streamPart(scope, "next", "Answer");
  await scope.finish("completed");
  expect((await saved()).nodes).toMatchObject({
    a: { content: textMessageParts("asset://saved-image") },
    next: { content: textMessageParts("Answer") },
    tool: { content: textMessageParts("tool result") },
  });
  expect((await repository.generations.get(receipt.id)).nodeIds).toEqual([
    "a",
    "tool",
    "next",
  ]);
});

it("preserves explicit edits to an owned stream prefix, seals the output and replays acceptance before preparing mutable data", async () => {
  const { scope, command, receipt, prepare } = await accept("a");
  await scope.start();
  await streamPart(scope, "a", "abcdef");
  scope.session.nodes.a.content = textMessageParts("abcdef");
  await scope.persistSession(scope.session);
  const edit = await saved();
  edit.nodes.a.content = textMessageParts("abc");
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: edit.repositoryRevision!,
    session: edit,
  });
  await expect(scope.persistSession(scope.session)).rejects.toMatchObject({
    code: "CHAT_GENERATION_EDIT_CONFLICT",
  });
  expect(scope.signal.aborted).toBe(true);
  expect((await saved()).nodes.a.content).toEqual(textMessageParts("abc"));
  expect(
    (await repository.generations.read(receipt.id)).projection![0].parts
  ).toEqual(textMessageParts("abcdef"));
  expect((await repository.generations.get(receipt.id)).status).toBe("error");
  expect(await runtime.accept(command, prepare)).toEqual(receipt);
  expect(prepare).toHaveBeenCalledTimes(1);
  await expect(async () =>
    scope.append(delta("a", "late", 6))
  ).rejects.toMatchObject({ code: "CHAT_GENERATION_TERMINAL" });
});

it("cancels after admitted deltas drain and disposes resources outside the session commit queue", async () => {
  const a = await accept("a"),
    b = await accept("b");
  await Promise.all([a.scope.start(), b.scope.start()]);
  let disposed = false;
  expect(runtime.usesToolResults(a.receipt.id)).toBe(true);
  a.scope.defer(async () => {
    expect(runtime.usesToolResults(a.receipt.id)).toBe(true);
    await a.scope.flush();
    disposed = true;
  });
  a.scope.publishDelta(partStart("a"));
  a.scope.publishDelta(delta("a", "partial"));
  await a.scope.cancel();
  expect(disposed).toBe(true);
  expect(runtime.usesToolResults(a.receipt.id)).toBe(false);
  expect(a.scope.signal.aborted).toBe(true);
  b.scope.publishDelta(partStart("b"));
  b.scope.publishDelta(delta("b", "survived"));
  await b.scope.flush();
  await runtime.shutdown("restart");
  const result = await saved();
  expect(result.nodes.a).toMatchObject({
    content: textMessageParts("partial"),
    status: "error",
  });
  expect(result.nodes.b).toMatchObject({
    metadata: { error: "后台已重启，本次生成已中断" },
    content: textMessageParts("survived"),
    status: "error",
  });
  expect(
    (await repository.generations.list()).map((run) => run.status)
  ).toEqual(["cancelled", "interrupted"]);
});

it("reconciles deleted or edited sessions and aborts only their affected generation scopes", async () => {
  const a = await accept("a"),
    b = await accept("b");
  await Promise.all([a.scope.start(), b.scope.start()]);
  const edit = await saved();
  edit.nodes.a.content = textMessageParts("manually changed");
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: edit.repositoryRevision!,
    session: edit,
  });
  await runtime.reconcile("session");
  expect(a.scope.signal.aborted).toBe(true);
  expect(b.scope.signal.aborted).toBe(false);
  expect((await saved()).nodes.a.content).toEqual(
    textMessageParts("manually changed")
  );
  const current = await saved();
  await repository.delete({
    operationId: crypto.randomUUID(),
    id: "session",
    expectedRevision: current.repositoryRevision!,
  });
  await runtime.reconcile("session");
  expect(b.scope.signal.aborted).toBe(true);
  expect(await repository.get("session")).toBeNull();
  expect((await repository.generations.get(b.receipt.id)).status).toBe(
    "interrupted"
  );
});

it("ends blocked preparation on shutdown, releases its resources and never accepts late seeds", async () => {
  const current = await saved();
  let entered!: () => void, unblock!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let disposed = false;
  const accepting = runtime.accept(
    {
      operationId: crypto.randomUUID(),
      sessionId: "session",
      expectedSessionRevision: current.repositoryRevision!,
      targetNodeId: "user",
      mode: "reply",
      agent: { id: "agent" },
    },
    async (session, context) => {
      context.defer(() => {
        disposed = true;
      });
      entered();
      await blocked;
      session.nodes.user.childrenIds.push("late");
      session.nodes.late = {
        id: "late",
        parentId: "user",
        childrenIds: [],
        role: "assistant",
        content: [],
        status: "waiting",
      };
      return {
        session,
        assistantNodeId: "late",
        binding: {
          agentId: "agent",
          agentRevision: 1,
          profileId: "profile",
          modelId: "model",
        },
      };
    }
  );
  const rejected = expect(accepting).rejects.toMatchObject({
    name: "AbortError",
  });
  await started;
  await runtime.shutdown();
  await rejected;
  unblock();
  await Promise.resolve();
  expect(disposed).toBe(true);
  expect(await repository.generations.list()).toEqual([]);
  expect((await saved()).nodes.late).toBeUndefined();
});

it("recovers every unedited lane after a crash and archive restore while preserving a user's edited output", async () => {
  const a = await accept("a"),
    b = await accept("b"),
    c = await accept("c");
  await Promise.all([a.scope.start(), b.scope.start(), c.scope.start()]);
  await Promise.all([
    streamPart(a.scope, "a", "partial A"),
    streamPart(b.scope, "b", "partial B"),
    streamPart(c.scope, "c", "partial C"),
  ]);
  const before = a.scope.snapshot;
  await a.scope.compactStreams();
  const compacted = await repository.generations.read(a.receipt.id);
  expect(compacted.snapshot.sessionRevision).toBe(before.sessionRevision);
  expect(compacted.projection?.[0]).toMatchObject({
    parts: textMessageParts("partial A"),
    activePartIds: ["text"],
  });
  const edited = await saved();
  edited.name = "User title";
  edited.nodes.c.content = textMessageParts("User edited C");
  edited.nodes.c.status = "complete";
  await repository.save({
    operationId: crypto.randomUUID(),
    expectedRevision: edited.repositoryRevision!,
    session: edited,
  });
  const archive = await repository.exportRepository();
  // Closing the DB without the scope owner's shutdown models process loss.
  await repository.close();
  repository = new SessionRepository(root);
  runtime = new ChatGenerationSessionRuntime(repository);
  expect(await repository.generations.recover()).toBe(3);
  const check = async () => {
    const value = await saved();
    expect(value).toMatchObject({
      name: "User title",
      nodes: {
        a: { content: textMessageParts("partial A"), status: "error" },
        b: { content: textMessageParts("partial B"), status: "error" },
        c: { content: textMessageParts("User edited C"), status: "complete" },
      },
    });
    expect(
      (await repository.generations.list()).map((run) => run.status)
    ).toEqual(["interrupted", "interrupted", "interrupted"]);
    expect(
      (await repository.generations.read(c.receipt.id)).projection![0].parts
    ).toEqual(textMessageParts("partial C"));
  };
  await check();
  await repository.importRepository({
    operationId: crypto.randomUUID(),
    relative: path.relative(root, archive).split(path.sep).join("/"),
    merge: false,
  });
  await check();
  expect(await runtime.accept(a.command, a.prepare)).toEqual(a.receipt);
  expect(a.prepare).toHaveBeenCalledTimes(1);
});

it("takes ownership of a durable acceptance whose acknowledgement races shutdown", async () => {
  const original = repository.generations.accept.bind(repository.generations);
  let acknowledged!: () => void, release!: () => void;
  const written = new Promise<void>((resolve) => {
    acknowledged = resolve;
  });
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(repository.generations, "accept").mockImplementation(
    async (...args) => {
      const receipt = await original(...args);
      if (args[1]) {
        acknowledged();
        await barrier;
      }
      return receipt;
    }
  );
  const pending = accept("a");
  await written;
  const stopped = runtime.shutdown();
  release();
  const accepted = await pending;
  await stopped;
  expect(runtime.getScope(accepted.receipt.id)).toBeUndefined();
  expect((await repository.generations.get(accepted.receipt.id)).status).toBe(
    "interrupted"
  );
  expect((await saved()).nodes.a.status).toBe("error");
});

it("holds an idle restore scope against new sends and refuses one while a generation owns resources", async () => {
  await runtime.withRepositoryRestore(async () => {
    await expect(accept("blocked-send")).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    return undefined;
  });
  const run = await accept("live-send");
  const action = vi.fn(async () => true);
  await expect(runtime.withRepositoryRestore(action)).rejects.toMatchObject({
    code: "REPOSITORY_CHAT_ACTIVE",
  });
  expect(action).not.toHaveBeenCalled();
  await runtime.cancel(run.receipt.id);
  expect(await runtime.withRepositoryRestore(action)).toBe(true);
});
