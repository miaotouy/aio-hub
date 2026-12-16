// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { createAgentCompactionRuntime } from "./agent-compaction-runtime";
import {
  ContextCompacted,
  CompactionUserHandoff,
} from "./execution/agent-compaction";
import { textMessageParts, getMessageText } from "../../shared/chat/content";
import {
  effectiveChatHistory,
  requiredChatHistoryIds,
} from "../../shared/chat/effective-history";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import type { SingleNodeExecuteParams } from "./execution/types";
import type { PipelineAttachment } from "../../shared/chat/pipeline-attachment";
import type { Asset } from "../../types/asset-management";
import type { TokenInputPreparationPorts } from "./context-utils/token-input-runtime";
import type { LlmMessage } from "../../llm-apis/types";
import type { ContextCompressionConfig } from "../../shared/chat/llm";

function fixture(
  compression: ContextCompressionConfig = {},
  contextLength: number | null = 10000
) {
  const controller = new AbortController();
  const node = (
    id: string,
    parentId: string | null,
    role: ChatMessageNode["role"],
    text: string,
    childrenIds: string[] = []
  ): ChatMessageNode => ({
    id,
    parentId,
    role,
    content: textMessageParts(text),
    childrenIds,
    status: "complete",
    timestamp: "2026-12-01",
  });
  const nodes: Record<string, ChatMessageNode> = {
    root: node("root", null, "system", "", ["user"]),
    user: node("user", "root", "user", "Finish the current task", ["call"]),
    call: node("call", "user", "assistant", "Call details ".repeat(700), [
      "result",
    ]),
    result: node("result", "call", "tool", "Tool evidence ".repeat(700), [
      "answer",
    ]),
    answer: node("answer", "result", "assistant", ""),
  };
  nodes.answer.status = "waiting";
  const session = {
    id: "session",
    rootNodeId: "root",
    activeLeafId: "answer",
    nodes,
  };
  const persist = vi.fn(async () => {});
  const sendSummary = vi.fn(
    async (_request: import("../../llm-apis/types").LlmRequestOptions) => ({
      content: "Work completed: read evidence. Next finish the current task.",
    })
  );
  const claimUserHandoff = vi.fn(async () => false);
  const resolveAttachmentsBatch = vi.fn<
    TokenInputPreparationPorts["resolveAttachmentsBatch"]
  >(async (assets) =>
    assets.map((asset) => ({ type: "media" as const, asset }))
  );
  const calculateMessageTokens = vi.fn(
    async (
      text: string,
      _modelId: string,
      attachments: PipelineAttachment[] = []
    ) => ({ count: text.length + attachments.length * 8500 })
  );
  const update = vi.fn();
  const registerBackground = vi.fn(() => ({ update, release: vi.fn() }));
  const options = {
    registerBackground,
    owner: {
      session,
      snapshot: { binding: { modelId: "model", profileId: "profile" } },
    },
    pipeline: {
      agent: {
        parameters: {
          maxTokens: 100,
          contextCompression: {
            enabled: true,
            summaryMaxTokens: 100,
            ...compression,
          },
        },
      },
      profile: {
        id: "profile",
        name: "Local",
        type: "openai",
        models: [
          {
            id: "model",
            capabilities: { vision: true },
            tokenLimits: { contextLength: contextLength ?? undefined },
          },
        ],
      },
      settings: { requestSettings: { timeout: 1000 } },
      attachments: { resolveAttachmentsBatch },
      tokens: { calculateMessageTokens },
      tokenPorts: {
        getContextTokenCalculator: () => ({
          calculateTokens: async (text: string) => ({ count: text.length }),
        }),
      },
    },
    persist,
    sendSummary,
    claimUserHandoff,
    runCompression: async <T>(
      _count: number,
      operation: (signal: AbortSignal) => Promise<T>
    ) => operation(controller.signal),
  } as unknown as Parameters<typeof createAgentCompactionRuntime>[0];
  const runtime = createAgentCompactionRuntime(options);
  const params = {
    compaction: true,
    assistantNode: nodes.answer,
    currentPathToUserNode: [nodes.root, nodes.user, nodes.call, nodes.result],
    abortController: controller,
  } as SingleNodeExecuteParams;
  const context = {
    messages: [
      { role: "system", content: "Stable instructions" },
      {
        role: "user",
        sourceType: "session_history",
        sourceId: "user",
        content: "Finish the current task",
      },
      {
        role: "assistant",
        sourceType: "session_history",
        sourceId: "call",
        content: "Call details",
      },
      {
        role: "user",
        sourceType: "session_history",
        sourceId: "result",
        content: "Tool evidence",
      },
    ],
    sharedData: new Map(),
    logs: [],
  } as unknown as PipelineContext;
  return {
    registerBackground,
    update,
    runtime,
    params,
    context,
    session,
    controller,
    persist,
    sendSummary,
    claimUserHandoff,
    resolveAttachmentsBatch,
    calculateMessageTokens,
    pipeline: options.pipeline,
  };
}

