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
import { callOpenAiChatApi } from "../chat";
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

import { fetchWithTimeout, ensureResponseOk } from "@/llm-apis/common";

describe("OpenAI Adapter - Chat", () => {
  const mockProfile: LlmProfile = {
    id: "test-profile",
    name: "Test Profile",
    baseUrl: "https://api.openai.com/v1",
    apiKeys: ["test-key"],
    type: "openai",
    enabled: true,
    models: [
      {
        id: "gemini-3.1-pro-preview",
        name: "Gemini 3.1 Pro",
        provider: "google",
        apiFamily: "gemini",
      },
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        provider: "google",
        apiFamily: "gemini",
      },
      {
        id: "qwen-plus",
        name: "Qwen Plus",
        provider: "qwen",
        apiFamily: "qwen",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([true, false])(
    "forwards the DeepSeek Beta preference into the shared adapter: %s",
    async (deepseekBeta) => {
      vi.mocked(fetchWithTimeout).mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            { message: { content: "continued" }, finish_reason: "stop" },
          ],
        }),
      } as Response);
      await callOpenAiChatApi(
        {
          ...mockProfile,
          type: "deepseek",
          baseUrl: "https://api.deepseek.com",
          options: { deepseekBeta },
        },
        {
          profileId: mockProfile.id,
          modelId: "deepseek-flash",
          messages: [
            { role: "user", content: "Continue" },
            { role: "assistant", content: "Start", prefix: true },
          ],
        }
      );
      expect(vi.mocked(fetchWithTimeout).mock.calls[0][0]).toBe(
        deepseekBeta
          ? "https://api.deepseek.com/beta/chat/completions"
          : "https://api.deepseek.com/v1/chat/completions"
      );
    }
  );

  it("should correctly build a simple text request", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-4",
      messages: [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "Hello!" },
      ],
      temperature: 1,
      maxTokens: 100,
    };

    // Mock successful response
    const mockResponse = {
      ok: true,
      json: async () => ({
        id: "chatcmpl-123",
        object: "chat.completion",
        created: 1677652288,
        model: "gpt-4",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "Hello! How can I help you today?",
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 10,
          total_tokens: 30,
        },
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    const result = await callOpenAiChatApi(mockProfile, options);

    // Verify fetch call
    expect(fetchWithTimeout).toHaveBeenCalled();
    const [url, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];

    expect(url).toContain("chat/completions");

    const body = JSON.parse(fetchOptions.body);
    expect(body.model).toBe("gpt-4");
    expect(body.temperature).toBe(1);
    expect(body.max_tokens).toBe(100);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]).toEqual({
      role: "system",
      content: "You are a helpful assistant.",
    });
    expect(body.messages[1]).toEqual({ role: "user", content: "Hello!" });

    // Verify result
    expect(result.content).toBe("Hello! How can I help you today?");
    expect(result.usage?.totalTokens).toBe(30);
  });

  it("should preserve assistant tool calls and role tool continuations", async () => {
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done." }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, {
      profileId: mockProfile.id,
      modelId: "gpt-4",
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              toolUseId: "call_weather_1",
              toolName: "get_weather",
              toolInput: { city: "Shanghai" },
            },
          ],
        },
        {
          role: "tool",
          toolCallId: "call_weather_1",
          content: '{"temperature":28}',
        },
      ],
    });

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    expect(JSON.parse(fetchOptions.body).messages).toEqual([
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_weather_1",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"city":"Shanghai"}',
            },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_weather_1",
        content: '{"temperature":28}',
      },
    ]);
  });

  it("should map shared response metadata back to the desktop facade", async () => {
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        system_fingerprint: "fp-1",
        service_tier: "priority",
        choices: [
          {
            message: {
              content: "Done",
              annotations: [
                {
                  type: "url_citation",
                  url_citation: {
                    start_index: 0,
                    end_index: 4,
                    url: "https://example.com",
                    title: "Example",
                  },
                },
              ],
              audio: {
                id: "audio-1",
                data: "audio-data",
                transcript: "Done",
                expires_at: 123,
              },
            },
            finish_reason: "stop",
            logprobs: { content: [], refusal: null },
          },
        ],
      }),
    });

    const result = await callOpenAiChatApi(mockProfile, {
      profileId: "test-profile",
      modelId: "gpt-4",
      messages: [{ role: "user", content: "Hello" }],
    });

    expect(result).toEqual(
      expect.objectContaining({
        content: "Done",
        systemFingerprint: "fp-1",
        serviceTier: "priority",
        logprobs: { content: [], refusal: null },
        annotations: [
          {
            type: "url_citation",
            urlCitation: {
              startIndex: 0,
              endIndex: 4,
              url: "https://example.com",
              title: "Example",
            },
          },
        ],
        audio: {
          id: "audio-1",
          data: "audio-data",
          transcript: "Done",
          expiresAt: 123,
        },
      })
    );
    expect(result.isStream).toBeUndefined();
  });

  it("should preserve advanced wire parameters through the shared body builder", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-5",
      requestId: "request-1",
      messages: [{ role: "user", content: "Hello" }],
      topP: 0.8,
      frequencyPenalty: 0.1,
      presencePenalty: 0.2,
      repetitionPenalty: 1.1,
      stop: ["END"],
      seed: 7,
      reasoningEffort: "low",
      responseFormat: { type: "json_object" },
      metadata: { purpose: "test" },
      webSearchEnabled: true,
      thinkingEnabled: true,
      thinkingBudget: 512,
      extraBody: { route: "fast" },
    };
    (options as any).vendor_extension = { enabled: true };
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    expect(JSON.parse(fetchOptions.body)).toEqual({
      model: "gpt-5",
      messages: [{ role: "user", content: "Hello" }],
      frequency_penalty: 0.1,
      presence_penalty: 0.2,
      repetition_penalty: 1.1,
      stop: ["END"],
      seed: 7,
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      metadata: { purpose: "test" },
      web_search_options: { search_context_size: "medium" },
      thinking: { type: "enabled", budget_tokens: 512 },
      requestId: "request-1",
      extra_body: { route: "fast" },
      vendor_extension: { enabled: true },
    });
  });

  it("should handle multimodal content (images)", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-4-vision",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is in this image?" },
            { type: "image", imageBase64: "base64data" },
          ],
        },
      ],
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [
          { message: { content: "It's a cat." }, finish_reason: "stop" },
        ],
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);

    expect(body.messages[0].content).toHaveLength(2);
    expect(body.messages[0].content[0]).toEqual({
      type: "text",
      text: "What is in this image?",
    });
    expect(body.messages[0].content[1].type).toBe("image_url");
    expect(body.messages[0].content[1].image_url.url).toContain(
      "data:image/png;base64,base64data"
    );
  });

  it("should handle reasoning content from models like DeepSeek", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "deepseek-reasoner",
      messages: [{ role: "user", content: "Solve 1+1" }],
    };

    const mockResponse = {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: "The answer is 2.",
              reasoning_content: "I need to add 1 and 1. 1+1=2.",
            },
            finish_reason: "stop",
          },
        ],
      }),
    };
    (fetchWithTimeout as any).mockResolvedValue(mockResponse);

    const result = await callOpenAiChatApi(mockProfile, options);

    expect(result.content).toBe("The answer is 2.");
    expect(result.reasoningContent).toBe("I need to add 1 and 1. 1+1=2.");
    expect(result.reasoningArtifacts?.[0]).toMatchObject({
      provider: "deepseek",
      kind: "reasoning_content",
      replayPolicy: "never",
      visibleText: "I need to add 1 and 1. 1+1=2.",
    });
  });

  it("should not replay DeepSeek reasoning_content from display-only reasoningContent", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "deepseek-reasoner",
      messages: [
        {
          role: "assistant",
          content: "The answer is 2.",
          reasoningContent: "Display-only thought.",
        },
        { role: "user", content: "Continue." },
      ],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done." }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.messages[0]).toEqual({
      role: "assistant",
      content: "The answer is 2.",
    });
  });

  it.each([true, false])(
    "replays DeepSeek reasoning from the same target only when tools are sent (%s)",
    async (withTools) => {
      const options: LlmRequestOptions = {
        profileId: "test-profile",
        modelId: "deepseek-reasoner",
        messages: [
          {
            role: "assistant",
            content: "Previous answer without tool calls.",
            reasoningArtifacts: [
              {
                provider: "deepseek",
                kind: "reasoning_content",
                replayPolicy: "never",
                payload: { reasoning_content: "First answer's thought." },
              },
            ],
          },
          {
            role: "assistant",
            content: "Answer from a different channel.",
            reasoningArtifacts: [
              {
                provider: "deepseek",
                kind: "reasoning_content",
                replayPolicy: "never",
                channelTarget: {
                  profileId: "other-profile",
                  modelId: "deepseek-reasoner",
                },
                payload: { reasoning_content: "Foreign thought." },
              },
            ],
          },
          { role: "user", content: "Continue." },
        ],
        ...(withTools && {
          tools: [{ type: "function", function: { name: "lookup" } }],
        }),
      };

      (fetchWithTimeout as any).mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "Done." }, finish_reason: "stop" }],
        }),
      });

      await callOpenAiChatApi(mockProfile, options);

      const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
      const body = JSON.parse(fetchOptions.body);
      expect(body.messages[0].reasoning_content).toBe(
        withTools ? "First answer's thought." : undefined
      );
      expect(body.messages[1]).not.toHaveProperty("reasoning_content");
    }
  );

  it("should extract generated images from OpenAI-compatible data responses", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-image-2-hq",
      messages: [{ role: "user", content: "Generate an image" }],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: "Done",
            },
            finish_reason: "stop",
          },
        ],
        data: [
          {
            b64_json: "aW1hZ2UtYnl0ZXM=",
            revised_prompt: "A refined image prompt",
          },
        ],
      }),
    });

    const result = await callOpenAiChatApi(mockProfile, options);

    expect(result.images).toEqual([
      {
        b64_json: "aW1hZ2UtYnl0ZXM=",
        revisedPrompt: "A refined image prompt",
      },
    ]);
    expect(result.revisedPrompt).toBe("A refined image prompt");
  });

  it("should extract generated images from Responses-style output on chat-compatible responses", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-5.5-image-2-hq",
      messages: [{ role: "user", content: "Generate an image" }],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: "Done",
            },
            finish_reason: "stop",
          },
        ],
        output: [
          {
            id: "ig_123",
            type: "image_generation_call",
            status: "completed",
            result: "cmVzcG9uc2VzLWltYWdl",
            revised_prompt: "A responses-style refined prompt",
          },
        ],
      }),
    });

    const result = await callOpenAiChatApi(mockProfile, options);

    expect(result.images).toEqual([
      {
        b64_json: "cmVzcG9uc2VzLWltYWdl",
        revisedPrompt: "A responses-style refined prompt",
      },
    ]);
    expect(result.revisedPrompt).toBe("A responses-style refined prompt");
  });

  it("should extract generated images from image tool call arguments", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-5.5-image-2-hq",
      messages: [{ role: "user", content: "Generate an image" }],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call_123",
                  type: "function",
                  function: {
                    name: "image_generation",
                    arguments: JSON.stringify({
                      result: "dG9vbC1pbWFnZQ==",
                      revised_prompt: "A tool-call refined prompt",
                    }),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
    });

    const result = await callOpenAiChatApi(mockProfile, options);

    expect(result.images).toEqual([
      {
        b64_json: "dG9vbC1pbWFnZQ==",
        revisedPrompt: "A tool-call refined prompt",
      },
    ]);
    expect(result.revisedPrompt).toBe("A tool-call refined prompt");
  });

  it("should extract generated images from markdown content", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-image-2-hq",
      messages: [{ role: "user", content: "Generate an image" }],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: "![result](https://example.com/image.png)",
            },
            finish_reason: "stop",
          },
        ],
      }),
    });

    const result = await callOpenAiChatApi(mockProfile, options);

    expect(result.images).toEqual([
      {
        url: "https://example.com/image.png",
        revisedPrompt: undefined,
      },
    ]);
  });

  it("forwards GPT-6 Astra effort from its persisted API family", async () => {
    const profile: LlmProfile = {
      ...mockProfile,
      type: "openai-compatible",
      models: [
        {
          id: "gpt-6-astra",
          name: "GPT-6 Astra",
          provider: "gateway",
          apiFamily: "openai",
        },
      ],
    };
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      }),
    });
    await callOpenAiChatApi(profile, {
      profileId: profile.id,
      modelId: "gpt-6-astra",
      messages: [{ role: "user", content: "Think carefully." }],
      reasoningEffort: "max",
    });
    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    expect(JSON.parse(fetchOptions.body)).toEqual({
      model: "gpt-6-astra",
      messages: [{ role: "user", content: "Think carefully." }],
      reasoning_effort: "max",
    });
  });

  it("should send reasoning_effort for OpenAI-family models", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-5",
      messages: [{ role: "user", content: "Think briefly" }],
      reasoningEffort: "low",
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.reasoning_effort).toBe("low");
  });

  it("should map Gemini 3 thinking level and summaries to NewAPI extra_body", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gemini-3.1-pro-preview",
      messages: [{ role: "user", content: "Think carefully" }],
      reasoningEffort: "high",
      includeThoughts: true,
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: "Done",
              reasoning_content: "Gemini thought summary",
            },
            finish_reason: "stop",
          },
        ],
      }),
    });

    const result = await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.extra_body).toEqual({
      google: {
        thinking_config: {
          thinking_level: "high",
          include_thoughts: true,
        },
      },
    });
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.thinking).toBeUndefined();
    expect(result.reasoningContent).toBe("Gemini thought summary");
  });

  it("should map Gemini 2.5 thinking budgets for OpenAI-compatible profiles", async () => {
    const profile: LlmProfile = {
      ...mockProfile,
      type: "openai-compatible",
      baseUrl: "https://newapi.example/v1",
    };
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gemini-2.5-pro",
      messages: [{ role: "user", content: "Think carefully" }],
      thinkingEnabled: true,
      thinkingBudget: 4096,
      includeThoughts: true,
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(profile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.extra_body.google.thinking_config).toEqual({
      thinking_budget: 4096,
      include_thoughts: true,
    });
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.thinking).toBeUndefined();
  });

  it("should let explicit Gemini extra_body values override generated values", async () => {
    const options = {
      profileId: "test-profile",
      modelId: "gemini-3.1-pro-preview",
      messages: [{ role: "user", content: "Think carefully" }],
      reasoningEffort: "high",
      includeThoughts: true,
      extra_body: {
        google: {
          safety_settings: [{ category: "test" }],
          thinking_config: {
            thinking_level: "low",
            include_thoughts: false,
          },
        },
        provider_option: true,
      },
    } as LlmRequestOptions;

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.extra_body).toEqual({
      google: {
        safety_settings: [{ category: "test" }],
        thinking_config: {
          thinking_level: "low",
          include_thoughts: false,
        },
      },
      provider_option: true,
    });
  });

  it("should send reasoning_effort for supported models behind OpenAI-compatible endpoints", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "Name this topic" }],
      reasoningEffort: "low",
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "DeepSeek" }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.reasoning_effort).toBe("low");
  });

  it("should not send reasoning_effort for unsupported models behind OpenAI-compatible endpoints", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "qwen-plus",
      messages: [{ role: "user", content: "Name this topic" }],
      reasoningEffort: "low",
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: "Qwen" }, finish_reason: "stop" }],
      }),
    });

    await callOpenAiChatApi(mockProfile, options);

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.reasoning_effort).toBeUndefined();
  });

  it("should preserve shared stream deltas, usage, finish reason and tool calls", async () => {
    const textChunks: string[] = [];
    const reasoningChunks: string[] = [];
    const fixture = [
      'data: {"choices":[{"delta":{"reasoning_content":"think"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"done","tool_calls":[{"index":0,"id":"call-1","function":{"name":"look","arguments":"{\\"q\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"up","arguments":"\\"aio\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":3,"total_tokens":8}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    const response = new Response(fixture, {
      headers: { "Content-Type": "text/event-stream" },
    });
    (fetchWithTimeout as any).mockResolvedValue(response);

    const result = await callOpenAiChatApi(mockProfile, {
      profileId: "test-profile",
      modelId: "deepseek-reasoner",
      messages: [{ role: "user", content: "Solve" }],
      stream: true,
      onStream: (chunk) => textChunks.push(chunk),
      onReasoningStream: (chunk) => reasoningChunks.push(chunk),
    });

    expect(textChunks).toEqual(["done"]);
    expect(reasoningChunks).toEqual(["think"]);
    expect(result).toEqual(
      expect.objectContaining({
        content: "done",
        reasoningContent: "think",
        finishReason: "tool_calls",
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: {
            prompt_tokens: 5,
            completion_tokens: 3,
            total_tokens: 8,
          },
          promptTokens: 5,
          completionTokens: 3,
          totalTokens: 8,
        },
        toolCalls: [
          {
            id: "call-1",
            previewIndex: 0,
            type: "function",
            function: { name: "lookup", arguments: '{"q":"aio"}' },
          },
        ],
        isStream: true,
      })
    );
    expect(result.reasoningArtifacts?.[0]).toMatchObject({
      provider: "deepseek",
      kind: "reasoning_content",
    });
  });

  it("should handle API errors", async () => {
    const options: LlmRequestOptions = {
      profileId: "test-profile",
      modelId: "gpt-4",
      messages: [{ role: "user", content: "Hi" }],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
    });
    (ensureResponseOk as any).mockImplementation(async (res: any) => {
      if (!res.ok) throw new Error("API Error");
    });

    await expect(callOpenAiChatApi(mockProfile, options)).rejects.toThrow(
      "API Error"
    );
  });
  it.each([undefined, true, false])(
    "requests usage by default and respects includeUsage=%s",
    async (includeUsage) => {
      vi.mocked(fetchWithTimeout).mockResolvedValue(
        new Response("data: [DONE]\n\n", {
          headers: { "Content-Type": "text/event-stream" },
        })
      );
      await callOpenAiChatApi(mockProfile, {
        profileId: "test-profile",
        modelId: "gpt-4",
        messages: [],
        stream: true,
        streamOptions:
          includeUsage === undefined ? undefined : { includeUsage },
        onStream: () => {},
      });
      const body = JSON.parse(
        vi.mocked(fetchWithTimeout).mock.calls[0][1]!.body as string
      );
      expect(body.stream_options).toEqual({
        include_usage: includeUsage ?? true,
      });
    }
  );

  it("requests streaming usage and forwards intermediate response chunks to the caller", async () => {
    const onResponseChunk = vi.fn();
    const wire = [
      'data: {"id":"r1","choices":[{"delta":{"content":"first"},"finish_reason":"stop"}]}\n\n',
      'data: {"id":"r1","choices":[],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}\n\n',
      'data: {"id":"r2","choices":[{"delta":{"content":"second"},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    (fetchWithTimeout as any).mockResolvedValue(
      new Response(wire.join(""), {
        headers: { "Content-Type": "text/event-stream" },
      })
    );
    const response = await callOpenAiChatApi(mockProfile, {
      profileId: "test-profile",
      modelId: "gpt-4",
      messages: [],
      stream: true,
      streamOptions: { includeUsage: true },
      onResponseChunk,
    });
    const body = JSON.parse((fetchWithTimeout as any).mock.calls[0][1].body);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(
      onResponseChunk.mock.calls.map(([chunk]) => [
        chunk.responseId,
        chunk.finishReason,
        chunk.usage?.totalTokens,
      ])
    ).toEqual([
      ["r1", "stop", undefined],
      ["r1", undefined, 5],
      ["r2", "stop", undefined],
    ]);
    expect(response.content).toBe("firstsecond");
  });
});
