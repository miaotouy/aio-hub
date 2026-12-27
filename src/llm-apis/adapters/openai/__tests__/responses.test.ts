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
import { callOpenAiResponsesApi } from "../responses";
import { extractOpenAiResponsesReasoningArtifacts } from "../reasoning-artifacts";
import type { LlmProfile } from "@/types/llm-profiles";
import type { LlmRequestOptions } from "@/llm-apis/common";

vi.mock("@/llm-apis/common", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    fetchWithTimeout: vi.fn(),
    ensureResponseOk: vi.fn(),
  };
});

vi.mock("@/utils/serialization", () => ({
  asyncJsonStringify: vi.fn(async (obj) => JSON.stringify(obj)),
}));

vi.mock("@/platform/native/core", () => ({
  invoke: vi.fn(),
}));

import { fetchWithTimeout } from "@/llm-apis/common";

describe("OpenAI Adapter - Responses", () => {
  const mockProfile: LlmProfile = {
    id: "responses-profile",
    name: "Responses Profile",
    baseUrl: "https://api.openai.com/v1",
    apiKeys: ["test-key"],
    type: "openai-responses",
    enabled: true,
    models: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });
  it.each([false, true])(
    "preserves VCP system message positions (VCP route: %s)",
    async (vcpRequest) => {
      (fetchWithTimeout as any).mockResolvedValue({
        ok: true,
        json: async () => ({ id: "resp", status: "completed", output: [] }),
      });
      await callOpenAiResponsesApi(mockProfile, {
        profileId: mockProfile.id,
        modelId: "gpt-5",
        vcpRequest,
        messages: [
          { role: "system", content: "character" },
          { role: "user", content: "question" },
          { role: "system", content: "[系统通知]memory[系统通知结束]" },
        ],
      });
      const body = JSON.parse((fetchWithTimeout as any).mock.calls[0][1].body);
      if (vcpRequest) {
        expect(body.input.map((message: any) => message.role)).toEqual([
          "system",
          "user",
          "system",
        ]);
        expect(body.input[2].content).toBe("[系统通知]memory[系统通知结束]");
        expect(body.instructions).toBeUndefined();
      } else {
        expect(body.instructions).toBe(
          "character\n\n[系统通知]memory[系统通知结束]"
        );
        expect(body.input).toBe("question");
      }
    }
  );

  it.each(["native", "custom", "vcp", "user", "middle"])(
    "keeps GPT-6.2+ history stable and attributes the turn instruction (%s)",
    async (mode) => {
      (fetchWithTimeout as any).mockResolvedValue({
        ok: true,
        json: async () => ({ status: "completed", output: [] }),
      });
      const observe = vi.fn();
      await callOpenAiResponsesApi(mockProfile, {
        profileId: mockProfile.id,
        modelId: "gpt-6.3-astra",
        vcpRequest: mode === "vcp",
        ...(mode === "custom" && { extraBody: { instructions: "custom" } }),
        transportObserver: { onRequest: observe },
        messages: [
          { role: "system", content: "fixed", sourceKeys: ["fixed"] },
          { role: "user", content: "question", sourceKeys: ["question"] },
          {
            role: mode === "user" ? "user" : "system",
            content: [{ type: "text", text: "memory" }],
            turnScopedSystem: true,
            sourceKeys: ["memory"],
          },
          ...(mode === "middle"
            ? [
                {
                  role: "user" as const,
                  content: "after",
                  sourceKeys: ["after"],
                },
              ]
            : []),
        ],
      });
      const body = JSON.parse((fetchWithTimeout as any).mock.calls[0][1].body);
      expect(body.input.slice(0, 2)).toEqual([
        { role: "system", content: "fixed" },
        { role: "user", content: "question" },
      ]);
      if (mode === "native") {
        expect(body.input).toHaveLength(2);
        expect(body.instructions).toBe("memory");
        expect(observe.mock.calls[0][0].request.sourceMap).toEqual({
          messages: [["fixed"], ["question"]],
          system: ["memory"],
          complete: true,
        });
      } else {
        expect(body.instructions).toBe(
          mode === "custom" ? "custom" : undefined
        );
        expect(body.input[2]).toEqual({
          role: mode === "user" ? "user" : "system",
          content: [{ type: "input_text", text: "memory" }],
        });
      }
    }
  );

  it("projects a whole text suffix in order and attributes both preset messages", async () => {
    vi.mocked(fetchWithTimeout).mockResolvedValue(
      new Response(JSON.stringify({ status: "completed", output: [] }))
    );
    const observe = vi.fn();
    await callOpenAiResponsesApi(mockProfile, {
      profileId: mockProfile.id,
      modelId: "gpt-6.2-sol",
      transportObserver: { onRequest: observe },
      messages: [
        { role: "system", content: "fixed", sourceKeys: ["identity"] },
        { role: "user", content: "question", sourceKeys: ["q"] },
        {
          role: "system",
          content: "first",
          turnScopedSystem: true,
          sourceKeys: ["clock"],
        },
        {
          role: "system",
          content: [{ type: "text", text: "second" }],
          turnScopedSystem: true,
          sourceKeys: ["status"],
        },
      ],
    });
    const wire = observe.mock.calls[0][0].request;
    expect(wire.body.value.instructions).toBe("first\n\nsecond");
    expect(wire.sourceMap).toEqual({
      messages: [["identity"], ["q"]],
      system: ["clock", "status"],
      complete: true,
    });
  });

  it.each([64, 1024 * 1024])(
    "preserves the image MIME type for a %i-character reference image",
    async (length) => {
      const imageBase64 = "iVBORw0KGgo".padEnd(length, "A");
      (fetchWithTimeout as any).mockResolvedValue({
        ok: true,
        json: async () => ({
          id: "resp_image",
          status: "completed",
          output: [],
        }),
      });

      await callOpenAiResponsesApi(mockProfile, {
        profileId: mockProfile.id,
        modelId: "gpt-5",
        messages: [{ role: "user", content: [{ type: "image", imageBase64 }] }],
      });

      const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
      const body = JSON.parse(fetchOptions.body);
      const part = body.input[0].content[0];
      const prefix = "data:image/png;base64,";
      expect(part.type).toBe("input_image");
      expect(typeof part.image_url).toBe("string");
      expect(part.image_url.slice(0, prefix.length)).toBe(prefix);
      expect(part.image_url.slice(prefix.length) === imageBase64).toBe(true);
    }
  );

  it("stores response.output items as replay artifacts", async () => {
    const output = [
      {
        id: "rs_1",
        type: "reasoning",
        encrypted_content: "encrypted-state",
      },
      {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Done." }],
      },
    ];

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "resp_1",
        status: "completed",
        input_transformations: [
          {
            type: "reasoning",
            action: "removed",
            reason: "prefix_mismatch",
            id: "rs_old",
          },
          {
            type: "reasoning",
            action: "removed",
            reason: "prefix_mismatch",
            id: "rs_old2",
          },
          {
            type: "reasoning",
            action: "removed",
            reason: "unknown-private-value",
          },
          { type: "message", action: "removed", reason: "prefix_mismatch" },
        ],
        output,
      }),
    });

    const result = await callOpenAiResponsesApi(mockProfile, {
      profileId: "responses-profile",
      modelId: "gpt-5",
      messages: [{ role: "user", content: "Think." }],
    });

    expect(result.content).toBe("Done.");
    expect(result.reasoningRemovals).toEqual({ prefix_mismatch: 2, other: 1 });
    expect(result.reasoningRemovalItems).toEqual([
      { id: "rs_old", reason: "prefix_mismatch" },
      { id: "rs_old2", reason: "prefix_mismatch" },
    ]);
    expect(result.reasoningArtifacts).toHaveLength(2);
    expect((result.reasoningArtifacts![0].payload as any).item).toEqual(
      output[0]
    );
    expect((result.reasoningArtifacts![1].payload as any).item).toEqual(
      output[1]
    );
  });

  it("replays stored output items in the next request with full replay enabled", async () => {
    const reasoningItem = {
      id: "rs_1",
      type: "reasoning",
      encrypted_content: "encrypted-state",
    };
    const messageItem = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "Done." }],
    };

    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "resp_2",
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Next." }],
          },
        ],
      }),
    });

    const options: LlmRequestOptions = {
      profileId: "responses-profile",
      modelId: "gpt-5",
      messages: [
        { role: "user", content: "Think." },
        {
          role: "assistant",
          content: "Done.",
          reasoningArtifacts: [
            {
              provider: "openai-responses",
              kind: "response.output_item",
              replayPolicy: "always",
              payload: { responseId: "resp_1", index: 0, item: reasoningItem },
            },
            {
              provider: "openai-responses",
              kind: "response.output_item",
              replayPolicy: "always",
              payload: { responseId: "resp_1", index: 1, item: messageItem },
            },
          ],
        },
        { role: "user", content: "Continue." },
      ],
    };

    await callOpenAiResponsesApi(
      { ...mockProfile, options: { responsesReasoningReplay: "all" } },
      options
    );

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.input).toEqual([
      { role: "user", content: "Think." },
      reasoningItem,
      messageItem,
      { role: "user", content: "Continue." },
    ]);
  });

  async function sentBody(
    settings: LlmProfile["options"],
    options: Partial<LlmRequestOptions>
  ) {
    vi.mocked(fetchWithTimeout).mockResolvedValue(
      new Response(JSON.stringify({ status: "completed", output: [] }))
    );
    await callOpenAiResponsesApi(
      { ...mockProfile, options: settings },
      {
        profileId: mockProfile.id,
        modelId: "gpt-6.3-astra",
        messages: [{ role: "user", content: "test" }],
        ...options,
      }
    );
    return JSON.parse(
      vi.mocked(fetchWithTimeout).mock.calls[0][1]!.body as string
    );
  }

  it.each([
    [undefined, ["r3", "r4"]],
    ["all", ["r1", "r2", "r3", "r4"]],
    ["previous", ["r2", "r3", "r4"]],
    ["current", ["r3", "r4"]],
  ] as const)(
    "limits reasoning replay to %s without splitting the tool loop",
    async (policy, ids) => {
      const call = {
        type: "function_call",
        call_id: "c",
        name: "lookup",
        arguments: "{}",
      };
      const answer = {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: "done" }],
      };
      const assistant = (id: string, item: object) => ({
        role: "assistant" as const,
        content: "",
        reasoningArtifacts: extractOpenAiResponsesReasoningArtifacts([
          { type: "reasoning", id, encrypted_content: id },
          item,
        ]),
      });
      const body = await sentBody(
        policy === undefined ? undefined : { responsesReasoningReplay: policy },
        {
          messages: [
            { role: "user", content: "A" },
            assistant("r1", answer),
            { role: "user", content: "B" },
            assistant("r2", answer),
            { role: "user", content: "C" },
            assistant("r3", call),
            { role: "tool", toolCallId: "c", content: "ok" },
            { role: "user", turnContinuation: true, content: "tool preview" },
            assistant("r4", answer),
          ],
        }
      );
      expect(
        body.input
          .filter((i: any) => i.type === "reasoning")
          .map((i: any) => i.id)
      ).toEqual(ids);
      expect(body.input.filter((i: any) => i.type !== "reasoning")).toEqual([
        { role: "user", content: "A" },
        answer,
        { role: "user", content: "B" },
        answer,
        { role: "user", content: "C" },
        call,
        { type: "function_call_output", call_id: "c", output: "ok" },
        { role: "user", content: "tool preview" },
        answer,
      ]);
    }
  );

  it.each([
    ["gpt-6.2-sol", "medium", undefined, "auto"],
    ["gpt-5.4", "high", "detailed", "detailed"],
    ["gpt-5.4", "none", undefined, undefined],
    ["gpt-4.1", undefined, undefined, undefined],
  ] as const)(
    "requests native tool summaries for %s with effort %s",
    async (modelId, reasoningEffort, summary, expected) => {
      const body = await sentBody(undefined, {
        modelId,
        reasoningEffort,
        thinkingConfigType: reasoningEffort ? "effort" : "none",
        managedNativeTools: "openai-responses",
        tools: [
          {
            type: "function",
            function: { name: "lookup", parameters: { type: "object" } },
          },
        ],
        ...(summary && { extraBody: { reasoning: { summary } } }),
      });
      expect(body.reasoning?.summary).toBe(expected);
      expect(body.reasoning?.effort).toBe(reasoningEffort);
    }
  );

  it("combines channel defaults with per-request reasoning and cache breakpoints", async () => {
    const body = await sentBody(
      {
        responsesCacheRetention: "12h",
        responsesReasoningContext: "current_turn",
      },
      {
        thinkingConfigType: "effort",
        reasoningEffort: "high",
        extraBody: {
          reasoning: { summary: "auto" },
          prompt_cache_options: { mode: "explicit" },
        },
      }
    );
    expect(body.reasoning).toEqual({
      effort: "high",
      context: "current_turn",
      summary: "auto",
    });
    expect(body.prompt_cache_options).toEqual({ mode: "explicit", ttl: "12h" });
    expect(body.prompt_cache_retention).toBeUndefined();
  });

  it.each([
    ["gpt-5.6-luna", "30m", { mode: "implicit", ttl: "30m" }, undefined],
    ["gpt-5.5", "24h", undefined, "24h"],
    ["gpt-5.5", "in_memory", undefined, undefined],
    ["gpt-4.1", "in_memory", undefined, "in_memory"],
    ["gpt-6.3-astra", "24h", undefined, undefined],
    ["gpt-5.4", "12h", undefined, undefined],
    ["gpt-6.3-astra", "default", undefined, undefined],
  ] as const)(
    "sends compatible cache parameters for %s / %s",
    async (modelId, retention, modern, legacy) => {
      const body = await sentBody(
        { responsesCacheRetention: retention },
        { modelId }
      );
      expect(body.prompt_cache_options).toEqual(modern);
      expect(body.prompt_cache_retention).toEqual(legacy);
    }
  );

  it("encodes a top-level role tool result as function_call_output", async () => {
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "resp_3",
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Done." }],
          },
        ],
      }),
    });

    await callOpenAiResponsesApi(mockProfile, {
      profileId: mockProfile.id,
      modelId: "gpt-5",
      messages: [
        {
          role: "tool",
          toolCallId: "call_1",
          content: '{"answer":"AIO Hub"}',
        },
      ],
    });

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    expect(JSON.parse(fetchOptions.body).input).toEqual([
      {
        type: "function_call_output",
        call_id: "call_1",
        output: '{"answer":"AIO Hub"}',
      },
    ]);
  });

  it("requests encrypted reasoning when store is disabled", async () => {
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "resp_1",
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "Done." }],
          },
        ],
      }),
    });

    await callOpenAiResponsesApi(mockProfile, {
      profileId: "responses-profile",
      modelId: "gpt-5",
      messages: [{ role: "user", content: "Hi." }],
      responsesStore: false,
    });

    const [, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    const body = JSON.parse(fetchOptions.body);
    expect(body.store).toBe(false);
    expect(body.include).toContain("reasoning.encrypted_content");
    expect(body.responsesStore).toBeUndefined();
  });

  it("builds the shared Responses wire format with flattened tools", async () => {
    (fetchWithTimeout as any).mockResolvedValue({
      ok: true,
      json: async () => ({
        id: "resp_1",
        status: "completed",
        output: [{ type: "message", content: [] }],
      }),
    });

    await callOpenAiResponsesApi(mockProfile, {
      profileId: "responses-profile",
      modelId: "gpt-5",
      messages: [
        { role: "system", content: "Be concise." },
        { role: "user", content: "Look it up." },
      ],
      maxTokens: 512,
      temperature: 0.2,
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "Lookup",
            parameters: { type: "object" },
            strict: true,
          },
        },
      ],
      toolChoice: { type: "function", function: { name: "lookup" } },
    });

    const [url, fetchOptions] = (fetchWithTimeout as any).mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(fetchOptions.body)).toEqual(
      expect.objectContaining({
        model: "gpt-5",
        input: "Look it up.",
        instructions: "Be concise.",
        max_output_tokens: 512,
        tools: [
          {
            type: "function",
            name: "lookup",
            description: "Lookup",
            parameters: { type: "object" },
            strict: true,
          },
        ],
        tool_choice: { type: "function", name: "lookup" },
      })
    );
  });

  it("maps shared streaming events to desktop callbacks and final response", async () => {
    const completed = {
      id: "resp_stream",
      input_transformations: [
        {
          type: "reasoning",
          action: "removed",
          reason: "turn_boundary",
          id: "rs_stream",
        },
      ],
      status: "completed",
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: "Done." },
            { type: "reasoning_text", text: "Think." },
          ],
        },
      ],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    };
    const fixture = [
      'data: {"type":"response.reasoning_text.delta","delta":"Think."}\n\n',
      'data: {"type":"response.output_text.delta","delta":"Done."}\n\n',
      'data: {"type":"response.image_generation_call.partial_image","partial_image_b64":"aW1hZ2U=","partial_image_index":0}\n\n',
      `data: ${JSON.stringify({ type: "response.completed", response: completed })}\n\n`,
    ].join("");
    const bytes = new TextEncoder().encode(fixture);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    (fetchWithTimeout as any).mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    );
    const onStream = vi.fn();
    const onReasoningStream = vi.fn();
    const onPartialImage = vi.fn();

    const result = await callOpenAiResponsesApi(mockProfile, {
      profileId: "responses-profile",
      modelId: "gpt-5",
      messages: [{ role: "user", content: "Think." }],
      stream: true,
      onStream,
      onReasoningStream,
      onPartialImage,
    });

    expect(onStream).toHaveBeenCalledWith("Done.");
    expect(onReasoningStream).toHaveBeenCalledWith("Think.");
    expect(onPartialImage).toHaveBeenCalledWith(
      "data:image/png;base64,aW1hZ2U=",
      0
    );
    expect(result).toEqual(
      expect.objectContaining({
        content: "Done.",
        reasoningContent: "Think.",
        finishReason: "stop",
        isStream: true,
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: {
            input_tokens: 3,
            output_tokens: 2,
            total_tokens: 5,
          },
          promptTokens: 3,
          completionTokens: 2,
          totalTokens: 5,
        },
      })
    );
    expect(result.reasoningRemovals).toEqual({ turn_boundary: 1 });
    expect(result.reasoningRemovalItems).toEqual([
      { id: "rs_stream", reason: "turn_boundary" },
    ]);
    expect(result.reasoningArtifacts).toHaveLength(1);
  });
});