it("keeps the input budget when the model's total context length is unknown", async () => {
  const state = fixture({}, null);
  delete state.pipeline.agent.parameters!.maxTokens;
  delete state.pipeline.agent.parameters!.contextCompression!.summaryMaxTokens;
  state.params.splitVcpResponses = true;
  await state.runtime.beforeLimit(state.params)(state.context, {
    tokens: 6000,
    limit: 32000,
  });
  expect(state.sendSummary).not.toHaveBeenCalled();
  expect(state.context.sharedData.get("compactionBudget")).toMatchObject({
    limit: 32000,
    threshold: 27200,
  });
});

it.each([
  {
    tokenThresholdMode: "percentage" as const,
    tokenThresholdPercent: 80,
    expected: 8000,
  },
  {
    tokenThresholdMode: "percentage" as const,
    tokenThresholdPercent: 90,
    expected: 9000,
  },
  { tokenThreshold: 4000, expected: 4000 },
])(
  "uses the configured threshold for internal and remote compaction: %j",
  async ({ expected, ...config }) => {
    const state = fixture(config);
    state.params.splitVcpResponses = true;
    const check = state.runtime.beforeLimit(state.params);
    await check(state.context, { tokens: expected - 1, limit: 10000 });
    expect(state.sendSummary).not.toHaveBeenCalled();
    expect(state.context.sharedData.get("compactionBudget")).toMatchObject({
      threshold: expected,
    });
    await expect(
      check(state.context, { tokens: expected, limit: 10000 })
    ).rejects.toBeInstanceOf(ContextCompacted);
    expect(state.sendSummary).toHaveBeenCalledOnce();
  }
);

it("reuses the prepared prefix for an internal summary and commits before requesting continuation", async () => {
  const state = fixture();
  await expect(
    state.runtime.beforeLimit(state.params)(state.context, {
      tokens: 10000,
      limit: 10000,
    })
  ).rejects.toBeInstanceOf(ContextCompacted);
  const request = state.sendSummary.mock.calls[0] as unknown as [
    { messages: unknown[]; stream: boolean; toolChoice: string },
  ];
  expect(request[0]).toMatchObject({ stream: true });
  expect(request[0].toolChoice).toBeUndefined();
  expect(request[0].messages.slice(0, -1)).toEqual(
    state.context.messages.map(({ role, content }) => ({ role, content }))
  );
  expect(state.persist).toHaveBeenCalledTimes(1);
  const checkpoint = Object.values(state.session.nodes).find(
    (node) => node.metadata?.isCompressionNode
  )!;
  expect(state.session.nodes.answer.parentId).toBe(checkpoint.id);
  expect(getMessageText(checkpoint)).toContain("Finish the current task");
  expect(
    effectiveChatHistory([
      state.session.nodes.user,
      state.session.nodes.call,
      state.session.nodes.result,
      checkpoint,
    ])
  ).toEqual([checkpoint]);
  expect(
    requiredChatHistoryIds([
      state.session.nodes.user,
      checkpoint,
      state.session.nodes.answer,
    ])
  ).toEqual(new Set([checkpoint.id, "answer"]));
});

it.each(["text", "parts", "no-system"] as const)(
  "disables VCP text execution while preserving the prepared %s prefix",
  async (format) => {
    const state = fixture();
    if (format === "parts")
      state.context.messages[0].content = [
        { type: "text", text: "Stable instructions\n" },
        { type: "text", text: "More instructions" },
      ];
    else if (format === "no-system") state.context.messages.shift();
    const original = structuredClone(state.context.messages);
    state.params.splitVcpResponses = true;
    state.params.forceCompaction = true;
    await expect(
      state.runtime.beforeLimit(state.params)(state.context, {
        tokens: 3000,
        limit: 10000,
      })
    ).rejects.toBeInstanceOf(ContextCompacted);
    const request = (
      state.sendSummary.mock.calls as unknown as [{ messages: LlmMessage[] }][]
    )[0][0];
    const prefix = structuredClone(request.messages.slice(0, -1));
    const first = prefix[0];
    const marker = "[[VCPToolUse=Forbidden]]";
    expect(first.role).toBe("system");
    expect(JSON.stringify(first.content)).toContain(marker);
    // Match VCP's consumption: strip the marker, leaving message boundaries intact.
    if (typeof first.content === "string")
      first.content = first.content.replace(marker, "");
    else
      for (const part of first.content)
        if (part.type === "text") part.text = part.text.replace(marker, "");
    const expected = original.map(({ role, content }) => ({ role, content }));
    if (format === "no-system")
      expected.unshift({ role: "system", content: "" });
    expect(prefix).toEqual(expected);
    expect(state.context.messages).toEqual(original);
  }
);

