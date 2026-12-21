import { describe, expect, it } from "vitest";
import {
  AnthropicMessagesStreamDecoder,
  buildAnthropicMessagesBody,
  buildAnthropicMessagesUrl,
  buildAnthropicMessagesRequest,
  parseAnthropicMessagesResponseValue,
  type LlmRequest,
  type ProviderProfile,
} from "../src";

const profile: ProviderProfile = {
  provider: "claude",
  baseUrl: "https://api.anthropic.com",
  apiKey: "secret-key",
  headers: { "X-Tenant": "tenant-a" },
};

describe("Anthropic Messages provider adapter", () => {
  it("honors disabled tools and serial tool selection", () => {
    const request: LlmRequest = {
      model: "example",
      messages: [{ role: "user", content: "Hello." }],
      tools: [
        {
          type: "function",
          function: { name: "lookup", parameters: { type: "object" } },
        },
      ],
      parallelToolCalls: false,
    };
    expect(buildAnthropicMessagesBody(request).tool_choice).toEqual({
      type: "auto",
      disable_parallel_tool_use: true,
    });
    expect(
      buildAnthropicMessagesBody({ ...request, toolChoice: "none" }).tool_choice
    ).toEqual({ type: "none" });
    expect(
      buildAnthropicMessagesBody({ ...request, tools: [] }).tool_choice
    ).toBeUndefined();
  });

  it.each([true, false])(
    "uses adaptive thinking for Opus 5.5 even with legacy thinkingEnabled=%s",
    (thinkingEnabled) => {
      const wire = buildAnthropicMessagesRequest(profile, {
        model: "claude-opus-5-5",
        messages: [{ role: "user", content: "Solve this." }],
        maxTokens: 128000,
        reasoningEffort: "xhigh",
        thinkingEnabled,
        thinkingBudget: 4096,
      });
      expect(wire.body).toEqual({
        kind: "json",
        value: {
          model: "claude-opus-5-5",
          messages: [{ role: "user", content: "Solve this." }],
          max_tokens: 128000,
          thinking: { type: "adaptive" },
          output_config: { effort: "xhigh" },
        },
      });
      expect(wire.headers["anthropic-beta"]).toBe("files-api-2025-04-14");
    }
  );

  it.each([
    { model: "claude-opus-5-5", thinkingEnabled: false },
    { model: "anthropic/claude-opus-5-5:latest" },
    { model: "claude-sonnet-4-5", thinkingEnabled: true },
    { model: "claude-sonnet-4-5", reasoningEffort: "high" },
  ])(
    "uses automatic client tools for $model with thinking=$thinkingEnabled",
    (mode) => {
      const request: LlmRequest = {
        ...mode,
        messages: [
          { role: "user", content: "Call lookup to submit the result." },
        ],
        tools: [
          {
            type: "function",
            function: { name: "lookup", parameters: { type: "object" } },
          },
        ],
        parallelToolCalls: false,
      };
      for (const toolChoice of [
        "required" as const,
        { type: "function" as const, function: { name: "lookup" } },
      ]) {
        const body = buildAnthropicMessagesBody({ ...request, toolChoice });
        expect(body.tool_choice).toEqual({
          type: "auto",
          disable_parallel_tool_use: true,
        });
        expect(body.tools).toEqual([
          {
            type: "custom",
            name: "lookup",
            input_schema: { type: "object" },
          },
        ]);
        expect(body.messages).toEqual(request.messages);
      }
      expect(
        buildAnthropicMessagesBody({ ...request, toolChoice: "none" })
          .tool_choice
      ).toEqual({ type: "none" });
      expect(
        buildAnthropicMessagesBody({
          ...request,
          extensions: {
            tool_choice: {
              type: "tool",
              name: "lookup",
              disable_parallel_tool_use: true,
            },
          },
        }).tool_choice
      ).toEqual({ type: "auto", disable_parallel_tool_use: true });
    }
  );

  it("preserves forced selection for Claude requests with thinking disabled", () => {
    const request: LlmRequest = {
      model: "claude-sonnet-4-5",
      messages: [],
      thinkingEnabled: false,
    };
    expect(
      buildAnthropicMessagesBody({
        ...request,
        toolChoice: { type: "function", function: { name: "lookup" } },
      }).tool_choice
    ).toEqual({
      type: "tool",
      name: "lookup",
      disable_parallel_tool_use: false,
    });
    expect(
      buildAnthropicMessagesBody({ ...request, toolChoice: "required" })
        .tool_choice
    ).toEqual({ type: "any", disable_parallel_tool_use: false });
  });

  it("supports relative and absolute Messages endpoint overrides", () => {
    expect(
      buildAnthropicMessagesUrl({
        ...profile,
        endpoints: { messages: "/custom/messages" },
      })
    ).toBe("https://api.anthropic.com/custom/messages");
    expect(
      buildAnthropicMessagesUrl({
        ...profile,
        endpoints: { messages: "https://gateway.example.com/v1/messages" },
      })
    ).toBe("https://gateway.example.com/v1/messages");
  });

  it("builds system, multimodal, tool, thinking and header fields", () => {
    const request: LlmRequest = {
      model: "claude-sonnet-4-5",
      requestId: "request-1",
      stream: true,
      messages: [
        { role: "system", content: "Be concise." },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Inspect these files.",
              cacheControl: { type: "ephemeral" },
            },
            {
              type: "image",
              source: "data:image/png;base64,aW1hZ2U=",
            },
            {
              type: "document",
              source: { type: "file", file_id: "file_1" },
            },
          ],
        },
      ],
      maxTokens: 2048,
      temperature: 0.2,
      topK: 20,
      topP: 0.8,
      stop: ["END"],
      metadata: { user_id: "user-1" },
      thinkingEnabled: true,
      thinkingBudget: 1024,
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "Look up a value",
            parameters: { type: "object" },
          },
        },
      ],
      toolChoice: { type: "function", function: { name: "lookup" } },
      parallelToolCalls: false,
      webSearchEnabled: true,
      extensions: { vendor_flag: true },
    };

    expect(buildAnthropicMessagesRequest(profile, request)).toEqual({
      method: "POST",
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": "secret-key",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "files-api-2025-04-14,thinking-2025-12-05",
        "X-Request-ID": "request-1",
        "X-Tenant": "tenant-a",
      },
      body: {
        kind: "json",
        value: {
          model: "claude-sonnet-4-5",
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Inspect these files.",
                  cache_control: { type: "ephemeral" },
                },
                {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: "image/png",
                    data: "aW1hZ2U=",
                  },
                },
                {
                  type: "document",
                  source: { type: "file", file_id: "file_1" },
                },
              ],
            },
          ],
          max_tokens: 2048,
          system: "Be concise.",
          stop_sequences: ["END"],
          metadata: { user_id: "user-1" },
          thinking: { type: "enabled", budget_tokens: 1024 },
          tools: [
            {
              type: "custom",
              name: "lookup",
              description: "Look up a value",
              input_schema: { type: "object" },
            },
            {
              type: "web_search_20250305",
              name: "web_search",
              max_uses: 5,
            },
          ],
          tool_choice: {
            type: "auto",
            disable_parallel_tool_use: true,
          },
          vendor_flag: true,
          stream: true,
        },
      },
      streaming: true,
    });
  });

  it("parses text, thinking, tools, cache usage and stop sequence", () => {
    expect(
      parseAnthropicMessagesResponseValue({
        id: "msg_1",
        model: "claude-sonnet-4-5",
        type: "message",
        content: [
          { type: "thinking", thinking: "Analyze." },
          { type: "text", text: "Done." },
          {
            type: "tool_use",
            id: "tool_1",
            name: "lookup",
            input: { q: "aio" },
          },
        ],
        stop_reason: "tool_use",
        stop_sequence: "END",
        usage: {
          input_tokens: 11,
          output_tokens: 7,
          cache_read_input_tokens: 3,
        },
      })
    ).toEqual({
      content: "Done.",
      reasoningContent: "Analyze.",
      parts: [
        { id: "anthropic-0", type: "reasoning", text: "Analyze." },
        { id: "anthropic-1", type: "text", text: "Done." },
      ],
      finishReason: "tool_use",
      stopSequence: "END",
      usage: {
        providerUsageStatus: "reported",
        reportedUsageFields: {
          input_tokens: 11,
          output_tokens: 7,
          cache_read_input_tokens: 3,
        },
        promptTokens: 14,
        completionTokens: 7,
        totalTokens: 21,
        promptTokensDetails: { cachedTokens: 3 },
      },
      toolCalls: [
        {
          id: "tool_1",
          type: "function",
          function: { name: "lookup", arguments: '{"q":"aio"}' },
        },
      ],
      metadata: {
        anthropicMessageId: "msg_1",
        anthropicModel: "claude-sonnet-4-5",
      },
    });
  });

  it("replays signed thinking and redacted blocks with the original tool call", () => {
    const blocks = [
      { type: "text", text: "Before " },
      { type: "thinking", thinking: "plan", signature: "sig-a+b=" },
      { type: "redacted_thinking", data: "opaque" },
      { type: "tool_use", id: "tool_1", name: "lookup", input: { q: "aio" } },
      { type: "text", text: "after" },
    ];
    const events = decode([
      { type: "content_block_start", index: 0, content_block: blocks[0] },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "thinking", thinking: "", signature: "" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "thinking_delta", thinking: "plan" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "signature_delta", signature: "sig-a" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "signature_delta", signature: "+b=" },
      },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: blocks[2] },
      { type: "content_block_stop", index: 2 },
      {
        type: "content_block_start",
        index: 3,
        content_block: {
          type: "tool_use",
          id: "tool_1",
          name: "lookup",
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index: 3,
        delta: { type: "input_json_delta", partial_json: '{"q":"aio"}' },
      },
      { type: "content_block_stop", index: 3 },
      { type: "content_block_start", index: 4, content_block: blocks[4] },
      { type: "content_block_stop", index: 4 },
      { type: "message_stop" },
    ]);
    const completed = events.find(
      (event) => event.type === "completed"
    )!.response;
    expect(completed.parts?.map(({ type, text }) => [type, text])).toEqual([
      ["text", "Before "],
      ["reasoning", "plan"],
      ["text", "after"],
    ]);
    expect(completed.metadata?.anthropicReplayBlocks).toEqual(blocks);
    const message = {
      role: "assistant" as const,
      content: [
        { type: "text" as const, text: completed.content },
        {
          type: "tool_use" as const,
          id: "tool_1",
          name: "lookup",
          input: { q: "aio" },
        },
      ],
      metadata: completed.metadata,
    };
    expect(
      buildAnthropicMessagesBody({
        model: "claude-sonnet-4-5",
        messages: [message],
      }).messages
    ).toEqual([{ role: "assistant", content: blocks }]);
    expect(
      buildAnthropicMessagesBody({
        model: "claude-sonnet-4-5",
        messages: [{ ...message, content: "edited" }],
      }).messages
    ).toEqual([{ role: "assistant", content: "edited" }]);
  });

  it("decodes byte-split thinking, text, parallel tools and split usage", () => {
    const events = decode([
      {
        type: "message_start",
        message: {
          usage: { input_tokens: 5, cache_read_input_tokens: 2 },
        },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "分析" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: "结果" },
      },
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "tool_1", name: "lookup" },
      },
      {
        type: "content_block_start",
        index: 3,
        content_block: { type: "tool_use", id: "tool_2", name: "search" },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: '{"q":"aio"}' },
      },
      {
        type: "content_block_delta",
        index: 3,
        delta: { type: "input_json_delta", partial_json: '{"q":"hub"}' },
      },
      { type: "content_block_stop", index: 3 },
      { type: "content_block_stop", index: 2 },
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 3 },
      },
      { type: "message_stop" },
    ]);

    expect(events.filter((event) => !event.type.startsWith("part-"))).toEqual([
      { type: "reasoning-delta", delta: "分析" },
      { type: "text-delta", delta: "结果" },
      { type: "tool-output" },
      {
        type: "tool-call-delta",
        delta: { index: 2, id: "tool_1", name: "lookup", arguments: "" },
      },
      { type: "tool-output" },
      {
        type: "tool-call-delta",
        delta: { index: 3, id: "tool_2", name: "search", arguments: "" },
      },
      { type: "tool-output" },
      {
        type: "tool-call-delta",
        delta: { index: 2, arguments: '{"q":"aio"}' },
      },
      { type: "tool-output" },
      {
        type: "tool-call-delta",
        delta: { index: 3, arguments: '{"q":"hub"}' },
      },
      {
        type: "tool-call",
        toolCall: {
          previewIndex: 3,
          id: "tool_2",
          type: "function",
          function: { name: "search", arguments: '{"q":"hub"}' },
        },
      },
      {
        type: "tool-call",
        toolCall: {
          previewIndex: 2,
          id: "tool_1",
          type: "function",
          function: { name: "lookup", arguments: '{"q":"aio"}' },
        },
      },
      {
        type: "usage",
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: {
            input_tokens: 5,
            output_tokens: 3,
            cache_read_input_tokens: 2,
          },
          promptTokens: 7,
          completionTokens: 3,
          totalTokens: 10,
          promptTokensDetails: { cachedTokens: 2 },
        },
      },
      {
        type: "completed",
        response: {
          content: "结果",
          reasoningContent: "分析",
          parts: [
            { id: "anthropic-0", type: "reasoning", text: "分析" },
            { id: "anthropic-1", type: "text", text: "结果" },
          ],
          finishReason: "tool_use",
          stopSequence: null,
          usage: {
            providerUsageStatus: "reported",
            reportedUsageFields: {
              input_tokens: 5,
              output_tokens: 3,
              cache_read_input_tokens: 2,
            },
            promptTokens: 7,
            completionTokens: 3,
            totalTokens: 10,
            promptTokensDetails: { cachedTokens: 2 },
          },
          toolCalls: [
            {
              previewIndex: 3,
              id: "tool_2",
              type: "function",
              function: { name: "search", arguments: '{"q":"hub"}' },
            },
            {
              previewIndex: 2,
              id: "tool_1",
              type: "function",
              function: { name: "lookup", arguments: '{"q":"aio"}' },
            },
          ],
        },
      },
    ]);
  });

  it("throws provider stream errors", () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    const fixture =
      'data: {"type":"error","error":{"message":"overloaded"}}\n\n';
    expect(() => decoder.push(new TextEncoder().encode(fixture))).toThrow(
      "Anthropic Messages Error: overloaded"
    );
  });
});

function decode(values: unknown[]) {
  const fixture = values
    .map(
      (value, index) =>
        `data: ${JSON.stringify(value)}${index % 2 ? "\r\n\r\n" : "\n\n"}`
    )
    .join("");
  const decoder = new AnthropicMessagesStreamDecoder();
  const events = [];
  for (const byte of new TextEncoder().encode(fixture)) {
    events.push(...decoder.push(new Uint8Array([byte])));
  }
  events.push(...decoder.finish());
  return events;
}
