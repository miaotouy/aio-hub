import { describe, expect, it } from "vitest";
import {
  OPENAI_RESPONSES_ID_METADATA_KEY,
  OPENAI_RESPONSES_OUTPUT_METADATA_KEY,
  OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY,
  OpenAiResponsesStreamDecoder,
  buildOpenAiResponsesUrl,
  buildOpenAiResponsesRequest,
  parseOpenAiResponsesResponseValue,
  type LlmRequest,
  type ProviderProfile,
} from "../src";

const profile: ProviderProfile = {
  provider: "openai-responses",
  baseUrl: "https://api.example.com",
  apiKey: "secret-key",
  headers: { "X-Tenant": "tenant-a" },
};

describe("OpenAI Responses provider adapter", () => {
  it.each([
    ["max_output_tokens", "length"],
    ["content_filter", "content_filter"],
    ["provider_limit", "incomplete"],
  ])(
    "keeps %s distinct from an executable tool call",
    (reason, finishReason) => {
      const payload = {
        status: "incomplete",
        incomplete_details: { reason },
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "partial" }],
          },
          {
            type: "function_call",
            status: "incomplete",
            call_id: "call-1",
            name: "lookup",
            arguments: "{}",
          },
        ],
      };
      const expected = {
        content: "partial",
        finishReason,
        rawFinishReason: reason,
      };
      const response = parseOpenAiResponsesResponseValue(payload);
      expect(response).toMatchObject(expected);
      expect(response.toolCalls).toBeUndefined();
      expect(response.metadata).toMatchObject({
        [OPENAI_RESPONSES_OUTPUT_METADATA_KEY]: payload.output,
        [OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY]: [payload.output[0]],
      });
      const decoder = new OpenAiResponsesStreamDecoder();
      const events = decoder.push(
        new TextEncoder().encode(
          `data: ${JSON.stringify({
            type: "response.incomplete",
            response: payload,
          })}\n\n`
        )
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: "tool-call" })
      );
      expect(events[events.length - 1]).toMatchObject({
        type: "completed",
        response: expected,
      });
    }
  );

  it("sends a flat text format and keeps stop sequences separate from truncation", () => {
    const format = {
      name: "topic_title",
      schema: { type: "object", properties: { title: { type: "string" } } },
      strict: true,
    };
    const request: LlmRequest = {
      model: "example",
      messages: [{ role: "user", content: "Title?" }],
      responseFormat: { type: "json_schema", json_schema: format },
      stop: ["END"],
    };
    expect(buildOpenAiResponsesRequest(profile, request).body).toEqual({
      kind: "json",
      value: {
        model: "example",
        input: "Title?",
        text: { format: { type: "json_schema", ...format } },
      },
    });
    expect(
      buildOpenAiResponsesRequest(profile, {
        ...request,
        extraBody: { truncation: "auto" },
      }).body
    ).toMatchObject({ value: { truncation: "auto" } });
  });

  it.each(["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-6.1-sol"])(
    "builds a valid reasoning Responses payload for %s",
    (model) => {
      const wire = buildOpenAiResponsesRequest(profile, {
        model,
        messages: [{ role: "user", content: "Solve this." }],
        maxTokens: 128,
        reasoningEffort: "high",
        temperature: 0.4,
        topP: 0.8,
        include: [
          "message.output_text.logprobs",
          "reasoning.encrypted_content",
        ],
      });
      expect(wire.body).toEqual({
        kind: "json",
        value: {
          model,
          input: "Solve this.",
          max_output_tokens: 128,
          reasoning: { effort: "high" },
          include: ["reasoning.encrypted_content"],
        },
      });
    }
  );

  it("preserves sampling and log probability includes for GPT-6 Luna effort none", () => {
    const wire = buildOpenAiResponsesRequest(profile, {
      model: "gpt-6-luna",
      messages: [{ role: "user", content: "Hello." }],
      reasoningEffort: "none",
      temperature: 0.4,
      topP: 0.8,
      include: ["message.output_text.logprobs"],
    });
    expect(wire.body).toEqual({
      kind: "json",
      value: {
        model: "gpt-6-luna",
        input: "Hello.",
        reasoning: { effort: "none" },
        temperature: 0.4,
        top_p: 0.8,
        include: ["message.output_text.logprobs"],
      },
    });
  });

  it("prefers dedicated relative and absolute Responses endpoints", () => {
    expect(
      buildOpenAiResponsesUrl({
        ...profile,
        endpoints: {
          chatCompletions: "/legacy/responses",
          responses: "/custom/responses",
        },
      })
    ).toBe("https://api.example.com/custom/responses");
    expect(
      buildOpenAiResponsesUrl({
        ...profile,
        endpoints: { responses: "https://gateway.example.com/v2/responses" },
      })
    ).toBe("https://gateway.example.com/v2/responses");
  });

  it("builds input items, replay state, tools and Responses parameters", () => {
    const replayItem = {
      id: "rs_1",
      type: "reasoning",
      encrypted_content: "encrypted-state",
    };
    const request: LlmRequest = {
      model: "gpt-5",
      stream: true,
      messages: [
        { role: "system", content: "Be concise." },
        { role: "user", content: "Think." },
        {
          role: "assistant",
          content: "Previous answer",
          metadata: {
            [OPENAI_RESPONSES_REPLAY_ITEMS_METADATA_KEY]: [replayItem],
          },
        },
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect" },
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/png",
                data: "aW1hZ2U=",
              },
            },
          ],
        },
      ],
      maxTokens: 2048,
      temperature: 0.2,
      topP: 0.8,
      reasoningEffort: "high",
      store: false,
      include: ["file_search_call.results"],
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "Look up a value",
            parameters: { type: "object" },
            strict: true,
          },
        },
      ],
      toolChoice: { type: "function", function: { name: "lookup" } },
      extensions: { vendor_flag: true },
    };

    expect(buildOpenAiResponsesRequest(profile, request)).toEqual({
      method: "POST",
      url: "https://api.example.com/v1/responses",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-key",
        "X-Tenant": "tenant-a",
      },
      body: {
        kind: "json",
        value: {
          model: "gpt-5",
          input: [
            { role: "user", content: "Think." },
            replayItem,
            {
              role: "user",
              content: [
                { type: "input_text", text: "Inspect" },
                {
                  type: "input_image",
                  image_url: "data:image/png;base64,aW1hZ2U=",
                },
              ],
            },
          ],
          instructions: "Be concise.",
          max_output_tokens: 2048,
          tools: [
            {
              type: "function",
              name: "lookup",
              description: "Look up a value",
              parameters: { type: "object" },
              strict: true,
            },
          ],
          tool_choice: { type: "function", name: "lookup" },
          reasoning: { effort: "high" },
          include: ["file_search_call.results", "reasoning.encrypted_content"],
          store: false,
          vendor_flag: true,
          stream: true,
        },
      },
      streaming: true,
    });
  });

  it("parses output, reasoning state, tools, citations, images and usage", () => {
    const output = [
      {
        id: "rs_1",
        type: "reasoning",
        encrypted_content: "state",
        summary: [
          { type: "summary_text", text: "First summary." },
          { type: "summary_text", text: "Second summary." },
        ],
      },
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: "Done.",
            annotations: [
              {
                type: "url_citation",
                start_index: 0,
                end_index: 5,
                url: "https://example.com",
                title: "Example",
              },
            ],
          },
        ],
      },
      {
        id: "fc_1",
        call_id: "call_1",
        type: "function_call",
        name: "lookup",
        arguments: '{"q":"aio"}',
      },
      {
        type: "image_generation_call",
        result: "aW1hZ2U=",
        revised_prompt: "refined",
      },
    ];

    expect(
      parseOpenAiResponsesResponseValue({
        id: "resp_1",
        status: "completed",
        output,
        usage: {
          input_tokens: 11,
          output_tokens: 7,
          total_tokens: 18,
          input_tokens_details: {
            cached_tokens: 3,
            cache_write_tokens: 6,
            cache_write_tokens_details: {
              ttl_30m_tokens: 0,
              ttl_12h_tokens: 6,
            },
          },
          output_tokens_details: { reasoning_tokens: 4 },
        },
      })
    ).toEqual({
      content: "Done.",
      reasoningContent: "First summary.\n\nSecond summary.",
      parts: [
        {
          id: "responses-0-summary-0",
          type: "reasoning",
          text: "First summary.",
        },
        {
          id: "responses-0-summary-1",
          type: "reasoning",
          text: "Second summary.",
        },
        { id: "responses-1-content-0", type: "text", text: "Done." },
      ],
      refusal: null,
      finishReason: "tool_calls",
      usage: {
        providerUsageStatus: "reported",
        reportedUsageFields: {
          input_tokens: 11,
          output_tokens: 7,
          total_tokens: 18,
          "input_tokens_details.cached_tokens": 3,
          "input_tokens_details.cache_write_tokens": 6,
          "input_tokens_details.cache_write_tokens_details.ttl_30m_tokens": 0,
          "input_tokens_details.cache_write_tokens_details.ttl_12h_tokens": 6,
          "output_tokens_details.reasoning_tokens": 4,
        },
        promptTokens: 11,
        completionTokens: 7,
        totalTokens: 18,
        promptTokensDetails: {
          cachedTokens: 3,
          cacheWriteTokens: 6,
          cacheWrite30mTokens: 0,
          cacheWrite12hTokens: 6,
        },
        completionTokensDetails: { reasoningTokens: 4 },
      },
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "lookup", arguments: '{"q":"aio"}' },
        },
      ],
      annotations: [
        {
          type: "url_citation",
          start_index: 0,
          end_index: 5,
          url: "https://example.com",
          title: "Example",
        },
      ],
      images: [
        {
          kind: "inline-base64",
          data: "aW1hZ2U=",
          contentType: "image/png",
          revisedPrompt: "refined",
        },
      ],
      metadata: {
        [OPENAI_RESPONSES_ID_METADATA_KEY]: "resp_1",
        [OPENAI_RESPONSES_OUTPUT_METADATA_KEY]: output,
      },
    });
  });

  it("decodes byte-split text, reasoning, partial images and completion", () => {
    const completed = {
      id: "resp_1",
      status: "completed",
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: "结果" },
            { type: "reasoning_text", text: "分析" },
          ],
        },
      ],
      usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    };
    const fixture = [
      'data: {"type":"response.reasoning_text.delta","delta":"分析"}\r\n\r\n',
      'data: {"type":"response.output_text.delta","delta":"结果"}\n\n',
      'data: {"type":"response.image_generation_call.partial_image","partial_image_b64":"aW1hZ2U=","partial_image_index":1}\n\n',
      `data: ${JSON.stringify({ type: "response.completed", response: completed })}\n\n`,
    ].join("");
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = [];
    for (const byte of new TextEncoder().encode(fixture)) {
      events.push(...decoder.push(new Uint8Array([byte])));
    }
    events.push(...decoder.finish());

    expect(events.filter((event) => !event.type.startsWith("part-"))).toEqual([
      { type: "reasoning-delta", delta: "分析" },
      { type: "text-delta", delta: "结果" },
      {
        type: "partial-image",
        index: 1,
        asset: {
          kind: "inline-base64",
          data: "aW1hZ2U=",
          contentType: "image/png",
        },
      },
      {
        type: "usage",
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: {
            input_tokens: 2,
            output_tokens: 3,
            total_tokens: 5,
          },
          promptTokens: 2,
          completionTokens: 3,
          totalTokens: 5,
        },
      },
      {
        type: "completed",
        response: expect.objectContaining({
          content: "结果",
          reasoningContent: "分析",
          finishReason: "stop",
        }),
      },
    ]);
  });

  it("addresses deltas by item and part, and fills completion-only content", () => {
    const summary = { type: "summary_text", text: "why" };
    const raw = { type: "reasoning_text", text: "detail" };
    const output = [
      {
        id: "m0",
        type: "message",
        content: [{ type: "output_text", text: "first" }],
      },
      { id: "r1", type: "reasoning", summary: [summary], content: [raw] },
      {
        id: "m2",
        type: "message",
        content: [{ type: "output_text", text: "last" }],
      },
    ];
    const messages = [
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { id: "r1", type: "reasoning", summary: [] },
      },
      {
        type: "response.reasoning_summary_part.added",
        item_id: "r1",
        summary_index: 0,
        part: { ...summary, text: "" },
      },
      {
        type: "response.reasoning_summary_text.delta",
        item_id: "r1",
        summary_index: 0,
        delta: "wh",
      },
      {
        type: "response.output_text.delta",
        item_id: "m0",
        output_index: 0,
        content_index: 0,
        delta: "first",
      },
      {
        type: "response.reasoning_text.delta",
        item_id: "r1",
        content_index: 0,
        delta: "detail",
      },
      {
        type: "response.reasoning_summary_text.done",
        item_id: "r1",
        summary_index: 0,
        text: "why",
      },
      { type: "response.completed", response: { status: "completed", output } },
    ];
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = messages.flatMap((message) =>
      decoder.push(
        new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`)
      )
    );
    const parts: { id: string; type: string; text: string }[] = [];
    for (const event of events) {
      if (event.type === "part-start")
        parts.splice(event.index, 0, { ...event.part });
      if (event.type === "part-delta")
        parts.find((part) => part.id === event.partId)!.text += event.delta;
    }
    expect(parts.map(({ type, text }) => [type, text])).toEqual([
      ["text", "first"],
      ["reasoning", "why"],
      ["reasoning", "detail"],
      ["text", "last"],
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "completed",
      response: { parts, content: "firstlast" },
    });
    expect(
      parseOpenAiResponsesResponseValue({ status: "completed", output }).parts
    ).toEqual(parts);
  });

  it("correlates final calls with streamed output items even when their positions change", () => {
    const call = (id: string) => ({
      type: "function_call", id: `fc_${id}`, call_id: id, name: "create", arguments: "{}",
    });
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = [
      { type: "response.output_item.added", output_index: 1, item: call("a") },
      { type: "response.function_call_arguments.delta", output_index: 7, item_id: "fc_b", delta: "{" },
      { type: "response.completed", response: { status: "completed", output: [
        call("b"), call("final-only"), call("a"),
      ] } },
    ].flatMap((event) => decoder.push(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)));
    const indices = events.flatMap((event) =>
      event.type === "tool-call" ? [[event.toolCall.id, event.toolCall.previewIndex]] : []
    );
    expect(indices).toEqual([["b", 7], ["final-only", undefined], ["a", 1]]);
  });

  it("preserves GPT reasoning summary part boundaries while streaming", () => {
    const completed = {
      id: "resp_reasoning_parts",
      status: "completed",
      output: [
        {
          id: "rs_1",
          type: "reasoning",
          summary: [
            { type: "summary_text", text: "**First phase**" },
            { type: "summary_text", text: "**Second phase**" },
          ],
        },
        {
          type: "message",
          content: [{ type: "output_text", text: "Done." }],
        },
      ],
    };
    const fixture = [
      'data: {"type":"response.reasoning_summary_text.delta","output_index":0,"summary_index":0,"delta":"**First phase**"}\n\n',
      'data: {"type":"response.reasoning_summary_text.done","output_index":0,"summary_index":0,"text":"**First phase**"}\n\n',
      'data: {"type":"response.reasoning_summary_part.done","output_index":0,"summary_index":0,"part":{"type":"summary_text","text":"**First phase**"}}\n\n',
      'data: {"type":"response.reasoning_summary_text.delta","output_index":0,"summary_index":1,"delta":"**Second phase**"}\n\n',
      'data: {"type":"response.output_text.delta","delta":"Done."}\n\n',
      `data: ${JSON.stringify({ type: "response.completed", response: completed })}\n\n`,
    ].join("");
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = decoder.push(new TextEncoder().encode(fixture));

    expect(events.filter((event) => !event.type.startsWith("part-"))).toEqual([
      { type: "reasoning-delta", delta: "**First phase**" },
      { type: "reasoning-delta", delta: "\n\n" },
      { type: "reasoning-delta", delta: "**Second phase**" },
      { type: "text-delta", delta: "Done." },
      {
        type: "completed",
        response: expect.objectContaining({
          content: "Done.",
          reasoningContent: "**First phase**\n\n**Second phase**",
        }),
      },
    ]);
  });
});
