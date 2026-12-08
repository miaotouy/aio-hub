// Copyright 2025-2026 miaotouy(Github@miaotouy)
import {
  getMessageReasoning,
  getMessageText,
} from "../../../../../shared/chat/content";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computed, reactive } from "vue";
import type { LlmRequestOptions } from "@/llm-apis/common";
import type { ChatAgent } from "../../../../../shared/agents/types";
import type { ChatSessionDetail } from "../../../../../shared/chat/session";

const mocks = vi.hoisted(() => ({
  sendRequest: vi.fn(),
  syncState: vi.fn(),
  parseToolRequests: vi.fn(),
  processCycle: vi.fn(),
  calculateTokens: vi.fn(),
  settings: {
    value: {
      uiPreferences: { isStreaming: true, splitVcpResponses: false },
      transcription: { enabled: false },
      requestSettings: { maxRetries: 0, enableIncrementalSave: false },
    },
  },
}));

import {
  singleNodeFixture,
  responseFixture,
  orchestrationFixture,
} from "./execution-fixture";
import { executionNodes } from "@/backend/chat/execution-nodes";
import type { ChatSettings } from "../../../../../shared/chat/types/settings";
import {
  disposeStreamingMessageSource,
  getOrCreateStreamingMessageSource,
} from "../../../composables/chat/useStreamingMessageSources";
const nodes = () => executionNodes;
const response = () =>
  responseFixture({
    getRequestSettings: () =>
      mocks.settings.value.requestSettings as ChatSettings["requestSettings"],
    publishDelta: (delta) =>
      mocks.syncState("chat:streaming-delta", delta, 0, true),
  });
const single = () =>
  singleNodeFixture({
    getSettings: () => mocks.settings.value as ChatSettings,
    sendRequest: mocks.sendRequest,
    ...response(),
  });
const orchestration = () =>
  orchestrationFixture({
    executeSingleNode: single().execute,
    parseRequests: mocks.parseToolRequests,
    processCycle: mocks.processCycle,
    handleNodeError: response().handleNodeError,
  });

