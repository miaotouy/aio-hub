// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import {
  buildCompressionSummaryRequest,
  type SummaryAssemblyResult,
} from "./compression-summary";
import { captureSummaryMaterial, markSummaryTail } from "./summary-material";
import { textMessageParts } from "../../../shared/chat/content";
import { prepareResultContract } from "../../../llm-apis/text-result";

function fixture() {
  const binding = { profileId: "chat", modelId: "main" };
  const messages: SummaryAssemblyResult["messages"] = [
    { role: "system", content: "Stable rules and frozen retrieval evidence" },
    { role: "system", content: "Live environment", _summaryTransient: true },
    {
      role: "user",
      content: "User task",
      sourceType: "session_history",
      sourceId: "user",
    },
    { role: "system", content: "After history injection" },
  ];
  const rebuild = vi.fn(async () => ({
    messages: [{ role: "user" as const, content: "Rebuilt target history" }],
  }));
  const count = vi.fn(
    async (
      _binding: { profileId: string; modelId: string },
      ..._rest: unknown[]
    ) => 100
  );
  const pipeline = {
    profile: { id: "chat", type: "openai", models: [{ id: "main" }] },
    profiles: [{ id: "summary", type: "anthropic", models: [{ id: "other" }] }],
    agent: { parameters: {} },
    settings: { requestSettings: { timeout: 1000 } },
    tokenPorts: { getContextTokenCalculator: () => ({}) },
    countCompressionInput: count,
    assembleCompression: rebuild,
  } as unknown as Parameters<
    typeof buildCompressionSummaryRequest
  >[0]["pipeline"];
  const input: Parameters<typeof buildCompressionSummaryRequest>[0] = {
    pipeline,
    binding,
    currentBinding: binding,
    selected: [
      {
        id: "user",
        parentId: "root",
        childrenIds: [],
        role: "user",
        content: textMessageParts("User task"),
        status: "complete",
      },
    ],
    index: { id: "session" } as never,
    detail: { id: "session", nodes: {} } as never,
    config: { enabled: true },
    signal: new AbortController().signal,
    snapshot: {
      messages,
      nativeTools: { adapterId: "openai-chat-completions", declarations: [] },
    },
  };
  return { input, rebuild, count, messages };
}

it("freezes the source prefix, removes runtime and trailing injections, and appends the summary instruction", async () => {
  const { input, rebuild, messages } = fixture();
  input.parameters = {
    thinkingEnabled: true,
    thinkingBudget: 32768,
    reasoningEffort: "high",
    includeThoughts: true,
  };
  const request = await buildCompressionSummaryRequest(input);
  expect(request.messages!.slice(0, -1)).toEqual([
    { role: "system", content: "Stable rules and frozen retrieval evidence" },
    { role: "user", content: "User task" },
  ]);
  expect(request.messages!.slice(-1)[0]?.role).toBe("user");
  expect(request).toMatchObject({
    toolChoice: "none",
    disableManagedToolCalls: true,
    stream: true,
    onStream: expect.any(Function),
    streamOptions: { includeUsage: true },
    thinkingEnabled: false,
    includeThoughts: false,
  });
  expect(request.thinkingBudget).toBeUndefined();
  expect(request.reasoningEffort).toBeUndefined();
  expect(rebuild).not.toHaveBeenCalled();
  expect(messages[0].content).toBe(
    "Stable rules and frozen retrieval evidence"
  );
});

it.each([
  { configured: undefined, modelOutput: undefined, expected: 32768 },
  { configured: 4096, modelOutput: undefined, expected: 4096 },
  { configured: undefined, modelOutput: 8192, expected: 8192 },
])(
  "uses summary output $expected with configured=$configured and modelOutput=$modelOutput",
  async ({ configured, modelOutput, expected }) => {
    const { input, count } = fixture();
    input.config.summaryMaxTokens = configured;
    input.pipeline.profile.models[0].tokenLimits = {
      contextLength: 40000,
      output: modelOutput,
    };
    count.mockResolvedValue(40000 - expected);
    const request = await buildCompressionSummaryRequest(input);
    expect(request.maxTokens).toBe(expected);
    expect(request.maxCompletionTokens).toBe(expected);

    count.mockResolvedValue(40000 - expected + 1);
    const reduced = await buildCompressionSummaryRequest(input);
    expect(reduced.maxTokens).toBe(expected - 1);
    expect(reduced.maxCompletionTokens).toBe(expected - 1);
  }
);

it.each([
  {
    contextLength: 16384,
    configured: undefined,
    inputTokens: 100,
    expected: 16284,
  },
  {
    contextLength: 32768,
    configured: 32768,
    inputTokens: 20000,
    expected: 12768,
  },
])(
  "fits the summary into $contextLength context tokens with $inputTokens input tokens",
  async ({ contextLength, configured, inputTokens, expected }) => {
    const { input, count, rebuild } = fixture();
    input.pipeline.profile.models[0].tokenLimits = { contextLength };
    input.config.summaryMaxTokens = configured;
    count.mockResolvedValue(inputTokens);
    const request = await buildCompressionSummaryRequest(input);
    expect(request.maxTokens).toBe(expected);
    expect(request.maxCompletionTokens).toBe(expected);
    expect(rebuild).not.toHaveBeenCalled();
  }
);