it.each(["empty", "truncated", "tools", "cancelled", "save-failed"])(
  "preserves the original tree when internal compaction is %s",
  async (failure) => {
    const state = fixture();
    const original = structuredClone(state.session);
    state.sendSummary.mockImplementation(async () => {
      if (failure === "cancelled") state.controller.abort();
      return {
        content: failure === "empty" ? "" : "A usable handoff",
        ...(failure === "truncated" ? { finishReason: "length" } : {}),
        ...(failure === "tools" ? { toolCalls: [{}] } : {}),
      };
    });
    if (failure === "save-failed")
      state.persist.mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(
      state.runtime.beforeLimit(state.params)(state.context, {
        tokens: 10000,
        limit: 10000,
      })
    ).rejects.toThrow();
    expect(state.session).toEqual(original);
  }
);

it.each(["virtual", "text-file", "image", "tool-media"] as const)(
  "accepts a smaller handoff when %s carries most of the history",
  async (kind) => {
    const state = fixture();
    state.session.nodes.call.content = textMessageParts("Read evidence");
    state.session.nodes.result.content = textMessageParts("Evidence ready");
    if (kind === "virtual")
      state.session.nodes.user.virtualAttachments = [
        {
          id: "evidence",
          kind: "text",
          title: "Evidence",
          text: "x".repeat(8500),
        },
      ];
    else if (kind === "tool-media")
      state.session.nodes.result.localMedia = [
        {
          id: "evidence",
          type: "image",
          name: "Evidence.png",
          path: "evidence.png",
          mimeType: "image/png",
          size: 8500,
          assetPath: "assets/evidence.png",
        },
      ];
    else {
      state.session.nodes.user.attachments = [
        {
          id: "evidence",
          name: kind === "image" ? "Evidence.png" : "Evidence.txt",
          type: kind === "image" ? "image" : "document",
          mimeType: kind === "image" ? "image/png" : "text/plain",
          path: "assets/evidence",
          size: 8500,
        } as Asset,
      ];
      if (kind === "text-file")
        state.resolveAttachmentsBatch.mockImplementation(async (assets) =>
          assets.map((asset) => ({
            type: "text" as const,
            content: "x".repeat(8500),
            asset,
          }))
        );
    }
    await expect(
      state.runtime.beforeLimit(state.params)(state.context, {
        tokens: 10000,
        limit: 10000,
      })
    ).rejects.toBeInstanceOf(ContextCompacted);
    const checkpoint = Object.values(state.session.nodes).find(
      (node) => node.metadata?.isCompressionNode
    )!;
    expect(checkpoint.metadata?.originalTokenCount).toBeGreaterThan(8500);
    expect(checkpoint.metadata?.tokenCount).toBeLessThan(1000);
    expect(state.persist).toHaveBeenCalledOnce();
  }
);

it("rejects a handoff that expands the selected history", async () => {
  const state = fixture();
  const original = structuredClone(state.session);
  await expect(
    state.runtime.commit("result", "x".repeat(50000), state.controller.signal)
  ).rejects.toThrow("交接仍然过长");
  expect(state.session).toEqual(original);
  expect(state.persist).not.toHaveBeenCalled();
});

it("gives new user input priority and bounds capacity recovery", async () => {
  const state = fixture();
  state.claimUserHandoff.mockResolvedValueOnce(true);
  await expect(
    state.runtime.beforeLimit(state.params)(state.context, {
      tokens: 10000,
      limit: 10000,
    })
  ).rejects.toBeInstanceOf(CompactionUserHandoff);
  await expect(
    state.runtime.beforeLimit({
      ...state.params,
      automaticCompactionAttempted: true,
    })(state.context, { tokens: 10000, limit: 10000 })
  ).rejects.toThrow("整理后");
  expect(state.sendSummary).not.toHaveBeenCalled();
});

