// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { prepareResultContract, type TextResultContract } from "../text-result";
import type { LlmRequestOptions, LlmResponse } from "../types";
import { describeLlmError, llmResultErrorMessages } from "../error-diagnostics";

const contract: TextResultContract = {
  name: "asset_description",
  field: "description",
  description: "资产描述正文",
};

it("accepts only the existing summary function and rejects business or mixed calls", () => {
  const original: LlmRequestOptions = {
    profileId: "profile",
    modelId: "model",
    tools: ["read_file", "context_compact"].map((name) => ({
      type: "function",
      function: { name, parameters: {} },
    })),
    messages: [{ role: "user", content: "Task" }],
    textResult: {
      name: "context_summary",
      field: "handoff",
      description: "交接",
      existingTool: "context_compact",
      preserveMessagePrefix: true,
    },
    thinkingEnabled: true,
  };
  const prepared = prepareResultContract(
    original,
    { type: "claude" },
    { id: "model", name: "model", capabilities: { toolUse: true } }
  );
  expect(prepared.request.tools).toBe(original.tools);
  expect(prepared.request.toolChoice).toBeUndefined();
  const business = {
    id: "b",
    type: "function" as const,
    function: { name: "read_file", arguments: '{"path":"x"}' },
  };
  const handoff = {
    id: "h",
    type: "function" as const,
    function: { name: "context_compact", arguments: '{"handoff":"Summary"}' },
  };
  expect(() =>
    prepared.complete({ content: "", toolCalls: [business] })
  ).toThrow();
  expect(() =>
    prepared.complete({ content: "", toolCalls: [handoff, business] })
  ).toThrow();
  expect(prepared.complete({ content: "", toolCalls: [handoff] }).content).toBe(
    "Summary"
  );
});
function fixture(options: Partial<LlmRequestOptions> = {}, toolUse = false) {
  const original: LlmRequestOptions = {
    profileId: "profile",
    modelId: "model",
    messages: [{ role: "user", content: "Describe the asset" }],
    textResult: contract,
    ...options,
  };
  return {
    original,
    ...prepareResultContract(
      original,
      { type: "openai" },
      {
        id: "model",
        name: "model",
        capabilities: { toolUse },
      }
    ),
  };
}

it("extracts the dedicated tool result while ignoring surrounding narration and preserving literal source content", () => {
  const { request, complete, original } = fixture({}, true);
  expect(request.toolChoice).toEqual({
    type: "function",
    function: { name: "submit_asset_description" },
  });
  expect(original.tools).toBeUndefined();
  expect(original.messages).toHaveLength(1);
  const description =
    '以下是转写原文：\n<think>这是文档内的标签</think>\n```json\n{"title":"正文"}\n```';
  const response = complete({
    content: "好的，下面是描述。",
    finishReason: "tool_calls",
    usage: { promptTokens: 5, completionTokens: 10, totalTokens: 15 },
    toolCalls: [
      {
        id: "result",
        type: "function",
        function: {
          name: "submit_asset_description",
          arguments: JSON.stringify({ description }),
        },
      },
    ],
  });
  expect(response).toMatchObject({
    content: description,
    finishReason: "stop",
    usage: { completionTokens: 10 },
  });
  expect(response.toolCalls).toBeUndefined();
});

it("selects schema, JSON mode or prompt JSON using the selected model and keeps inherited tool declarations", () => {
  const options = fixture({ stream: true }).original;
  expect(
    prepareResultContract(options, { type: "gemini" }, { id: "m", name: "m" })
      .request.responseFormat?.type
  ).toBe("json_schema");
  expect(
    prepareResultContract(
      options,
      { type: "new-api" },
      { id: "m", name: "m", capabilities: { jsonOutput: true } }
    ).request.responseFormat?.type
  ).toBe("json_object");
  expect(fixture().request.responseFormat).toBeUndefined();
  const tools: LlmRequestOptions["tools"] = [
    { type: "function", function: { name: "cached_tool", parameters: {} } },
  ];
  const prepared = fixture({ tools, toolChoice: "none" }, true);
  expect(prepared.request.tools).toBe(tools);
  expect(prepared.request.toolChoice).toBe("none");
});

