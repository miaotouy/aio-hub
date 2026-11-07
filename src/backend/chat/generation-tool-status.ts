// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
/** Persist terminal audit state together with the owned generation node. */
export function settleGenerationToolCalls(
  node: ChatMessageNode,
  status: "cancelled" | "interrupted" | "error",
  reason: string
) {
  if (node.role !== "tool") return;
  for (const call of node.metadata?.toolCalls ?? []) {
    if (!["pending", "executing", "awaiting_approval"].includes(call.status))
      continue;
    call.status = status === "cancelled" ? "cancelled" : "error";
    call.resultMetadata = {
      ...call.resultMetadata,
      failureType: status.toUpperCase(),
      message: reason,
    };
  }
}
