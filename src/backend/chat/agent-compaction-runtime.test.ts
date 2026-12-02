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

function fixture(compression: ContextCompressionConfig = {}) {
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
  const nodes = {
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
  const sendSummary = vi.fn(async () => ({
    content: "Work completed: read evidence. Next finish the current task.",
  }));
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
  const options = {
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
        models: [
          {
            id: "model",
            capabilities: { vision: true },
            tokenLimits: { contextLength: 10000 },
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
    ],
    sharedData: new Map(),
    logs: [],
  } as unknown as PipelineContext;
  return {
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
  };
}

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
      tokens: 8600,
      limit: 10000,
    })
  ).rejects.toBeInstanceOf(ContextCompacted);
  const request = state.sendSummary.mock.calls[0] as unknown as [
    { messages: unknown[]; stream: boolean; toolChoice: string },
  ];
  expect(request[0]).toMatchObject({ stream: false, toolChoice: "none" });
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
        tokens: 8600,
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
        tokens: 8600,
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
      tokens: 8600,
      limit: 10000,
    })
  ).rejects.toBeInstanceOf(CompactionUserHandoff);
  await expect(
    state.runtime.beforeLimit(state.params)(state.context, {
      tokens: 11000,
      limit: 10000,
    })
  ).rejects.toThrow("本批结果");
  await expect(
    state.runtime.beforeLimit({
      ...state.params,
      automaticCompactionAttempted: true,
    })(state.context, { tokens: 8600, limit: 10000 })
  ).rejects.toThrow("整理后");
  expect(state.sendSummary).not.toHaveBeenCalled();
});

it.each([false, true])(
  "reminds once per cycle with cache optimization disabled and live replay=%s",
  async (liveReplay) => {
    const state = fixture();
    if (liveReplay)
      state.params.nativeTools = {
        adapterId: "openai-chat-completions",
        declarations: [],
        replayNodeIds: new Set(),
        replay: [
          { role: "assistant", content: "call" },
          { role: "tool", content: "result" },
        ],
      };
    const check = state.runtime.beforeLimit(state.params);
    await check(state.context, { tokens: 7000, limit: 10000 });
    await check(state.context, { tokens: 7000, limit: 10000 });
    if (liveReplay) {
      expect(state.context.sharedData.get("compactionTailMessages")).toEqual([
        { role: "user", content: expect.stringContaining("上下文容量提醒") },
      ]);
      expect(state.context.messages).toHaveLength(2);
    } else
      expect(
        state.context.messages.filter(
          (message) => message.sourceId === "context-compaction-reminder"
        )
      ).toHaveLength(1);
    expect(state.sendSummary).not.toHaveBeenCalled();
  }
);