it.each(["vcp", "openai-compatible"] as const)(
  "uses client result tools on a VCP channel routed as %s unless upstream consumption is explicit",
  (type) => {
    const options = fixture({}, true).original;
    const model = {
      id: "model",
      name: "model",
      capabilities: { toolUse: true },
    };
    const profile = { type, channelType: "vcp" as const };
    const prepared = prepareResultContract(options, profile, model);
    expect(prepared.request.toolChoice).toEqual({
      type: "function",
      function: { name: "submit_asset_description" },
    });
    expect(
      prepared.complete({
        content: "",
        toolCalls: [
          {
            id: "r",
            type: "function",
            function: {
              name: "submit_asset_description",
              arguments: '{"description":"cat"}',
            },
          },
        ],
      }).content
    ).toBe("cat");
    const upstream = prepareResultContract(
      options,
      {
        ...profile,
        toolHandling: {
          callConsumer: "upstream",
          upstreamProtocol: "provider-native",
        },
      },
      model
    );
    expect(upstream.request.tools).toBeUndefined();
    expect(
      upstream.complete({ content: '{"description":"cat"}' }).content
    ).toBe("cat");
  }
);

it.each([
  [{ content: "以下是描述：一只猫" }, "LLM_RESULT_INVALID"],
  [
    { content: '{"description":"cat","comment":"extra"}' },
    "LLM_RESULT_INVALID",
  ],
  [{ content: '{"description":42}' }, "LLM_RESULT_INVALID"],
  [{ content: '{"description":""}' }, "LLM_RESULT_EMPTY"],
  [{ content: "" }, "LLM_RESULT_EMPTY"],
  [
    { content: '{"description":"cat"}', finishReason: "length" },
    "LLM_RESULT_TRUNCATED",
  ],
  [
    { content: '{"description":"cat"}', finishReason: "max_tokens" },
    "LLM_RESULT_TRUNCATED",
  ],
  [{ content: "", finishReason: "content_filter" }, "LLM_RESULT_FILTERED"],
  [
    { content: '{"description":"cat"}', finishReason: "incomplete" },
    "LLM_RESULT_INCOMPLETE",
  ],
  [
    { content: '{"description":"cat"}', refusal: "refused" },
    "LLM_RESULT_REFUSED",
  ],
] satisfies [LlmResponse, keyof typeof llmResultErrorMessages][])(
  "rejects unusable results with a distinct reason: %j (%s)",
  (response, code) => {
    let failure: unknown;
    try {
      fixture().complete(response);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code });
    // Channel wrappers can replace the top-level message; the result reason must survive.
    expect(
      describeLlmError(
        Object.assign(new Error("channel failed"), { cause: failure })
      )
    ).toMatchObject({ code, summary: llmResultErrorMessages[code] });
  }
);

it("accepts empty transcription and fenced JSON without changing whitespace inside the result", () => {
  const prepared = fixture({ textResult: { ...contract, allowEmpty: true } });
  expect(prepared.complete({ content: '{"description":""}' }).content).toBe("");
  expect(
    prepared.complete({
      content: '```json\n{"description":"  原文\\n末尾  "}\n```',
    }).content
  ).toBe("  原文\n末尾  ");
});

it("streams only the selected string across arbitrary escape and Unicode boundaries", () => {
  const raw =
    '{"description":"line\\n\\\"quote\\\" \\\\路径 \\uD83D\\uDE00\\t完成"}';
  const expected = JSON.parse(raw).description;
  for (let split = 0; split <= raw.length; split++) {
    const seen = vi.fn();
    const frames = vi.fn();
    const prepared = fixture(
      { stream: true, onStream: seen, onResponseChunk: frames },
      false
    );
    for (const chunk of [raw.slice(0, split), raw.slice(split)]) {
      prepared.request.onStream?.(chunk);
      prepared.request.onResponseChunk?.({ content: chunk });
    }
    expect(seen.mock.calls.flat().join("")).toBe(expected);
    expect(prepared.complete({ content: raw }).content).toBe(expected);
    expect(seen.mock.calls.flat().join("")).toBe(expected);
    expect(
      frames.mock.calls.map(([frame]) => frame.content ?? "").join("")
    ).toBe(expected);
    expect(prepared.request.tools).toBeUndefined();
  }
});

it("flushes a complete response when the provider omitted string callbacks and rejects mismatched final content", () => {
  const seen = vi.fn();
  const frames = vi.fn();
  const prepared = fixture({
    stream: true,
    onStream: seen,
    onResponseChunk: frames,
  });
  prepared.complete({ content: '{"description":"完整结果"}' });
  expect(seen).toHaveBeenCalledExactlyOnceWith("完整结果");
  expect(frames).toHaveBeenCalledExactlyOnceWith({ content: "完整结果" });
  const mismatch = fixture({ stream: true, onStream: vi.fn() });
  mismatch.request.onStream?.('{"description":"old');
  expect(() => mismatch.complete({ content: '{"description":"new"}' })).toThrow(
    expect.objectContaining({ code: "LLM_RESULT_INCONSISTENT" })
  );
});

