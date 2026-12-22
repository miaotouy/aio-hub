// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { assertAssembledChatBudget, createTokenLimiter } from "./token-limiter";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { LlmReasoningArtifact } from "../../../../llm-apis/types";
import { calculator, tokenPorts } from "../__tests__/ports";

const limiter = createTokenLimiter(tokenPorts);

function history(id: string, content: string): ProcessableMessage {
  return {
    role: "user",
    sourceType: "session_history",
    sourceId: id,
    content,
  };
}
function context(messages: PipelineContext["messages"], autoTrim?: boolean) {
  return {
    agentConfig: {
      modelId: "unknown",
      parameters:
        autoTrim === undefined
          ? {}
          : { contextManagement: { enabled: autoTrim, maxContextTokens: 0 } },
    },
    messages,
    logs: [],
    sharedData: new Map<string, unknown>([
      ["requestBudget", { requiredHistoryIds: new Set(["current"]) }],
    ]),
  } as unknown as PipelineContext;
}

it("falls back to an input budget and drops old history while preserving current input", async () => {
  const current = history("current", "current question");
  const input = context([history("old", "x".repeat(32_000)), current]);
  await limiter.execute(input);
  expect(input.messages).toEqual([expect.objectContaining(current)]);
  await expect(
    assertAssembledChatBudget(input, calculator)
  ).resolves.toBeUndefined();
});

it("charges live native tool results against the model budget even with automatic trimming disabled", async () => {
  const input = context(
    [
      history("current", "12345"),
      {
        ...history("result", "456"),
        role: "tool",
        nativeToolExchange: {
          messages: [{ role: "tool", content: "123" }],
          appendAttachments: true,
        },
      },
    ],
    false
  );
  input.sharedData.set("model", { tokenLimits: { contextLength: 10 } });
  input.sharedData.set("requestBudget", {
    requiredHistoryIds: new Set(["current", "result"]),
  });
  await limiter.execute(input);
  await expect(assertAssembledChatBudget(input, calculator)).rejects.toThrow(
    "超过 10 Token"
  );
  expect(input.sharedData.get("inputBreakdown")).toMatchObject({
    user: 5,
    exchange: 6,
  });
});

it("offers the complete assembled request to the generation owner before trimming or rejecting it", async () => {
  const old = history("old", "evidence".repeat(10));
  const input = context([old, history("current", "task")]);
  input.sharedData.set("model", { tokenLimits: { contextLength: 10 } });
  let observed = false;
  input.sharedData.get("requestBudget").beforeLimit = async (
    assembled: PipelineContext,
    usage: { tokens: number; limit: number }
  ) => {
    observed = true;
    expect(assembled.messages[0]).toBe(old);
    expect(usage).toEqual({ tokens: 84, limit: 10 });
    throw new Error("owner compaction");
  };
  await limiter.execute(input);
  await expect(assertAssembledChatBudget(input, calculator)).rejects.toThrow(
    "owner compaction"
  );
  expect(observed).toBe(true);
});

const artifact: LlmReasoningArtifact = {
  provider: "openai",
  kind: "response.output_item",
  replayPolicy: "always",
  payload: { id: "reasoning" },
};
const preset = (id: string, content: string): ProcessableMessage => ({
  role: "system",
  content,
  sourceType: "agent_preset",
  sourceId: id,
});
function budgetContext(
  messages: ProcessableMessage[],
  budget: number,
  retainedCharacters = 0
) {
  return {
    messages,
    agentConfig: {
      modelId: "model",
      parameters: {
        contextManagement: {
          enabled: true,
          maxContextTokens: budget,
          retainedCharacters,
        },
      },
    },
    sharedData: new Map(),
    logs: [],
  } as unknown as PipelineContext;
}
describe("token limiter selection", () => {
  it("优先保留预设与最新历史，保持交错顺序和节省量", async () => {
    const ctx = budgetContext(
      [
        history("old", "12345"),
        preset("p1", "p"),
        history("latest", "1234"),
        preset("p2", "q"),
      ],
      10
    );
    await limiter.execute(ctx);
    expect(ctx.messages.map((m) => m.sourceId)).toEqual(["p1", "latest", "p2"]);
    expect(ctx.sharedData.get("tokenLimiterStats")).toMatchObject({
      finalHistoryCount: 1,
      presetTokens: 2,
      historyTokens: 4,
      savedTokens: 5,
      savedChars: 5,
      originalTotalChars: 11,
    });
  });
  it("truncates ordered content within a body block and drops an oversized native replay item as a unit", async () => {
    const suffix = "\n...(已截断)";
    const prior = {
      ...history("old", "x".repeat(40)),
      reasoningArtifacts: [artifact],
    };
    const candidate = history("partial", "");
    candidate.content = [
      { id: "a", type: "text", text: "ab" },
      { id: "r", type: "reasoning", text: "r" },
      { id: "b", type: "text", text: "c".repeat(30) },
      { id: "end", type: "reasoning", text: "after cutoff" },
    ];
    const ctx = budgetContext(
      [prior, candidate, preset("p", "p"), history("latest", "new")],
      8 + suffix.length,
      3
    );
    await limiter.execute(ctx);
    expect(ctx.messages.map((m) => m.sourceId)).toEqual([
      "partial",
      "p",
      "latest",
    ]);
    expect(ctx.messages[0].content).toEqual([
      { id: "a", type: "text", text: "ab" },
      { id: "r", type: "reasoning", text: "r" },
      { id: "b", type: "text", text: "c" + suffix },
    ]);
    expect(ctx.messages[0].reasoningContent).toBe("r");
    expect(prior.reasoningArtifacts).toEqual([artifact]);
    expect(ctx.sharedData.get("reasoningArtifactsDropped")).toEqual([
      expect.objectContaining({ sourceId: "old" }),
    ]);
  });
  it("预设耗尽预算时保留预设并记录历史回放丢弃", async () => {
    const p = preset("p", "long");
    const ctx = budgetContext(
      [{ ...history("old", "xx"), reasoningArtifacts: [artifact] }, p],
      2
    );
    await limiter.execute(ctx);
    expect(ctx.messages).toEqual([p]);
    expect(ctx.sharedData.get("reasoningArtifactsDropped")).toEqual([
      expect.objectContaining({ sourceId: "old", artifactCount: 1 }),
    ]);
  });
});