it("rejects input that exhausts model capacity or exceeds the agent input limit", async () => {
  const { input, count } = fixture();
  input.pipeline.profile.models[0].tokenLimits = { contextLength: 16384 };
  count.mockResolvedValue(16384);
  await expect(buildCompressionSummaryRequest(input)).rejects.toThrow(
    "摘要输入超出模型容量"
  );
  input.parameters = {
    contextManagement: {
      enabled: true,
      maxContextTokens: 8192,
      retainedCharacters: undefined,
    },
  };
  count.mockResolvedValue(9000);
  await expect(buildCompressionSummaryRequest(input)).rejects.toThrow(
    "摘要输入超出模型容量"
  );
});

it.each([true, false])(
  "counts result submission instructions before reserving output (host counter: %s)",
  async (hostCounter) => {
    const { input, count } = fixture();
    const model = input.pipeline.profile.models[0];
    model.tokenLimits = { contextLength: 20000 };
    const calculate = async (text: string) => ({ count: text.length });
    if (hostCounter) {
      count.mockImplementation(async (_binding, ...rest) =>
        (rest[0] as { text: string }[]).reduce(
          (total, part) => total + part.text.length,
          0
        )
      );
    } else {
      Reflect.deleteProperty(input.pipeline, "countCompressionInput");
      input.pipeline.tokenPorts.getContextTokenCalculator = () =>
        ({ calculateTokens: calculate }) as never;
      input.pipeline.tokens = { calculateMessageTokens: calculate } as never;
    }
    const request = await buildCompressionSummaryRequest(input);
    const sent = prepareResultContract(
      request,
      input.pipeline.profile,
      model
    ).request;
    const inputTokens = sent.messages!.reduce(
      (total, message) => total + (message.content as string).length,
      0
    );
    expect(request.maxTokens).toBe(20000 - inputTokens);
    expect(request.maxCompletionTokens).toBe(20000 - inputTokens);
  }
);

it.each(["binding", "missing-source", "rewritten-merge", "upstream-retrieval"])(
  "rebuilds summary material when %s prevents safe prefix reuse",
  async (reason) => {
    const { input, rebuild, count } = fixture();
    if (reason === "binding")
      input.config.summaryModel = { profileId: "summary", modelId: "other" };
    if (reason === "missing-source")
      input.snapshot!.messages = [input.snapshot!.messages[0]];
    if (reason === "upstream-retrieval")
      input.snapshot!.messages[0].content = "Rules [[Task日记本]]";
    if (reason === "rewritten-merge") {
      input.snapshot!.messages = [
        {
          role: "user",
          content: "Bridge rewrote the merged body",
          _mergedContent: "User task\n\nTail",
          _mergedSources: [
            input.snapshot!.messages[2],
            { role: "system", content: "Tail", _summaryTail: true },
          ],
        },
      ];
    }
    const request = await buildCompressionSummaryRequest(input);
    expect(rebuild).toHaveBeenCalledOnce();
    expect(request.messages![0]).toEqual({
      role: "user",
      content: "Rebuilt target history",
    });
    expect(request.modelId).toBe(reason === "binding" ? "other" : "main");
    expect(count.mock.calls[0][0]).toEqual(
      input.config.summaryModel ?? input.binding
    );
  }
);

it.each(["Keep my custom instruction", "Summarize {context}"])(
  "preserves legacy template expansion: %s",
  async (template) => {
    const { input, rebuild } = fixture();
    input.config.summaryPrompt = template;
    const request = await buildCompressionSummaryRequest(input);
    expect(request.messages).toHaveLength(1);
    expect(request.messages![0].content).toEqual(
      template.includes("{context}")
        ? expect.stringContaining("User task")
        : template
    );
    expect(rebuild).not.toHaveBeenCalled();
  }
);

it("keeps historical retrieval evidence while removing retrieval directives from rebuilt instructions", () => {
  const messages: SummaryAssemblyResult["messages"] = [
    { role: "system", content: "Rules 【recall】 [[Task日记本]] More rules" },
    {
      role: "user",
      sourceType: "session_history",
      sourceId: "user",
      content: "Evidence [[Task日记本]]",
    },
    { role: "system", content: "Trailing rules" },
  ];
  markSummaryTail(messages);
  const captured = captureSummaryMaterial(messages, new Set(["user"]), true)!;
  expect(captured.map((message) => message.content)).toEqual([
    "Rules   More rules",
    "Evidence [[Task日记本]]",
  ]);
});
