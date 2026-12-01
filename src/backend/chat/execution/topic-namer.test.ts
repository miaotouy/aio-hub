// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createTopicNamer, type TopicNamingPorts } from "./topic-namer";
import { DEFAULT_SETTINGS } from "../../../shared/chat/default-settings";
import { TOPIC_TITLE_TOOL_NAME } from "../../../shared/chat/topic-naming-utils";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../shared/chat/session";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type {
  LlmProfile,
  ModelCapabilities,
} from "../../../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "../../../llm-apis/types";
import type { LlmTransport } from "@aiohub/llm-core";
import { executeOpenAiChat } from "../../../llm-apis/adapters/openai/chat-executor";
import { filterParametersByCapabilities } from "../../../llm-apis/request-builder";

function fixture(
  capabilities: ModelCapabilities = { toolUse: true },
  maxTokens = DEFAULT_SETTINGS.topicNaming.maxTokens
) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.topicNaming.modelIdentifier = "profile:model";
  settings.topicNaming.maxTokens = maxTokens;
  const node: ChatMessageNode = {
    id: "user",
    parentId: "root",
    childrenIds: [],
    role: "user",
    content: [{ id: "text", type: "text", text: "讨论标题生成" }],
    status: "complete",
    timestamp: "2026-12-01T00:00:00.000Z",
  };
  const session: ChatSessionDetail = {
    id: "session",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nodes: { user: node },
    rootNodeId: "root",
    activeLeafId: "user",
    history: [],
    historyIndex: -1,
  };
  const indices = new Map<string, ChatSessionIndex>();
  const details = new Map([[session.id, session]]);
  const sendRequest = vi.fn<TopicNamingPorts["sendRequest"]>();
  const updateSession = vi.fn<TopicNamingPorts["updateSession"]>();
  const reportError = vi.fn<TopicNamingPorts["reportError"]>();
  const namer = createTopicNamer({
    getSettings: () => settings,
    loadSettings: async () => {},
    loadProfiles: async () => {},
    getProfileById: () =>
      ({
        id: "profile",
        type: "openai",
        models: [{ id: "model", capabilities }],
      }) as LlmProfile,
    getThinkTagNames: () => [],
    getNodePath: () => [node],
    sendRequest,
    updateSession,
    reportError,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  return {
    sendRequest,
    updateSession,
    reportError,
    generate: () => namer.generateTopicName(session, indices, details),
  };
}

const toolReply = (title: string): LlmResponse => ({
  content: "",
  finishReason: "tool_calls",
  toolCalls: [
    {
      id: "title",
      type: "function",
      function: {
        name: TOPIC_TITLE_TOOL_NAME,
        arguments: JSON.stringify({ title }),
      },
    },
  ],
});

describe("topic title submission", () => {
  it("sends the title declaration through the production adapter and reads its tool-only response", async () => {
    const f = fixture();
    const profile = {
      id: "profile",
      type: "new-api",
      baseUrl: "https://fixture.invalid",
      models: [{ id: "model", capabilities: { toolUse: true } }],
    } as LlmProfile;
    const httpSend = vi.fn<LlmTransport["send"]>().mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: (async function* () {
        yield new TextEncoder().encode(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: toolReply("工具命名链路").toolCalls,
                },
                finish_reason: "tool_calls",
              },
            ],
          })
        );
      })(),
    });
    f.sendRequest.mockImplementation((options) =>
      executeOpenAiChat(
        profile,
        filterParametersByCapabilities(
          options,
          profile,
          profile.models[0]
        ) as LlmRequestOptions,
        { transport: { send: httpSend }, buildHeaders: () => ({}) }
      )
    );
    expect(await f.generate()).toBe("工具命名链路");
    expect(httpSend).toHaveBeenCalledOnce();
    expect(httpSend.mock.calls[0][0].body).toMatchObject({
      kind: "json",
      value: {
        tools: [
          { type: "function", function: { name: TOPIC_TITLE_TOOL_NAME } },
        ],
        tool_choice: {
          type: "function",
          function: { name: TOPIC_TITLE_TOOL_NAME },
        },
      },
    });
  });

  it("saves a tool-only title in one request", async () => {
    const f = fixture();
    f.sendRequest.mockResolvedValue(toolReply("会话标题生成"));
    expect(await f.generate()).toBe("会话标题生成");
    expect(f.sendRequest).toHaveBeenCalledOnce();
    expect(f.sendRequest.mock.calls[0][0].tools?.[0].function.name).toBe(
      TOPIC_TITLE_TOOL_NAME
    );
    expect(f.updateSession).toHaveBeenCalledWith(
      "session",
      { name: "会话标题生成" },
      expect.any(Map),
      expect.any(Map)
    );
  });

  it("allows a full default response budget and saves only the extracted title limit", async () => {
    const f = fixture();
    f.sendRequest.mockResolvedValue(toolReply("标题".repeat(40)));
    const title = await f.generate();
    expect(f.sendRequest.mock.calls[0][0].maxTokens).toBe(4096);
    expect(title).toBe(`${"标题".repeat(23)}标...`);
    expect(f.updateSession).toHaveBeenCalledWith(
      "session",
      { name: title },
      expect.any(Map),
      expect.any(Map)
    );
  });

  it("retries a truncated tool response with the reasoning reserve", async () => {
    const f = fixture(
      {
        toolUse: true,
        thinking: true,
        thinkingConfigType: "budget",
      },
      128
    );
    f.sendRequest
      .mockResolvedValueOnce({ content: "", finishReason: "length" })
      .mockResolvedValueOnce(toolReply("标题预算修复"));
    expect(await f.generate()).toBe("标题预算修复");
    expect(
      f.sendRequest.mock.calls.map(([request]) => request.maxTokens)
    ).toEqual([128, 4224]);
    expect(f.sendRequest.mock.calls[1][0].toolChoice).toEqual({
      type: "function",
      function: { name: TOPIC_TITLE_TOOL_NAME },
    });
  });

  it("falls back to JSON when the channel rejects tools", async () => {
    const f = fixture({ toolUse: true, jsonOutput: true });
    f.sendRequest
      .mockRejectedValueOnce(new Error("tools is not supported"))
      .mockResolvedValueOnce({ content: '{"title":"兼容渠道命名"}' });
    expect(await f.generate()).toBe("兼容渠道命名");
    const request = f.sendRequest.mock.calls[1][0];
    expect(request.tools).toBeUndefined();
    expect(request.responseFormat?.type).toBe("json_object");
  });

  it("keeps text naming for models without tool capability", async () => {
    const f = fixture({});
    f.sendRequest.mockResolvedValue({ content: "普通文本标题" });
    expect(await f.generate()).toBe("普通文本标题");
    expect(f.sendRequest.mock.calls[0][0].tools).toBeUndefined();
  });

  it("does not retry an unrelated request error as a tool compatibility failure", async () => {
    const f = fixture();
    const error = new Error("HTTP 401 Unauthorized");
    f.sendRequest.mockRejectedValue(error);
    expect(await f.generate()).toBeNull();
    expect(f.sendRequest).toHaveBeenCalledOnce();
    expect(f.reportError).toHaveBeenCalledWith(error, "session");
    expect(f.updateSession).not.toHaveBeenCalled();
  });
});
