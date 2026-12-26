// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";

/** Generation output IDs are ordered from the initial output to the final reply. */
export function readCompanionResult(
  generation: { nodeIds: readonly string[] } | undefined,
  nodes: Record<string, ChatMessageNode> | undefined
):
  | { kind: "available"; nodeId: string; text: string }
  | { kind: "missing" | "empty" } {
  if (!generation?.nodeIds.length) return { kind: "missing" };
  for (let i = generation.nodeIds.length - 1; i >= 0; i--) {
    const node = nodes?.[generation.nodeIds[i]];
    // A removed output might have been the final assistant reply. Stop here.
    if (!node) return { kind: "missing" };
    if (node.role === "assistant") {
      const text = getMessageText(node);
      return text.trim()
        ? { kind: "available", text, nodeId: node.id }
        : { kind: "empty" };
    }
  }
  return { kind: "empty" };
}