// Interrupted replies must retain the text already shown by the stream and
// stop reasoning timing, even before the throttled node writes have run.
describe("interrupted streaming replies", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-19T00:00:00Z"));
    vi.clearAllMocks();
  });

  afterEach(() => {
    disposeStreamingMessageSource("assistant");
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([
    { reason: "cancelled", body: "partial reply" },
    { reason: "disconnected", body: "partial reply" },
    { reason: "cancelled", body: "" },
  ])(
    "preserves buffered output when $reason (body=$body)",
    async ({ reason, body }) => {
      const node = {
        ...nodes().createNode({
          role: "assistant",
          content: "",
          parentId: null,
          status: "waiting",
        }),
        id: "assistant",
      };
      const session: ChatSessionDetail = {
        id: "session",
        nodes: { assistant: node },
        rootNodeId: node.id,
        activeLeafId: node.id,
        updatedAt: new Date().toISOString(),
        history: [],
        historyIndex: -1,
      };
      const error =
        reason === "cancelled"
          ? new DOMException("Request canceled", "AbortError")
          : new Error("Connection reset");
      mocks.sendRequest.mockImplementation(
        async (options: LlmRequestOptions) => {
          if (body) options.onStream?.(body);
          options.onReasoningStream?.("partial reasoning");
          vi.setSystemTime(Date.now() + 1200);
          throw error;
        }
      );

      await expect(
        single().execute({
          session,
          assistantNode: node,
          currentPathToUserNode: [],
          agentConfig: {
            profileId: "profile",
            modelId: "model",
            parameters: {},
          },
          executionAgent: { id: "agent" } as ChatAgent,
          effectiveUserProfile: null,
          abortController: new AbortController(),
        })
      ).rejects.toBe(error);

      // The orchestrator records errors through a separate handler instance.
      response().handleNodeError(session, node.id, error, "请求执行");
      expect(node.status).toBe("error");
      expect(getMessageText(node)).toBe(body);
      expect(getMessageReasoning(node)).toBe("partial reasoning");
      expect(node.metadata).toMatchObject({
        reasoningActive: false,
        reasoningDurationMs: 1200,
        requestEndTime: Date.now(),
      });

      await vi.advanceTimersByTimeAsync(2500);
      expect(getMessageText(node)).toBe(body);
      expect(getMessageReasoning(node)).toBe("partial reasoning");
      expect(node.metadata?.reasoningDurationMs).toBe(1200);
    }
  );
});
// Stream consumers must observe reasoning transitions before the throttled body
// is persisted, including nodes created by VCP response splitting.
it.each(["tool-delta", "output-observer"])(
  "records first output and throughput for a native tool-only round via %s",
  async (source) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T00:00:00Z"));
    const node = nodes().createNode({
      role: "assistant",
      content: "",
      parentId: null,
      status: "waiting",
    });
    const session: ChatSessionDetail = {
      id: "tool-performance",
      nodes: { [node.id]: node },
      rootNodeId: node.id,
      activeLeafId: node.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    };
    const start = Date.now();
    mocks.sendRequest.mockImplementationOnce(
      async (options: LlmRequestOptions) => {
        vi.setSystemTime(start + 1000);
        if (source === "output-observer")
          options.transportObserver?.onOutput?.();
        else
          options.onResponseChunk?.({
            toolCallDeltas: [
              { index: 0, id: "call", name: "read", arguments: "{}" },
            ],
          });
        vi.setSystemTime(start + 3000);
        return {
          content: "",
          finishReason: "tool_calls",
          toolCalls: [
            {
              id: "call",
              type: "function",
              function: { name: "read", arguments: "{}" },
            },
          ],
          usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
        };
      }
    );
    try {
      await single().execute({
        session,
        assistantNode: node,
        currentPathToUserNode: [],
        agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
        executionAgent: { id: "agent" } as ChatAgent,
        effectiveUserProfile: null,
        abortController: new AbortController(),
        nativeTools: { adapterId: "openai-chat-completions", declarations: [] },
      });
      expect(node.metadata).toMatchObject({
        firstTokenTime: start + 1000,
        tokensPerSecond: 10,
      });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  }
);
describe("live reasoning activity", () => {
  it("records reasoning transitions once and freezes timing across body chunks", () => {
    const node = nodes().createNode({
      role: "assistant",
      content: "",
      parentId: null,
      status: "waiting",
    });
    const session: ChatSessionDetail = {
      id: "session",
      nodes: { [node.id]: node },
      rootNodeId: node.id,
      activeLeafId: node.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    };
    const handler = response();
    const start = Date.now();
    const send = (elapsed: number, chunk: string, isReasoning = false) => {
      vi.setSystemTime(start + elapsed);
      handler.handleStreamUpdate(session, node.id, chunk, isReasoning);
    };

    try {
      // Several reasoning chunks arrive before the first animation frame.
      send(0, "think", true);
      send(100, " more", true);
      send(1000, "answer");
      const ended = { ...node.metadata };
      send(2000, " part two");
      send(3000, " part three");
      expect(node.metadata).toMatchObject({
        reasoningActive: false,
        reasoningEndTime: start + 1000,
        reasoningDurationMs: 1000,
      });
      expect(node.metadata?.reasoningEndTime).toBe(ended.reasoningEndTime);
      expect(getMessageReasoning(node)).toBe("think more");

      // A later reasoning phase in the same reply still accumulates its duration.
      send(4000, "resume", true);
      send(4100, " thinking", true);
      send(4500, "continued answer");
      send(5000, " final part");
      handler.completeStreamSegment(session, node.id);
      expect(node.metadata).toMatchObject({
        reasoningActive: false,
        reasoningEndTime: start + 4500,
        reasoningDurationMs: 1500,
      });
      expect(getMessageReasoning(node)).toBe("think moreresume thinking");
    } finally {
      disposeStreamingMessageSource(node.id);
    }
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-21T00:00:00Z"));
    vi.clearAllMocks();
    mocks.settings.value.uiPreferences.splitVcpResponses = true;
  });

  afterEach(() => {
    mocks.settings.value.uiPreferences.splitVcpResponses = false;
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  // Tool cards read node.content directly, so received results must be visible
  // before the persistence timer or the next assistant response advances.
  it("shows long upstream tool results immediately and appends each delta once", async () => {
    const first = nodes().createNode({
      role: "assistant",
      content: "",
      parentId: null,
      status: "waiting",
    });
    const session = reactive<ChatSessionDetail>({
      id: "session",
      nodes: { [first.id]: first },
      rootNodeId: first.id,
      activeLeafId: first.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    });
    const result = "Search result\n".repeat(10_000);
    const summary =
      "[本轮工具调用摘要:]Search 调用成功。[本轮工具调用摘要结束]";
    let toolNodeId = "";
    mocks.sendRequest.mockImplementation(async (options: LlmRequestOptions) => {
      options.onResponseChunk?.({ content: "Searching" });
      options.onResponseChunk?.({
        responseId: "chatcmpl-vcp-1",
        content: result,
      });
      toolNodeId = session.activeLeafId;
      const tool = session.nodes[toolNodeId];
      const visibleContent = computed(() => getMessageText(tool));
      expect(tool.role).toBe("tool");
      expect(visibleContent.value).toBe(result);

      options.onResponseChunk?.({
        responseId: "chatcmpl-vcp-summary-2",
        content: summary,
      });
      expect(visibleContent.value).toBe(result + summary);
      await vi.advanceTimersByTimeAsync(2500);
      expect(visibleContent.value).toBe(result + summary);
      options.onResponseChunk?.({ content: "Answer" });
      expect(tool.status).toBe("complete");
      expect(visibleContent.value).toBe(result + summary);
      return {
        content: "Searching" + result + summary + "Answer",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    });
    try {
      await single().execute({
        session,
        assistantNode: first,
        currentPathToUserNode: [],
        splitVcpResponses: true,
        agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
        executionAgent: { id: "agent" } as ChatAgent,
        effectiveUserProfile: null,
        abortController: new AbortController(),
      });
      expect(getMessageText(session.nodes[toolNodeId])).toBe(result + summary);
    } finally {
      for (const id of Object.keys(session.nodes))
        disposeStreamingMessageSource(id);
    }
  });

  it("stops and resumes visible reasoning timing in each VCP response", async () => {
    const first = nodes().createNode({
      role: "assistant",
      content: "",
      parentId: null,
      status: "waiting",
    });
    const session = reactive<ChatSessionDetail>({
      id: "session",
      nodes: { [first.id]: first },
      rootNodeId: first.id,
      activeLeafId: first.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    });
    mocks.sendRequest.mockImplementation(async (options: LlmRequestOptions) => {
      for (let round = 0; round < 2; round++) {
        options.onResponseChunk?.({ reasoningContent: "thinking" });
        const node = session.nodes[session.activeLeafId];
        const thinking = computed(
          () => node.metadata?.reasoningActive === true
        );
        const duration = computed(() => node.metadata?.reasoningDurationMs);
        expect(thinking.value).toBe(true);
        expect(duration.value).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1000);
        options.onResponseChunk?.({ content: "answer" });
        expect(thinking.value).toBe(false);
        expect(duration.value).toBe(1000);
        await vi.advanceTimersByTimeAsync(3000);
        expect(thinking.value).toBe(false);
        expect(duration.value).toBe(1000);
        options.onResponseChunk?.({ reasoningContent: "more thinking" });
        expect(thinking.value).toBe(true);
        await vi.advanceTimersByTimeAsync(500);
        options.onResponseChunk?.({ content: "continued answer" });
        expect(thinking.value).toBe(false);
        expect(duration.value).toBe(1500);
        options.onResponseChunk?.({ finishReason: "stop" });
      }
      return {
        content: "answercontinued answeranswercontinued answer",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    });
    try {
      await single().execute({
        session,
        assistantNode: first,
        currentPathToUserNode: [],
        splitVcpResponses: true,
        agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
        executionAgent: { id: "agent" } as ChatAgent,
        effectiveUserProfile: null,
        abortController: new AbortController(),
      });
    } finally {
      for (const id of Object.keys(session.nodes))
        disposeStreamingMessageSource(id);
    }
  });
});
// A tool result starts a fresh assistant response. Its visible reasoning and
// elapsed reasoning time must describe that response alone.
describe("reasoning across tool-call iterations", () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("keeps each response's reasoning text and duration independent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-19T00:00:00Z"));
    vi.clearAllMocks();
    const first = nodes().createNode({
      role: "assistant",
      content: "",
      parentId: null,
      status: "waiting",
      metadata: { agentId: "agent", profileId: "profile", modelId: "model" },
    });
    const session: ChatSessionDetail = {
      id: "session",
      nodes: { [first.id]: first },
      rootNodeId: first.id,
      activeLeafId: first.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    };
    const toolRequest = { requestId: "request", toolName: "lookup", args: {} };
    mocks.parseToolRequests.mockImplementation((text: string) =>
      text === "tool request" ? [toolRequest] : []
    );
    mocks.processCycle
      .mockResolvedValueOnce({
        hasToolRequests: true,
        parsedRequests: [toolRequest],
        executionResults: [
          {
            ...toolRequest,
            status: "success",
            result: "lookup result",
            durationMs: 1,
          },
        ],
      })
      .mockResolvedValueOnce({ hasToolRequests: false });
    let iteration = 0;
    let liveReasoning: string | undefined;
    mocks.sendRequest.mockImplementation(async (options: LlmRequestOptions) => {
      iteration++;
      const reasoning = `reasoning ${iteration}`;
      options.onReasoningStream?.(reasoning);
      await vi.advanceTimersByTimeAsync(iteration === 1 ? 1000 : 500);
      if (iteration === 2) {
        liveReasoning = getMessageReasoning(
          session.nodes[session.activeLeafId]
        );
      }
      const content = iteration === 1 ? "tool request" : "answer";
      options.onStream?.(content);
      return {
        content,
        reasoningContent: reasoning,
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    });

    try {
      const result = await orchestration().orchestrate({
        session,
        assistantNode: first,
        pathToUserNode: [],
        agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
        executionAgent: {
          id: "agent",
          toolCallConfig: { enabled: true, protocol: "vcp", maxIterations: 3 },
        } as ChatAgent,
        effectiveUserProfile: null,
        abortControllers: new Map(),
        generatingNodes: new Set(),
        consumeTextCallsLocally: true,
      });

      expect(result.error).toBeUndefined();
      const last = session.nodes[session.activeLeafId];
      expect(getMessageText(last)).toBe("answer");
      expect(liveReasoning).toBe("reasoning 2");
      expect(last.metadata?.reasoningDurationMs).toBe(500);
      expect(getMessageReasoning(first)).toBe("reasoning 1");
      expect(first.metadata?.reasoningDurationMs).toBe(1000);
    } finally {
      for (const id of Object.keys(session.nodes))
        disposeStreamingMessageSource(id);
    }
  });
});

