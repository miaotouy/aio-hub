// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { callClaudeChatApi } from "../chat";
import type { LlmProfile } from "@/types/llm-profiles";
import type { LlmRequestOptions } from "@/llm-apis/common";

// Mock common functions
vi.mock("@/llm-apis/common", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    fetchWithTimeout: vi.fn(),
    ensureResponseOk: vi.fn(),
  };
});

// Mock serialization to avoid Worker error
vi.mock("@/utils/serialization", () => ({
  asyncJsonStringify: vi.fn(async (obj) => JSON.stringify(obj)),
}));

// Mock Tauri core to avoid invoke error in logger
vi.mock("@/platform/native/core", () => ({
  invoke: vi.fn(),
}));

import { fetchWithTimeout } from "@/llm-apis/common";

describe("Anthropic Adapter - Chat", () => {
  const mockProfile: LlmProfile = {
    id: "test-profile-claude",
    name: "Claude Profile",
    baseUrl: "https://api.anthropic.com",
    apiKeys: ["claude-test-key"],
    type: "claude",
    enabled: true,
    models: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should correctly build a request with system message", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile-claude",
      modelId: "claude-3-5-sonnet-20241022",
      messages: [
        { role: "system", content: "You are a coding expert." },
        { role: "user", content: "Write a test." },
      ],
      temperature: 0.5,
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        id: "msg_123",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "Here is your test." }],
        model: "claude-3-5-sonnet-20241022",
        stop_reason: "end_turn",
        usage: { input_tokens: 15, output_tokens: 10 },
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    const result = await callClaudeChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);

    expect(body.model).toBe("claude-3-5-sonnet-20241022");
    expect(body.system).toBe("You are a coding expert.");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]).toEqual({
      role: "user",
      content: "Write a test.",
    });
    expect(body.temperature).toBe(0.5);

    expect(result.content).toBe("Here is your test.");
    expect(result.usage?.totalTokens).toBe(25);
  });

  it("forwards Opus 5.5 effort into the adaptive Messages request", async () => {
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          id: "msg-opus",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "Done." }],
          stop_reason: "end_turn",
        }),
    });
    await callClaudeChatApi(mockProfile, {
      profileId: mockProfile.id,
      modelId: "claude-opus-5-5",
      messages: [{ role: "user", content: "Solve this." }],
      reasoningEffort: "xhigh",
    });
    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    expect(JSON.parse(fetchOptions.body)).toMatchObject({
      thinking: { type: "adaptive" },
      output_config: { effort: "xhigh" },
    });
  });

  it("should handle multimodal content (images and documents)", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile-claude",
      modelId: "claude-3-5-sonnet",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Analyze this image and PDF." },
            { type: "image", imageBase64: "img_data" },
            {
              type: "document",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: "pdf_data",
              },
            },
          ],
        },
      ],
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        content: [{ type: "text", text: "Analysis result." }],
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    await callClaudeChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);

    expect(body.messages[0].content).toHaveLength(3);
    expect(body.messages[0].content[0]).toEqual({
      type: "text",
      text: "Analyze this image and PDF.",
    });
    expect(body.messages[0].content[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "img_data" },
    });
    expect(body.messages[0].content[2]).toEqual({
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: "pdf_data",
      },
    });
  });

  it("round trips signed and redacted thinking and keeps a turn system separate from the fixed prefix", async () => {
    const blocks = [
      { type: "thinking", thinking: "plan", signature: "signed+==" },
      { type: "redacted_thinking", data: "opaque" },
      { type: "text", text: "answer" },
    ];
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({ content: blocks, stop_reason: "end_turn" }),
    });
    const common = { profileId: mockProfile.id, modelId: "claude-opus-5-5" };
    const result = await callClaudeChatApi(mockProfile, {
      ...common,
      messages: [{ role: "user", content: "first" }],
    });
    const observe = vi.fn();
    await callClaudeChatApi(mockProfile, {
      ...common,
      transportObserver: { onRequest: observe },
      messages: [
        { role: "system", content: "fixed", sourceKeys: ["fixed"] },
        { role: "user", content: "first", sourceKeys: ["first"] },
        {
          role: "assistant",
          content: result.content,
          reasoningContent: result.reasoningContent,
          reasoningArtifacts: result.reasoningArtifacts,
          sourceKeys: ["reply"],
        },
        { role: "user", content: "next", sourceKeys: ["next"] },
        {
          role: "system",
          content: "memory",
          turnScopedSystem: true,
          sourceKeys: ["memory"],
        },
        {
          role: "system",
          content: "clock",
          turnScopedSystem: true,
          sourceKeys: ["clock"],
        },
      ],
    });
    const body = JSON.parse((fetchWithTimeout as any).mock.calls[1][1].body);
    expect(body.system).toBe("fixed");
    expect(body.messages).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: blocks },
      { role: "user", content: "next" },
      { role: "system", content: "memory\n\nclock" },
    ]);
    expect(observe.mock.calls[0][0].request.sourceMap).toEqual({
      messages: [["first"], ["reply"], ["next"], ["memory", "clock"]],
      system: ["fixed"],
      complete: true,
    });
  });

  it.each([
    ["claude-sonnet-5", false],
    ["claude-opus-5-5", true],
  ] as const)(
    "uses the compatible system field for %s (VCP: %s)",
    async (modelId, vcpRequest) => {
      (fetchWithTimeout as any).mockResolvedValue({
        ok: true,
        json: async () => ({ content: [{ type: "text", text: "ok" }] }),
      });
      await callClaudeChatApi(mockProfile, {
        profileId: mockProfile.id,
        modelId,
        vcpRequest,
        messages: [
          { role: "user", content: "q" },
          { role: "system", content: "memory", turnScopedSystem: true },
        ],
      });
      expect(
        JSON.parse((fetchWithTimeout as any).mock.calls[0][1].body)
      ).toMatchObject({
        system: "memory",
        messages: [{ role: "user", content: "q" }],
      });
    }
  );

  it("should handle thinking mode", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile-claude",
      modelId: "claude-3-7-sonnet",
      messages: [{ role: "user", content: "Think deep." }],
      thinkingEnabled: true,
      thinkingBudget: 2000,
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        content: [{ type: "text", text: "Result after thinking." }],
        usage: { input_tokens: 10, output_tokens: 20 },
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    await callClaudeChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);

    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2000 });
    expect(body.temperature).toBeUndefined(); // Thinking mode usually disables temperature
    expect(fetchOptions.headers["anthropic-beta"]).toContain(
      "thinking-2025-12-05"
    );
  });

  it("should handle tool calls in response", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile-claude",
      modelId: "claude-3-5-sonnet",
      messages: [{ role: "user", content: "What's the weather?" }],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            parameters: {
              type: "object",
              properties: { location: { type: "string" } },
            },
          },
        },
      ],
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        content: [
          { type: "text", text: "Let me check." },
          {
            type: "tool_use",
            id: "tool_1",
            name: "get_weather",
            input: { location: "London" },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 50, output_tokens: 20 },
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    const result = await callClaudeChatApi(mockProfile, options);

    expect(result.content).toBe("Let me check.");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls![0]).toEqual({
      id: "tool_1",
      type: "function",
      function: { name: "get_weather", arguments: '{"location":"London"}' },
    });
    expect(result.finishReason).toBe("tool_use");
  });

  it("should keep thinking and text stream callbacks separate", async () => {
    const fixture = [
      'data: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Think."}}\r\n\r\n',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Done."}}\n\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":3}}\n\n',
      'data: {"type":"message_stop"}\n\n',
    ].join("");
    (fetchWithTimeout as any).mockResolvedValue(
      new Response(fixture, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })
    );
    const onStream = vi.fn();
    const onReasoningStream = vi.fn();

    const result = await callClaudeChatApi(mockProfile, {
      profileId: mockProfile.id,
      modelId: "claude-sonnet-4-5",
      messages: [{ role: "user", content: "Think." }],
      stream: true,
      onStream,
      onReasoningStream,
    });

    expect(onStream).toHaveBeenCalledWith("Done.");
    expect(onReasoningStream).toHaveBeenCalledWith("Think.");
    expect(result).toEqual(
      expect.objectContaining({
        content: "Done.",
        reasoningContent: "Think.",
        finishReason: "end_turn",
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: { input_tokens: 5, output_tokens: 3 },
          promptTokens: 5,
          completionTokens: 3,
          totalTokens: 8,
        },
        isStream: true,
      })
    );
  });
});