it("waits at capacity, adopts the actual checkpoint and allows one recovery for the newer tail", async () => {
  const state = fixture();
  let finish!: (value: { content: string }) => void;
  state.sendSummary.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const check = state.runtime.beforeLimit(state.params);
  await check(state.context, { tokens: 8500, limit: 10000 });
  await vi.waitFor(() => expect(state.sendSummary).toHaveBeenCalledOnce());
  const tail: ChatMessageNode = {
    ...structuredClone(state.session.nodes.result),
    id: "new-evidence",
    parentId: "result",
    childrenIds: ["answer"],
    content: textMessageParts("More evidence. ".repeat(250)),
  };
  (state.session.nodes as Record<string, ChatMessageNode>)[tail.id] = tail;
  state.session.nodes.result.childrenIds = [tail.id];
  state.session.nodes.answer.parentId = tail.id;
  state.params.currentPathToUserNode.push(tail);
  let settled = false;
  const waiting = check(state.context, { tokens: 10000, limit: 10000 })
    .catch((error) => error as ContextCompacted)
    .finally(() => {
      settled = true;
    });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(settled).toBe(false);
  expect(state.persist).not.toHaveBeenCalled();
  finish({ content: "Earlier work completed; use the newer evidence next." });
  const adopted = await waiting;
  expect(adopted).toBeInstanceOf(ContextCompacted);
  if (!(adopted instanceof ContextCompacted))
    throw Error("Expected checkpoint");
  expect(adopted.recoveryAttempted).toBe(false);
  expect(
    state.session.nodes[adopted.summaryNodeId].metadata?.isCompressionNode
  ).toBe(true);
  expect(tail.parentId).toBe(adopted.summaryNodeId);
  state.params.currentPathToUserNode = [
    state.session.nodes.root,
    state.session.nodes[adopted.summaryNodeId],
    tail,
  ];
  state.params.automaticCompactionAttempted = adopted.recoveryAttempted;
  state.context.messages = state.params.currentPathToUserNode
    .slice(1)
    .map((node) => ({
      role: node.role,
      content: getMessageText(node),
      sourceType: "session_history",
      sourceId: node.id,
    }));
  await expect(
    check(state.context, { tokens: 10000, limit: 10000 })
  ).rejects.toMatchObject({ recoveryAttempted: true });
  expect(state.sendSummary).toHaveBeenCalledTimes(2);
  state.params.automaticCompactionAttempted = true;
  await expect(
    check(state.context, { tokens: 10000, limit: 10000 })
  ).rejects.toThrow("整理后");
  expect(state.sendSummary).toHaveBeenCalledTimes(2);
});