it.each(["text", "frames"])(
  "decodes tool arguments with only the %s callback and keeps escapes across byte boundaries",
  (callback) => {
    const seen = vi.fn();
    const prepared = fixture(
      {
        stream: true,
        ...(callback === "text"
          ? { onStream: seen }
          : { onResponseChunk: seen }),
      },
      true
    );
    const raw = '{"description":"首段\\n\\uD83D\\uDE00\\\"结尾\\\""}';
    prepared.request.onResponseChunk?.({
      toolCallDeltas: [{ index: 2, name: "submit_asset_description" }],
    });
    for (const char of raw)
      prepared.request.onResponseChunk?.({
        toolCallDeltas: [{ index: 2, arguments: char }],
      });
    const content = () =>
      seen.mock.calls
        .map(([value]) => (callback === "text" ? value : (value.content ?? "")))
        .join("");
    expect(content()).toBe(JSON.parse(raw).description);
    prepared.complete({
      content: "说明",
      toolCalls: [
        {
          id: "r",
          type: "function",
          function: { name: "submit_asset_description", arguments: raw },
        },
      ],
    });
    expect(content()).toBe(JSON.parse(raw).description);
  }
);

it.each(["gemini", "vertexai"] as const)(
  "keeps streaming text JSON for %s function arguments aggregated as objects",
  (type) => {
    const seen = vi.fn();
    const original = fixture({ stream: true, onStream: seen }, true).original;
    const prepared = prepareResultContract(
      original,
      { type },
      { id: "model", name: "model", capabilities: { toolUse: true } }
    );
    prepared.request.onStream?.('{"description":"首段');
    expect(seen).toHaveBeenCalledExactlyOnceWith("首段");
    expect(prepared.request.responseFormat?.type).toBe("json_schema");
  }
);

it("keeps application submission rules in the system message and hides provider JSON parts", () => {
  const system = {
    role: "system" as const,
    content: "Only output the description.",
  };
  const onResponseChunk = vi.fn();
  const prepared = fixture({
    messages: [system, { role: "user", content: "Describe" }],
    onResponseChunk,
  });
  expect(system.content).toBe("Only output the description.");
  expect(prepared.request.messages?.[0]).toMatchObject({
    role: "system",
    content: expect.stringContaining("应用结果提交协议"),
  });
  prepared.request.onResponseChunk?.({
    content: '{"description":"正文"}',
    partEvents: [
      { type: "part-delta", partId: "p", delta: '{"description":"正文"}' },
    ],
  });
  expect(onResponseChunk.mock.calls[0][0]).toMatchObject({ content: "正文" });
  expect(onResponseChunk.mock.calls[0][0].partEvents).toBeUndefined();
});

it("preserves the full frozen prefix for context summary requests", () => {
  const messages: LlmRequestOptions["messages"] = [
    { role: "system", content: "Frozen system context" },
    { role: "user", content: "Previous task" },
    { role: "assistant", content: "Previous answer" },
    { role: "user", content: "Summarize this context" },
  ];
  const prepared = fixture({
    messages,
    textResult: { ...contract, preserveMessagePrefix: true },
  });
  expect(prepared.request.messages?.slice(0, messages.length)).toEqual(
    messages
  );
  expect(prepared.request.messages?.[messages.length]?.role).toBe("user");
});

it.each([false, true])(
  "submits structured JSON results with schema or tools (tool use: %s)",
  (toolUse) => {
    const schema = {
      type: "object",
      additionalProperties: false,
      properties: { tags: { type: "array", items: { type: "string" } } },
      required: ["tags"],
    };
    const prepared = fixture(
      {
        textResult: undefined,
        jsonResult: { name: "tags", description: "核心标签", schema },
        stream: false,
      },
      toolUse
    );
    const value = { tags: ["a", "中文"] };
    expect(
      prepared.complete(
        toolUse
          ? {
              content: "Submitted",
              finishReason: "tool_calls",
              toolCalls: [
                {
                  id: "r",
                  type: "function",
                  function: {
                    name: "submit_tags",
                    arguments: JSON.stringify(value),
                  },
                },
              ],
            }
          : { content: JSON.stringify(value) }
      ).content
    ).toBe(JSON.stringify(value));
    if (toolUse)
      expect(prepared.request.tools?.[0].function.parameters).toBe(schema);
    else expect(prepared.request.messages?.[0].content).toContain('"tags"');
    expect(() =>
      fixture({
        textResult: undefined,
        jsonResult: { name: "tags", description: "标签", schema },
        stream: true,
      })
    ).toThrow();
  }
);
