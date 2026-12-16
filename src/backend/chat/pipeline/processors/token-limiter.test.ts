// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { assertAssembledChatBudget, createTokenLimiter } from "./token-limiter";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const count = async (text: string) => ({
  count: text.length,
  isEstimated: false,
  tokenizerName: "fixture",
});
const calculator = { calculateTokens: count, calculateMessageTokens: count };
const limiter = createTokenLimiter({
  logger,
  getContextTokenCalculator: () => calculator,
});

function history(id: string, content: string) {
  return {
    role: "user" as const,
    sourceType: "session_history" as const,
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
  const input = context([
    history("current", "12345"),
    {
      ...history("result", ""),
      role: "tool",
      nativeToolExchange: { messages: [{ role: "tool", content: "123456" }] },
    },
  ], false);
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