describe("tool result local media", () => {
  it("stores returned media on the tool node for the next request and history replay", async () => {
    vi.clearAllMocks();
    const media = {
      id: "tool-image",
      type: "image" as const,
      name: "photo.png",
      path: "C:/media/photo.png",
      mimeType: "image/png",
      size: 3,
    };
    const first = nodes().createNode({
      role: "assistant",
      content: "tool request",
      parentId: null,
      status: "complete",
      metadata: { agentId: "agent", profileId: "profile", modelId: "model" },
    });
    const session: ChatSessionDetail = {
      id: "media-session",
      nodes: { [first.id]: first },
      rootNodeId: first.id,
      activeLeafId: first.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    };
    const request = { requestId: "read", toolName: "read_file", args: {} };
    mocks.parseToolRequests.mockImplementation((text: string) =>
      text === "tool request" ? [request] : []
    );
    mocks.processCycle
      .mockResolvedValueOnce({
        hasToolRequests: true,
        parsedRequests: [request],
        executionResults: [
          {
            ...request,
            status: "success",
            result: "tool result",
            durationMs: 1,
            localMedia: [media],
          },
        ],
      })
      .mockResolvedValueOnce({ hasToolRequests: false });
    mocks.sendRequest.mockResolvedValue({ content: "answer" });
    try {
      const result = await orchestration().orchestrate({
        session,
        assistantNode: first,
        pathToUserNode: [],
        isReparse: true,
        agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
        executionAgent: {
          id: "agent",
          toolCallConfig: { enabled: true, protocol: "vcp", maxIterations: 3 },
        } as ChatAgent,
        effectiveUserProfile: null,
        abortControllers: new Map(),
        generatingNodes: new Set(),
        consumeTextCallsLocally: true,
      });
      expect(result.error).toBeUndefined();
      const toolNode = Object.values(session.nodes).find(
        (node) => node.role === "tool"
      );
      expect(toolNode?.localMedia).toEqual([media]);
      expect(toolNode?.attachments).toBeUndefined();
      expect(toolNode && getMessageText(toolNode)).toBe("tool result");
      expect(session.nodes[session.activeLeafId].parentId).toBe(toolNode?.id);
    } finally {
      for (const id of Object.keys(session.nodes))
        disposeStreamingMessageSource(id);
    }
  });
});