it.each([
  { nativeTools: false, config: {}, tokens: 8500 },
  { nativeTools: true, config: {}, tokens: 8500 },
  { nativeTools: false, config: { tokenThreshold: 4000 }, tokens: 4000 },
  {
    nativeTools: false,
    config: {
      tokenThresholdMode: "percentage" as const,
      tokenThresholdPercent: 40,
    },
    tokens: 4000,
  },
])(
  "continues ordinary turns while a background summary is pending: %j",
  async ({ nativeTools, config, tokens }) => {
    const state = fixture(config);
    if (nativeTools)
      state.params.nativeTools = {
        adapterId: "openai-chat-completions",
        declarations: [],
      };
    let finish!: (value: { content: string }) => void;
    state.sendSummary.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const check = state.runtime.beforeLimit(state.params);
    await check(state.context, { tokens: tokens - 1, limit: 10000 });
    expect(state.sendSummary).not.toHaveBeenCalled();
    await check(state.context, { tokens, limit: 10000 });
    await vi.waitFor(() => expect(state.sendSummary).toHaveBeenCalledOnce());
    await check(state.context, { tokens: tokens + 50, limit: 10000 });
    expect(
      await state.runtime.adoptReady("answer", state.controller.signal)
    ).toBeNull();
    expect(state.persist).not.toHaveBeenCalled();
    finish({
      content: "Completed the evidence review; continue implementation.",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const sibling = {
      ...structuredClone(state.session.nodes.answer),
      id: "sibling",
      content: textMessageParts("Other branch"),
    };
    state.session.nodes.result.childrenIds.push("sibling");
    (state.session.nodes as Record<string, ChatMessageNode>).sibling = sibling;
    state.session.activeLeafId = "sibling";
    const adoptedId = await state.runtime.adoptReady(
      "answer",
      state.controller.signal
    );
    expect(adoptedId).toEqual(expect.any(String));
    expect(sibling.parentId).toBe("result");
    expect(state.session.activeLeafId).toBe("sibling");
    const summary = Object.values(state.session.nodes).find(
      (node) => node.metadata?.isCompressionNode
    )!;
    expect(adoptedId).toBe(summary.id);
    expect(state.session.nodes.answer.parentId).toBe(summary.id);
    expect(summary.childrenIds).toEqual(["answer"]);
  }
);

it.each(["expanded", "edited", "finished", "handoff"] as const)(
  "discards a background candidate when %s without delaying the generation",
  async (reason) => {
    const state = fixture();
    let finish!: (value: { content: string }) => void;
    let summarySignal: AbortSignal | undefined;
    state.sendSummary.mockImplementation((...args) => {
      summarySignal = (args[0] as { signal: AbortSignal } | undefined)?.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    await state.runtime.beforeLimit(state.params)(state.context, {
      tokens: 8500,
      limit: 10000,
    });
    await vi.waitFor(() => expect(state.sendSummary).toHaveBeenCalledOnce());
    if (reason === "finished") {
      await state.runtime.finish("answer", state.controller.signal);
      expect(summarySignal?.aborted).toBe(true);
    } else if (reason === "handoff") {
      await state.runtime.commit(
        "result",
        "Evidence reviewed; continue task.",
        state.controller.signal
      );
      expect(summarySignal?.aborted).toBe(true);
    } else {
      if (reason === "edited")
        state.session.nodes.user.content = textMessageParts(
          "User corrected the scope"
        );
      finish({
        content: reason === "expanded" ? "x".repeat(50000) : "Useful summary",
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(
        await state.runtime.adoptReady("answer", state.controller.signal)
      ).toBeNull();
    }
    if (reason === "finished" || reason === "handoff") {
      finish({ content: "Late summary must be discarded" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(state.persist).toHaveBeenCalledTimes(reason === "handoff" ? 1 : 0);
  }
);

it("waits for enough input growth before retrying a count-triggered summary that expanded short history", async () => {
  const state = fixture({
    triggerMode: "count",
    countThreshold: 1,
    minHistoryCount: 1,
  });
  state.session.nodes.call.content = textMessageParts("Short call");
  state.session.nodes.result.content = textMessageParts("Short result");
  state.sendSummary.mockResolvedValue({
    content: "Summary detail ".repeat(40),
  });
  const check = state.runtime.beforeLimit(state.params);
  await check(state.context, { tokens: 200, limit: 10000 });
  await vi.waitFor(() => expect(state.sendSummary).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(
    await state.runtime.adoptReady("answer", state.controller.signal)
  ).toBeNull();
  const tail = {
    ...structuredClone(state.session.nodes.result),
    id: "short-followup",
    parentId: "result",
    childrenIds: ["answer"],
    content: textMessageParts("More"),
  };
  state.session.nodes[tail.id] = tail;
  state.session.nodes.result.childrenIds = [tail.id];
  state.session.nodes.answer.parentId = tail.id;
  state.params.currentPathToUserNode.push(tail);
  state.context.messages.push({
    role: "user",
    content: "More",
    sourceType: "session_history",
    sourceId: tail.id,
  });
  await check(state.context, { tokens: 210, limit: 10000 });
  expect(state.sendSummary).toHaveBeenCalledOnce();
  await check(state.context, { tokens: 2000, limit: 10000 });
  await vi.waitFor(() => expect(state.sendSummary).toHaveBeenCalledTimes(2));
  state.runtime.cancel();
});

it("reports an invalid summary binding once across tool rounds and stops at capacity", async () => {
  const state = fixture({
    summaryModel: { profileId: "profile", modelId: "removed-model" },
  });
  const check = state.runtime.beforeLimit(state.params);
  await check(state.context, { tokens: 8500, limit: 10000 });
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error: expect.stringContaining("removed-model"),
      })
    )
  );
  const failure = state.update.mock.calls[0][0].error;
  expect(failure).toContain("Local");
  state.session.nodes.result.content = textMessageParts("Updated tool result");
  await check(state.context, { tokens: 9000, limit: 10000 });
  await expect(
    check(state.context, { tokens: 10000, limit: 10000 })
  ).rejects.toThrow(failure);
  expect(state.registerBackground).toHaveBeenCalledOnce();
  expect(state.sendSummary).not.toHaveBeenCalled();
  expect(state.persist).not.toHaveBeenCalled();
});

it("can retry a transient summary failure when the next tool result changes history", async () => {
  const state = fixture();
  state.sendSummary.mockRejectedValueOnce(new Error("temporary timeout"));
  const check = state.runtime.beforeLimit(state.params);
  await check(state.context, { tokens: 8500, limit: 10000 });
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: "temporary timeout" })
    )
  );
  state.session.nodes.result.content = textMessageParts("Updated tool result");
  await check(state.context, { tokens: 9000, limit: 10000 });
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({ phase: "ready" })
  );
  expect(state.sendSummary).toHaveBeenCalledTimes(2);
});
