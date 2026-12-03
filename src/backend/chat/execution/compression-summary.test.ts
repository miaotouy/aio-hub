// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import {
  buildCompressionSummaryRequest,
  type SummaryAssemblyResult,
} from "./compression-summary";
import { captureSummaryMaterial, markSummaryTail } from "./summary-material";
import { textMessageParts } from "../../../shared/chat/content";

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
