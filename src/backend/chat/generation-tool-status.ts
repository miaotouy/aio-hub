// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "../../shared/chat/types/message";
/** Persist terminal audit state together with the owned generation node. */
export function settleGenerationToolCalls(
  node: ChatMessageNode,
  status: "cancelled" | "interrupted" | "error",
  reason: string,
  parent?: ChatMessageNode
) {
  if (node.role !== "tool") return;
  for (const [index, call] of (node.metadata?.toolCalls ?? []).entries()) {
    if (!["pending", "executing", "awaiting_approval"].includes(call.status))
      continue;
    call.status = status === "cancelled" ? "cancelled" : "error";
    const request = parent?.metadata?.toolCallsRequested?.[index];
    if (request && request.requestId === call.requestId) {
      request.status = call.status;
      request.error = reason;
    }
    call.resultMetadata = {
      ...call.resultMetadata,
      failureType: status.toUpperCase(),
      message: reason,
    };
  }
}
