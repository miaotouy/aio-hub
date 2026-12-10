// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChatMaintenanceRuntime } from "./maintenance-runtime";
import { SessionRepository } from "./repository";
import { DEFAULT_SETTINGS } from "../../shared/chat/default-settings";
import type { ChatPipelineScope } from "./pipeline-runtime";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { LlmRequestOptions, LlmResponse } from "../../llm-apis/common";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../shared/chat/session";
import type { SessionDocument } from "../../shared/runtime/sessions";
let root: string, repository: SessionRepository;
const runtimes: ChatMaintenanceRuntime[] = [];
const response = (content: string): LlmResponse => ({
  content,
  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const fixture = (): SessionDocument => {
  const doc: SessionDocument = {
    id: "session",
    name: "会话 Fixture",
    createdAt: "2026-11-07",
    updatedAt: "2026-11-07",
    rootNodeId: "root",
    activeLeafId: "a3",
    messageCount: 6,
    history: [],
    historyIndex: -1,
    nodes: {
      root: {
        id: "root",
        parentId: null,
        childrenIds: [],
        role: "system",
        content: [],
        status: "complete",
      },
    },
  };
  let previous = "root";
  for (let i = 1; i <= 3; i++)
    for (const role of ["user", "assistant"] as const) {
      const id = (role === "user" ? "u" : "a") + i;
      doc.nodes[id] = {
        id,
        parentId: previous,
        childrenIds: [],
        role,
        content: textMessageParts(`${role} ${i}`),
        status: "complete",
        metadata: { tokenCount: 10, profileId: "profile", modelId: "gpt-4o" },
      };
      doc.nodes[previous].childrenIds.push(id);
      previous = id;
    }
  return doc;
};
function pipeline() {
  const signal = new AbortController();
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.topicNaming = {
    ...settings.topicNaming,
    enabled: true,
    modelIdentifier: "profile:gpt-4o",
    autoTriggerThreshold: 2,
  };
  const calculateTokens = vi.fn(async () => ({ count: 4 }));
  const value = {
    signal: signal.signal,
    settings,
    profile: {
      id: "profile",
      type: "openai",
      models: [{ id: "gpt-4o", capabilities: {} }],
    },
    profiles: [
      {
        id: "profile",
        type: "openai",
        models: [{ id: "gpt-4o", capabilities: {} }],
      },
    ],
    agent: {
      id: "agent",
      profileId: "profile",
      modelId: "gpt-4o",
      parameters: {
        contextCompression: {
          enabled: true,
          triggerMode: "count",
          countUnit: "user-turn",
          countThreshold: 1,
          minHistoryCount: 1,
          protectRecentCount: 1,
          compressCount: 1,
          summaryPrompt: "SUMMARY {context}",
          continueSummaryPrompt: "PREVIOUS={previous_summary}\nNEXT={context}",
        },
      },
    },
    tokenPorts: { getContextTokenCalculator: () => ({ calculateTokens }) },
  } as unknown as ChatPipelineScope;
  return { value, signal, calculateTokens };
}
async function setup(
  send: (request: LlmRequestOptions) => Promise<LlmResponse> = async () =>
    response("Summary")
) {
  await repository.save({
    operationId: "initial",
    expectedRevision: null,
    session: fixture(),
  });
  const snapshot = (await repository.get("session"))!;
  const index = snapshot.index,
    detail = snapshot.detail;
  const { value, signal, calculateTokens } = pipeline();
  const dispose = vi.fn(async () => {});
  const sendRequest = vi.fn(send);
  const createScope = vi.fn(async () => ({
    sendRequest,
    dispose,
    getProfiles: () => value.profiles,
  }));
  const runtime = new ChatMaintenanceRuntime(
    root,
    () =>
      ({ createScope }) as unknown as Pick<ChannelModelServices, "createScope">
  );
  runtimes.push(runtime);
  const persistSession = vi.fn(
    async (i: ChatSessionIndex, d: ChatSessionDetail) => {
      const receipt = await repository.save({
        operationId: crypto.randomUUID(),
        expectedRevision: i.repositoryRevision!,
        session: { ...i, ...d } as SessionDocument,
      });
      i.repositoryRevision = receipt.revision;
      d.repositoryRevision = receipt.revision;
    }
  );
  const scope = await runtime.createScope({ pipeline: value, persistSession });
  return {
    runtime,
    scope,
    index,
    detail,
    pipeline: value,
    signal,
    sendRequest,
    createScope,
    dispose,
    calculateTokens,
    persistSession,
  };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-maintenance-"));
  repository = new SessionRepository(root);
});
it("projects summary request failures with the same reason and preserves source history", async () => {
  const f = await setup(async () => {
    throw new Error("429 请求限流，请稍后重试");
  });
  const before = JSON.stringify(f.detail);
  const result = await f.scope.checkAndCompress(f.index, f.detail);
  expect(result).toMatchObject({
    success: false,
    failureReason: "request-failed",
    error: "429 请求限流，请稍后重试",
  });
  expect(f.runtime.getAutomaticCompressions("session")[0]).toMatchObject({
    status: "failed",
    error: result.error,
    result,
  });
  expect(JSON.stringify(f.detail)).toBe(before);
  expect(f.persistSession).not.toHaveBeenCalled();
});
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  await repository.close();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
it("compresses complete user turns, preserves live node identities and carries earlier summaries into the continuation prompt", async () => {
  const { scope, index, detail, sendRequest } = await setup();
  const live = detail.nodes.a1;
  detail.nodes.u1.virtualAttachments = [
    {
      id: "material",
      kind: "text",
      title: "Material",
      text: "Exact material 😀",
    },
  ];
  // The execution owner has accepted this updated input before maintenance starts.
  await repository.save({
    operationId: "materials",
    expectedRevision: index.repositoryRevision!,
    session: { ...index, ...detail } as SessionDocument,
  });
  index.repositoryRevision = 2;
  detail.repositoryRevision = 2;
  const first = await scope.checkAndCompress(index, detail);
  expect(first).toMatchObject({ success: true, messageCount: 2 });
  const summaries = () =>
    Object.values(detail.nodes).filter(
      (node) => node.metadata?.isCompressionNode
    );
  const summary = summaries()[0];
  expect(summary.metadata).toMatchObject({
    compressedNodeIds: ["u1", "a1"],
    tokenCount: 4,
    originalMessageCount: 2,
  });
  expect(detail.nodes.a1).toBe(live);
  expect(detail.nodes.u2.parentId).toBe(summary.id);
  expect(sendRequest.mock.calls[0][0]).toMatchObject({
    profileId: "profile",
    modelId: "gpt-4o",
  });
  expect(String(sendRequest.mock.calls[0][0].messages![0].content)).toContain(
    "Exact material 😀"
  );
  expect(
    (await repository.get("session"))!.detail.nodes[summary.id].content
  ).toMatchObject([{ type: "text", text: "Summary" }]);
  await scope.checkAndCompress(index, detail);
  const latest = summaries()[1];
  expect(new Set(latest.metadata?.compressedNodeIds)).toEqual(
    new Set([summary.id, "u1", "a1", "u2", "a2"])
  );
  expect(latest.metadata?.originalMessageCount).toBe(4);
  expect(String(sendRequest.mock.calls[1][0].messages![0].content)).toContain(
    "PREVIOUS=Summary"
  );
});
it("keeps the protected tail for ordinary manual compression and respects an explicit node boundary", async () => {
  const { scope, index, detail } = await setup();
  expect(await scope.manualCompress(index, detail)).toMatchObject({
    success: true,
    messageCount: 2,
  });
  expect(await scope.manualCompress(index, detail, "a2")).toMatchObject({
    success: true,
    messageCount: 2,
  });
  expect(detail.nodes.a3.content).toMatchObject([
    { type: "text", text: "assistant 3" },
  ]);
  expect(detail.nodes.a3.status).toBe("complete");
});
it("reuses one scope's compression task, exposes progress and cancels blocked model work without publishing a summary", async () => {
  const started = deferred<void>(),
    pending = deferred<LlmResponse>();
  const state = await setup(async () => {
    started.resolve();
    return pending.promise;
  });
  const before = structuredClone(state.detail);
  const run = state.scope.checkAndCompress(state.index, state.detail);
  await started.promise;
  expect(state.scope.checkAndCompress(state.index, state.detail)).toBe(run);
  expect(state.runtime.getCompressionState("session")).toMatchObject({
    status: "running",
    visible: true,
    messageCount: 2,
  });
  const waiting = state.runtime.waitForContextCompression("session");
  state.runtime.cancelCompression("session");
  expect(await run).toEqual({ success: false, failureReason: "cancelled" });
  expect(await waiting).toBe(true);
  expect(state.detail).toEqual(before);
  expect(state.persistSession).not.toHaveBeenCalled();
  pending.resolve(response("Late summary"));
  await state.scope.dispose();
  expect(state.dispose).toHaveBeenCalledOnce();
});
it("leaves both caller buffers and stored edits authoritative when the session version changes during summarization", async () => {
  const pending = deferred<LlmResponse>(),
    started = deferred<void>();
  const { scope, index, detail } = await setup(async () => {
    started.resolve();
    return pending.promise;
  });
  const before = structuredClone(detail);
  const task = scope.checkAndCompress(index, detail);
  await started.promise;
  await repository.save({
    operationId: "user-edit",
    expectedRevision: index.repositoryRevision!,
    session: { ...index, ...detail, name: "User name" } as SessionDocument,
  });
  pending.resolve(response("Stale summary"));
  expect(await task).toEqual({
    success: false,
    failureReason: "request-failed",
    error: "会话已被其他窗口更新，请保留当前内容并重新加载",
  });
  expect(detail).toEqual(before);
  expect((await repository.get("session"))!.index.name).toBe("User name");
});
it("rejects in-memory concurrent edits and aborts token counting before any tree publication", async () => {
  const pending = deferred<LlmResponse>(),
    started = deferred<void>();
  const state = await setup(async () => {
    started.resolve();
    return pending.promise;
  });
  const task = state.scope.checkAndCompress(state.index, state.detail);
  await started.promise;
  state.detail.nodes.u1.content = textMessageParts("New input");
  pending.resolve(response("Obsolete summary"));
  expect(await task).toEqual({
    success: false,
    failureReason: "request-failed",
    error: "会话已更新，请重新执行压缩或命名",
  });
  expect(state.detail.nodes.u1.content).toMatchObject([
    { type: "text", text: "New input" },
  ]);
  expect(state.persistSession).not.toHaveBeenCalled();
  const tokenStarted = deferred<void>(),
    tokenResult = deferred<{ count: number }>();
  state.calculateTokens.mockImplementationOnce(async () => {
    tokenStarted.resolve();
    return tokenResult.promise;
  });
  const second = state.scope.checkAndCompress(state.index, state.detail);
  await tokenStarted.promise;
  state.runtime.cancelCompression("session");
  expect(await second).toEqual({ success: false, failureReason: "cancelled" });
  expect(state.persistSession).not.toHaveBeenCalled();
});
it("sanitizes custom thinking tags, falls back from structured title output and persists the accepted title", async () => {
  await fs.mkdir(path.join(root, "rich-text-renderer"), { recursive: true });
  await fs.writeFile(
    path.join(root, "rich-text-renderer/tester-config.json"),
    JSON.stringify({ llmThinkRules: [{ tagName: "analysis-private" }] }),
    "utf8"
  );
  let attempt = 0;
  const state = await setup(async () => {
    if (++attempt === 1)
      throw Object.assign(
        new Error("response_format json_schema unsupported"),
        { status: 400 }
      );
    return response('{"title":"流星雨观测"}');
  });
  state.detail.nodes.a3.content = textMessageParts(
    "<analysis-private>hidden note</analysis-private> Useful answer"
  );
  expect(state.scope.shouldAutoName(state.index, state.detail)).toBe(true);
  expect(await state.scope.generateTopicName(state.index, state.detail)).toBe(
    "流星雨观测"
  );
  expect(state.sendRequest.mock.calls[0][0].responseFormat).toMatchObject({
    type: "json_schema",
  });
  expect(state.sendRequest.mock.calls[1][0].responseFormat).toBeUndefined();
  expect(
    JSON.stringify(state.sendRequest.mock.calls[1][0].messages)
  ).not.toContain("hidden note");
  expect((await repository.get("session"))!.index.name).toBe("流星雨观测");
  expect(state.index.name).toBe("流星雨观测");
  await state.scope.generateTopicName(state.index, state.detail);
  expect(state.sendRequest.mock.calls[2][0].responseFormat).toBeUndefined();
});
it("does not publish a late title after shutdown or a user rename and keeps independent scopes usable", async () => {
  const pending = deferred<LlmResponse>(),
    started = deferred<void>();
  const state = await setup(async () => {
    started.resolve();
    return pending.promise;
  });
  const name = state.scope.generateTopicName(state.index, state.detail);
  await started.promise;
  state.index.name = "Chosen by user";
  pending.resolve(response("Late title"));
  expect(await name).toBeNull();
  expect(state.index.name).toBe("Chosen by user");
  expect(state.persistSession).not.toHaveBeenCalled();
  const blocked = deferred<LlmResponse>(),
    began = deferred<void>();
  state.sendRequest.mockImplementationOnce(async () => {
    began.resolve();
    return blocked.promise;
  });
  const title = state.scope.generateTopicName(state.index, state.detail);
  await began.promise;
  await state.scope.dispose();
  expect(await title).toBeNull();
  expect(state.persistSession).not.toHaveBeenCalled();
  const independent = await state.runtime.createScope({
    pipeline: state.pipeline,
    persistSession: state.persistSession,
  });
  state.sendRequest.mockResolvedValueOnce(response("Independent title"));
  expect(await independent.generateTopicName(state.index, state.detail)).toBe(
    "Independent title"
  );
});
it("disposes active maintenance work when its pipeline owner is released", async () => {
  const started = deferred<void>();
  const state = await setup(async () => {
    started.resolve();
    return new Promise(() => {});
  });
  const title = state.scope.generateTopicName(state.index, state.detail);
  await started.promise;
  state.signal.abort();
  expect(await title).toBeNull();
  expect(state.persistSession).not.toHaveBeenCalled();
  await state.runtime.shutdown();
  expect(state.dispose).toHaveBeenCalledOnce();
});

it("invalidates pre-compression token statistics and consumes a refreshed snapshot on the next turn", async () => {
  const state = await setup();
  state.pipeline.agent.parameters!.contextCompression = {
    ...state.pipeline.agent.parameters!.contextCompression,
    triggerMode: "token",
    tokenThreshold: 25,
  };
  let stats = { totalTokenCount: 100 };
  const scope = await state.runtime.createScope({
    pipeline: state.pipeline,
    persistSession: state.persistSession,
    getContextStats: () => stats,
  });
  expect(await scope.checkAndCompress(state.index, state.detail)).toMatchObject(
    { success: true }
  );
  stats = { totalTokenCount: 0 };
  expect(await scope.checkAndCompress(state.index, state.detail)).toEqual({
    success: false,
    failureReason: "not-needed",
  });
  stats = { totalTokenCount: 100 };
  expect(await scope.checkAndCompress(state.index, state.detail)).toMatchObject(
    { success: true }
  );
});

it.each([
  { modelLimit: 10000, agentLimit: 0, tokens: 5001, expected: false },
  { modelLimit: 10000, agentLimit: 5000, tokens: 5001, expected: true },
  { modelLimit: 6000, agentLimit: 0, tokens: 5001, expected: true },
])(
  "resolves percentage thresholds from the request model and custom input ceiling: %j",
  async ({ modelLimit, agentLimit, tokens, expected }) => {
    const state = await setup();
    state.pipeline.profile = {
      ...state.pipeline.profiles[0],
      models: [
        {
          id: "gpt-4o",
          name: "Default",
          tokenLimits: { contextLength: 100000 },
        },
        {
          id: "temporary",
          name: "Temporary",
          tokenLimits: { contextLength: modelLimit },
        },
      ],
    };
    state.pipeline.agent.parameters!.contextManagement = {
      enabled: false,
      maxContextTokens: agentLimit,
      retainedCharacters: undefined,
    };
    Object.assign(state.pipeline.agent.parameters!.contextCompression!, {
      triggerMode: "token",
      tokenThresholdMode: "percentage",
      tokenThresholdPercent: 80,
    });
    const scope = await state.runtime.createScope({
      pipeline: state.pipeline,
      modelId: "temporary",
      persistSession: state.persistSession,
      getContextStats: () => ({ totalTokenCount: tokens }),
    });
    expect(
      (await scope.checkAndCompress(state.index, state.detail)).success
    ).toBe(expected);
    expect(state.sendRequest).toHaveBeenCalledTimes(expected ? 1 : 0);
  }
);

it("preserves newer live edits made while an admitted maintenance save drains", async () => {
  const state = await setup();
  const entered = deferred<void>(),
    release = deferred<void>();
  const scope = await state.runtime.createScope({
    pipeline: state.pipeline,
    persistSession: async (index, detail) => {
      entered.resolve();
      await release.promise;
      await state.persistSession(index, detail);
    },
  });
  const task = scope.checkAndCompress(state.index, state.detail);
  await entered.promise;
  state.detail.nodes.u2.content = textMessageParts("New edit during save");
  release.resolve();
  expect(await task).toEqual({
    success: false,
    failureReason: "request-failed",
    error: "会话已有新编辑，已保存的维护结果可重新加载",
  });
  expect(state.detail.nodes.u2.content).toMatchObject([
    { type: "text", text: "New edit during save" },
  ]);
  expect(
    Object.values((await repository.get("session"))!.detail.nodes).filter(
      (node) => node.metadata?.isCompressionNode
    )
  ).toHaveLength(1);
});

it("projects automatic compression identity, progress, cancellation and successful completion through the shared task catalogue", async () => {
  const held = deferred<LlmResponse>();
  const state = await setup(() => held.promise);
  const pending = state.scope.checkAndCompress(state.index, state.detail);
  await vi.waitFor(() => expect(state.sendRequest).toHaveBeenCalledOnce());
  const task = state.runtime.getAutomaticCompressions("session")[0];
  expect(task).toMatchObject({
    automatic: true,
    status: "running",
    messageCount: 2,
    visible: true,
  });
  expect(await state.runtime.cancelAutomaticCompression("unknown")).toBeNull();
  expect(await state.runtime.cancelAutomaticCompression(task.id)).toMatchObject(
    {
      id: task.id,
      status: "cancelled",
    }
  );
  expect(await pending).toMatchObject({
    success: false,
    failureReason: "cancelled",
  });
  held.resolve(response("Late summary"));
  expect(state.runtime.getAutomaticCompressions("session")[0]).toMatchObject({
    status: "cancelled",
  });
  await state.scope.checkAndCompress(state.index, state.detail);
  // A subsequent attempt has a fresh identity and publishes its saved version on completion.
  const completed = state.runtime.getAutomaticCompressions("session")[0];
  expect(completed.id).not.toBe(task.id);
  expect(completed).toMatchObject({
    status: "completed",
    result: { success: true },
    sessionRevision: state.index.repositoryRevision,
  });
});

it("queues agent compression behind the current owner and keeps cancellation attached to that owner", async () => {
  const state = await setup();
  const started = deferred<void>();
  const operation = vi.fn(async (signal: AbortSignal) => {
    started.resolve();
    return new Promise<void>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  });
  const first = state.scope.runAgentCompression(
    "session",
    () => 1,
    3,
    operation
  );
  const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
  await started.promise;
  const active = state.runtime.getAutomaticCompressions("session")[0];
  const secondOperation = vi.fn(async () => "unexpected summary");
  const second = state.scope.runAgentCompression(
    "session",
    () => 1,
    3,
    secondOperation
  );
  await Promise.resolve();
  expect(secondOperation).not.toHaveBeenCalled();
  expect(state.runtime.getAutomaticCompressions("session")[0].id).toBe(
    active.id
  );
  await state.runtime.cancelAutomaticCompression(active.id);
  await rejected;
  expect(await second).toBe("unexpected summary");
  expect(secondOperation).toHaveBeenCalledOnce();
  expect(
    await state.scope.runAgentCompression(
      "session",
      () => 1,
      3,
      async () => "next summary"
    )
  ).toBe("next summary");
});

it("drains a cancelled candidate commit before returning cancellation and admitting a new owner", async () => {
  const state = await setup();
  const controller = new AbortController();
  const lock = await state.runtime.acquireCompression(
    "session",
    controller.signal,
    () => controller.abort()
  );
  let candidate!: ReturnType<
    ChatMaintenanceRuntime["registerBackgroundCompression"]
  >;
  candidate = state.runtime.registerBackgroundCompression(
    "session",
    1,
    new Set(["u1"]),
    () => {
      controller.abort();
      candidate.update({ status: "cancelled" });
    }
  );
  candidate.update({ phase: "committing" });
  const task = state.runtime.getAutomaticCompressions("session")[0];
  let cancelled = false;
  const pending = state.runtime
    .cancelAutomaticCompression(task.id)
    .then((result) => {
      cancelled = true;
      return result;
    });
  const next = state.runtime.acquireCompression(
    "session",
    new AbortController().signal,
    () => {}
  );
  let admitted = false;
  void next.then(() => {
    admitted = true;
  });
  await Promise.resolve();
  expect(controller.signal.aborted).toBe(true);
  expect(cancelled).toBe(false);
  expect(admitted).toBe(false);
  lock.release();
  expect(await pending).toMatchObject({ status: "cancelled" });
  const nextLock = await next;
  expect(nextLock.waited).toBe(true);
  nextLock.release();
  candidate.release();
});

it("retains current background branches and only the latest finished automatic snapshot", async () => {
  const state = await setup();
  const first = state.runtime.registerBackgroundCompression(
    "session",
    1,
    new Set(["u1"]),
    () => {}
  );
  const second = state.runtime.registerBackgroundCompression(
    "session",
    1,
    new Set(["u2"]),
    () => {}
  );
  expect(state.runtime.getAutomaticCompressions("session")).toHaveLength(2);
  first.update({ status: "completed" });
  first.release();
  expect(state.runtime.getAutomaticCompressions("session")).toHaveLength(1);
  second.update({ status: "completed" });
  second.release();
  const third = state.runtime.registerBackgroundCompression(
    "session",
    1,
    new Set(["u3"]),
    () => {}
  );
  expect(state.runtime.getAutomaticCompressions("session")).toHaveLength(1);
  third.update({ status: "cancelled" });
  third.release();
});

it("manually names the selected branch with automatic naming off and preserves concurrent renames", async () => {
  const started = deferred<void>(),
    late = deferred<LlmResponse>();
  let count = 0;
  const { runtime, index, pipeline, sendRequest } = await setup(async () => {
    if (++count === 1) return response("Branch title");
    started.resolve();
    return late.promise;
  });
  await fs.mkdir(path.join(root, "llm-chat"), { recursive: true });
  await fs.writeFile(
    path.join(root, "llm-chat/chat-settings.json"),
    JSON.stringify({
      ...pipeline.settings,
      topicNaming: { ...pipeline.settings.topicNaming, enabled: false },
    })
  );
  const cmd = {
    sessionId: index.id,
    activeLeafId: "a1",
    expectedRevision: index.repositoryRevision!,
  };
  expect(await runtime.nameSession(repository, cmd, 10000)).toBe(
    "Branch title"
  );
  const saved = (await repository.get(index.id))!;
  expect(saved.index.name).toBe("Branch title");
  expect(saved.detail.activeLeafId).toBe("a3");
  expect(JSON.stringify(sendRequest.mock.calls[0][0].messages)).not.toContain(
    "assistant 3"
  );
  const current = saved.index.repositoryRevision!;
  const pending = runtime.nameSession(
    repository,
    { ...cmd, expectedRevision: current },
    10000
  );
  await started.promise;
  await repository.updateIndex({
    id: index.id,
    expectedRevision: current,
    operationId: crypto.randomUUID(),
    index: { ...saved.index, name: "User title" },
  });
  late.resolve(response("Too late"));
  await expect(pending).rejects.toMatchObject({
    code: "SESSION_REVISION_CONFLICT",
  });
  expect((await repository.get(index.id))?.index.name).toBe("User title");
});

it.each(["empty-branch", "empty-text", "empty-response"])(
  "reports why manual title generation failed (%s)",
  async (mode) => {
    const { runtime, index, pipeline, sendRequest } = await setup(async () =>
      response("")
    );
    await fs.mkdir(path.join(root, "llm-chat"), { recursive: true });
    await fs.writeFile(
      path.join(root, "llm-chat/chat-settings.json"),
      JSON.stringify(pipeline.settings)
    );
    if (mode === "empty-text") {
      const snapshot = (await repository.get(index.id))!;
      snapshot.detail.nodes.u1.content = [];
      await repository.save({
        operationId: crypto.randomUUID(),
        expectedRevision: snapshot.index.repositoryRevision!,
        session: { ...snapshot.index, ...snapshot.detail },
      });
    }
    const current = (await repository.get(index.id))!;
    await expect(
      runtime.nameSession(
        repository,
        {
          sessionId: index.id,
          activeLeafId: mode === "empty-branch" ? "root" : "u1",
          expectedRevision: current.index.repositoryRevision!,
        },
        10000
      )
    ).rejects.toThrow(
      mode === "empty-branch"
        ? "当前分支没有可用于生成标题的消息"
        : mode === "empty-text"
          ? "当前分支没有可用于生成标题的正文"
          : "模型未返回可用标题"
    );
    if (mode === "empty-response") expect(sendRequest).toHaveBeenCalled();
    else expect(sendRequest).not.toHaveBeenCalled();
    expect((await repository.get(index.id))!.index.name).toBe(index.name);
  }
);
