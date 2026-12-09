// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { CompressionContextCache } from "./compression-context-cache";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import type { SummaryAssemblyInput } from "./compression-summary";
import { textMessageParts } from "../../../shared/chat/content";

it("reuses sent material for appended history, rejects edited sources and separates bindings", () => {
  const cache = new CompressionContextCache();
  const node = {
    id: "u",
    parentId: "root",
    childrenIds: [],
    role: "user",
    content: textMessageParts("Task"),
    status: "complete",
  };
  const context = {
    agentConfig: {
      id: "agent",
      parameters: {
        thinkingEnabled: true,
        contextCompression: { enabled: true },
      },
    },
    detail: { id: "session", nodes: { u: node } },
    messages: [
      { role: "system", content: "Frozen dynamic head" },
      {
        role: "user",
        content: "Task",
        sourceType: "session_history",
        sourceId: "u",
      },
    ],
  } as unknown as PipelineContext;
  const input = {
    binding: { profileId: "profile", modelId: "model" },
    detail: context.detail,
    selected: [node],
  } as unknown as SummaryAssemblyInput;
  cache.remember(context, { ...input.binding, thinkingEnabled: true });
  context.messages[0].content = "Mutated live head";
  expect(cache.read(input, "agent")?.messages[0].content).toBe(
    "Frozen dynamic head"
  );
  expect(
    cache.read(
      { ...input, binding: { ...input.binding, modelId: "other" } },
      "agent"
    )
  ).toBeUndefined();
  expect(cache.read(input, "other-agent")).toBeUndefined();
  input.selected.push({
    ...input.selected[0],
    id: "reply",
    parentId: "u",
    role: "assistant",
  });
  expect(cache.read(input, "agent")?.parameters?.thinkingEnabled).toBe(true);
  node.content = textMessageParts("Edited task");
  expect(cache.read(input, "agent")).toBeUndefined();
});
