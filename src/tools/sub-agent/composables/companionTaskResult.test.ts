// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { readCompanionResult } from "./companionTaskResult";

function reply(id: string, content: string): ChatMessageNode {
  return {
    id,
    parentId: null,
    childrenIds: [],
    role: "assistant",
    content: textMessageParts(content),
    status: "complete",
  };
}

test("each task reads its own current final reply in a reused child conversation", () => {
  const a = { nodeIds: ["a-preface", "a-final"] };
  const b = { nodeIds: ["b-final"] };
  const nodes = {
    "a-preface": reply("a-preface", "I will check this."),
    "a-final": reply("a-final", "Edited delivery for A"),
    "b-final": reply("b-final", "Delivery for B"),
  };
  expect(readCompanionResult(a, nodes)).toEqual({
    kind: "available",
    text: "Edited delivery for A",
    nodeId: "a-final",
  });
  expect(readCompanionResult(b, nodes)).toEqual({
    kind: "available",
    text: "Delivery for B",
    nodeId: "b-final",
  });
  const { "a-final": _deleted, ...remaining } = nodes;
  expect(readCompanionResult(a, remaining)).toEqual({ kind: "missing" });
});
