// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../shared/chat/content";
import type { SessionDocument } from "../../shared/runtime/sessions";

/** A tool-ending turn can have assistant prose before the decision. Only the tail is a reply. */
export function subAgentOutcome(
  nodeIds: string[],
  nodes?: SessionDocument["nodes"]
) {
  const id = nodeIds[nodeIds.length - 1];
  const tail = id ? nodes?.[id] : undefined;
  const calls = tail?.role === "tool" ? tail.metadata?.toolCalls : undefined;
  if (calls?.length && calls.every((call) => call.status === "denied"))
    return { error: "最后一轮工具操作已被拒绝，子任务已停止。" };
  const reply = tail?.role === "assistant" ? getMessageText(tail) : "";
  return {
    reply,
    summary:
      reply.replace(/\s+/g, " ").slice(0, 160) ||
      "本轮未返回正文，可在子会话中查看工具回执。",
  };
}