// Stream events must use the bus data envelope and absolute ranges across buffered persistence.
it("sends replay-safe body and reasoning ranges through the state envelope", async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const n = {
    ...nodes().createNode({
      role: "assistant",
      content: "prefix",
      parentId: null,
      status: "generating",
    }),
    id: "sync-ranges",
    metadata: { requestStartTime: 10 },
  };
  const session: ChatSessionDetail = {
    id: "range-session",
    nodes: { [n.id]: n },
    rootNodeId: n.id,
    activeLeafId: n.id,
    updatedAt: "",
    history: [],
    historyIndex: -1,
  };
  try {
    const handler = response();
    handler.handleStreamUpdate(session, n.id, "one");
    await vi.advanceTimersByTimeAsync(20);
    handler.handleStreamUpdate(session, n.id, "two");
    await vi.advanceTimersByTimeAsync(20);
    handler.handleStreamUpdate(session, n.id, "think", true);
    // A body transition before the reasoning frame must still transmit that reasoning.
    handler.handleStreamUpdate(session, n.id, "tail");
    await vi.advanceTimersByTimeAsync(20);
    const frames = mocks.syncState.mock.calls.map(
      ([key, data, _version, isFull]) => {
        expect(key).toBe("chat:streaming-delta");
        expect(isFull).toBe(true);
        expect(data).toMatchObject({
          nodeId: n.id,
          sessionId: session.id,
          requestStartTime: 10,
        });
        return data.update;
      }
    );
    const starts = frames.filter((frame) => frame.type === "part-start");
    expect(starts.map((frame) => [frame.index, frame.part.type])).toEqual([
      [1, "text"],
      [2, "reasoning"],
      [3, "text"],
    ]);
    expect(frames.filter((frame) => frame.type === "part-delta")).toEqual([
      {
        type: "part-delta",
        partId: starts[0].part.id,
        delta: "one",
        offset: 0,
      },
      {
        type: "part-delta",
        partId: starts[0].part.id,
        delta: "two",
        offset: 3,
      },
      {
        type: "part-delta",
        partId: starts[1].part.id,
        delta: "think",
        offset: 0,
      },
      {
        type: "part-delta",
        partId: starts[2].part.id,
        delta: "tail",
        offset: 0,
      },
    ]);
  } finally {
    disposeStreamingMessageSource(n.id);
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

// A repeated tail must have the same visible and persisted text on completion or cancellation.
describe("continuation streaming lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    disposeStreamingMessageSource("continuation");
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([
    ["complete", true],
    ["cancel", true],
    ["complete", false],
    ["cancel", false],
  ] as const)(
    "reconciles repeated tails before %s with deduplication %s",
    async (ending, deduplicate) => {
      const tail = "他推开旧宅的门，借着闪电看见桌上放着一封信。";
      const prefix = "雨水顺着袖口淌下。\n" + tail;
      const node = nodes().createNode({
        role: "assistant",
        content: prefix,
        parentId: null,
        status: "waiting",
        metadata: {
          isContinuation: true,
          continuationPrefix: prefix,
          continuationDeduplicate: deduplicate,
        },
      });
      node.id = "continuation";
      const session = {
        id: "session",
        nodes: { [node.id]: node },
      } as ChatSessionDetail;
      let visible = "";
      getOrCreateStreamingMessageSource(node.id, prefix).subscribe((delta) => {
        visible += delta;
      });
      await Promise.resolve();
      const handler = response();
      handler.handleStreamUpdate(session, node.id, "接着思考", true);
      const output = tail + "他拆开了信。";
      for (const char of output)
        handler.handleStreamUpdate(session, node.id, char);
      await vi.advanceTimersByTimeAsync(25);
      expect(visible).toBe(prefix + (deduplicate ? "" : tail) + "他拆开了信。");
      expect(getMessageReasoning(node)).toBe("接着思考");
      if (ending === "complete") {
        await handler.finalizeNode(
          session,
          node.id,
          {
            content: output,
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          },
          "agent"
        );
      } else {
        handler.handleNodeError(
          session,
          node.id,
          new DOMException("Stopped", "AbortError"),
          "续写"
        );
      }
      expect(getMessageText(node)).toBe(visible);
      expect(node.status).toBe(ending === "complete" ? "complete" : "error");
      await vi.advanceTimersByTimeAsync(2500);
      expect(getMessageText(node)).toBe(visible);
      expect(
        mocks.syncState.mock.calls
          .map(([, value]) => value.update)
          .filter(
            (update) =>
              update.type === "part-delta" &&
              node.content.some(
                (part) => part.id === update.partId && part.type === "text"
              )
          )
          .map((update) => update.delta)
          .join("")
      ).toBe((deduplicate ? "" : tail) + "他拆开了信。");
    }
  );
});

describe("completed VCP response segments", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.clearAllMocks();
    mocks.settings.value.uiPreferences.splitVcpResponses = true;
    mocks.calculateTokens.mockImplementation(async (text: string) => ({
      count: text.length,
    }));
  });

  afterEach(() => {
    mocks.settings.value.uiPreferences.splitVcpResponses = false;
    mocks.calculateTokens.mockReset();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function createSession() {
    const first = nodes().createNode({
      role: "assistant",
      content: "",
      parentId: null,
      status: "waiting",
      metadata: { requestStartTime: 1000 },
    });
    return reactive<ChatSessionDetail>({
      id: "session",
      nodes: { [first.id]: first },
      rootNodeId: first.id,
      activeLeafId: first.id,
      updatedAt: new Date().toISOString(),
      history: [],
      historyIndex: -1,
    });
  }

  async function execute(session: ChatSessionDetail) {
    try {
      await singleNodeFixture({
        getSettings: () => mocks.settings.value as ChatSettings,
        sendRequest: mocks.sendRequest,
        ...responseFixture({ calculateTokens: mocks.calculateTokens }),
      }).execute({
        session,
        assistantNode: session.nodes[session.rootNodeId!],
        currentPathToUserNode: [],
        splitVcpResponses: true,
        agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
        executionAgent: { id: "agent" } as ChatAgent,
        effectiveUserProfile: null,
        abortController: new AbortController(),
      });
    } finally {
      for (const id of Object.keys(session.nodes))
        disposeStreamingMessageSource(id);
    }
  }

  it.each([false, true])(
    "closes each round and publishes throughput before HTTP completion (trailing usage=%s)",
    async (trailingUsage) => {
      const session = createSession();
      const replies: string[] = [];
      mocks.sendRequest.mockImplementation(
        async (options: LlmRequestOptions) => {
          for (let round = 0; round < 3; round++) {
            const start = 1000 + round * 10000;
            vi.setSystemTime(start + 100);
            options.onResponseChunk?.({
              responseId: "reused-model-id",
              reasoningContent: "thinking",
            });
            const node = session.nodes[session.activeLeafId];
            replies.push(node.id);
            expect(node.status).toBe("generating");
            vi.setSystemTime(start + 200);
            options.onResponseChunk?.({
              responseId: "reused-model-id",
              content: "answer",
            });
            const usage = {
              promptTokens: 10 + round,
              completionTokens: 20 + round,
              totalTokens: 30 + round * 2,
            };
            vi.setSystemTime(start + 1100);
            options.onResponseChunk?.({
              responseId: "reused-model-id",
              finishReason: "stop",
              ...(trailingUsage ? {} : { usage }),
            });
            expect(node.status).toBe("complete");
            expect(getMessageText(node)).toBe("answer");
            expect(node.metadata).toMatchObject({
              reasoningActive: false,
              requestStartTime: start,
              firstTokenTime: start + 100,
              requestEndTime: start + 1100,
            });
            if (trailingUsage) {
              vi.setSystemTime(start + 1200);
              options.onResponseChunk?.({
                responseId: "chatcmpl-VCP-reasoning-close-1",
                content: "</think>",
              });
              expect(node.status).toBe("complete");
              expect(getMessageText(node)).toBe("answer</think>");
              options.onResponseChunk?.({ usage });
            }
            expect(node.metadata).toMatchObject({
              usage,
              contentTokens: 20 + round,
              tokensPerSecond: 20 + round,
              requestEndTime: start + 1100,
            });
            if (round < 2) {
              vi.setSystemTime(start + 9000);
              options.onResponseChunk?.({
                responseId: `chatcmpl-vcp-${round + 1}`,
                content: "tool result",
              });
              options.onResponseChunk?.({
                responseId: `chatcmpl-VCP-separator-${round + 1}`,
                content: "\n",
              });
              expect(node.metadata?.requestEndTime).toBe(start + 1100);
              vi.setSystemTime(start + 10000);
              options.onResponseChunk?.({
                responseId: `chatcmpl-VCP-separator-next-${round + 1}`,
                content: "\n",
              });
            }
          }
          return { content: "merged response" };
        }
      );
      await execute(session);
      expect(replies).toHaveLength(3);
      expect(session.nodes[replies[1]].metadata).toMatchObject({
        requestStartTime: 11000,
        firstTokenTime: 11100,
        requestEndTime: 12100,
        contentTokens: 21,
        tokensPerSecond: 21,
      });
    }
  );

  it("estimates missing usage per completed round and lets late provider usage win", async () => {
    const session = createSession();
    const first = session.nodes[session.activeLeafId];
    let finishEstimate!: (value: { count: number }) => void;
    mocks.calculateTokens.mockImplementationOnce(
      () =>
        new Promise<{ count: number }>((resolve) => {
          finishEstimate = resolve;
        })
    );
    mocks.sendRequest.mockImplementation(async (options: LlmRequestOptions) => {
      vi.setSystemTime(1100);
      options.onResponseChunk?.({ content: "answer" });
      vi.setSystemTime(2100);
      options.onResponseChunk?.({ finishReason: "stop" });
      await vi.advanceTimersByTimeAsync(0);
      expect(first.status).toBe("complete");
      const usage = { promptTokens: 10, completionTokens: 40, totalTokens: 50 };
      options.onResponseChunk?.({ usage });
      await vi.advanceTimersByTimeAsync(0);
      finishEstimate({ count: 6 });
      await vi.advanceTimersByTimeAsync(0);
      expect(first.metadata).toMatchObject({
        usage,
        providerUsage: usage,
        contentTokens: 40,
        tokensPerSecond: 40,
        requestEndTime: 2100,
      });
      vi.setSystemTime(11000);
      options.onResponseChunk?.({
        responseId: "chatcmpl-vcp-1",
        content: "tool",
      });
      options.onResponseChunk?.({
        responseId: "chatcmpl-VCP-separator-1",
        content: "\n",
      });
      vi.setSystemTime(11100);
      options.onResponseChunk?.({ content: "next" });
      const next = session.nodes[session.activeLeafId];
      vi.setSystemTime(12100);
      options.onResponseChunk?.({ finishReason: "stop" });
      await vi.advanceTimersByTimeAsync(0);
      expect(next.metadata).toMatchObject({
        usage: {
          promptTokens: 11,
          completionTokens: 4,
          totalTokens: 15,
          isLocalEstimated: true,
        },
        estimatedUsage: { completionTokens: 4, isLocalEstimated: true },
        contentTokens: 4,
        tokensPerSecond: 4,
        requestStartTime: 11000,
        firstTokenTime: 11100,
        requestEndTime: 12100,
      });
      expect(next.metadata?.providerUsage).toBeUndefined();
      return { content: "merged response" };
    });
    await execute(session);
    expect(first.metadata?.providerUsage?.completionTokens).toBe(40);
  });
});
