// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "./content";
import { isUserIntentNode } from "./user-intent";
import type { ChatMessageNode } from "./types/message";

export interface ApprovalContextExcerpt {
  messageId: string;
  text: string;
  truncated?: boolean;
}

/** Original user instructions and supporting observations retain separate provenance. */
export interface ApprovalConversationContext {
  userMessages: ApprovalContextExcerpt[];
  recentActivity: Array<
    ApprovalContextExcerpt & {
      source: "assistant" | "tool" | "summary";
      toolName?: string;
    }
  >;
  omittedUserMessages: number;
}

export function clipApprovalText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n…[中间内容已截取]…\n";
  const available = Math.max(0, limit - marker.length);
  if (!available) return marker.slice(0, limit);
  const head = Math.ceil(available * 0.75);
  const tail = available - head;
  return text.slice(0, head) + marker + (tail ? text.slice(-tail) : "");
}

/** Read only the owning branch; retain its first instruction and recent amendments. */
export function buildApprovalConversation(
  path: readonly ChatMessageNode[]
): ApprovalConversationContext | undefined {
  const users = path.filter(
    (node) => isUserIntentNode(node) && getMessageText(node).trim()
  );
  if (!users.length) return undefined;
  const selected = users.length > 6 ? [users[0], ...users.slice(-5)] : users;
  const userMessages: ApprovalContextExcerpt[] = [];
  for (let index = 0; index < selected.length; index++) {
    const node = selected[index];
    const original = getMessageText(node);
    const limit =
      selected.length === 1
        ? 8_000
        : index === 0 || index === selected.length - 1
          ? 3_000
          : 500;
    const text = clipApprovalText(original, limit);
    userMessages.push({
      messageId: node.id,
      text,
      ...(text !== original ? { truncated: true } : {}),
    });
  }
  const candidates: Array<
    ApprovalConversationContext["recentActivity"][number] & { index: number }
  > = [];
  for (let index = path.length - 1; index >= 0; index--) {
    const node = path[index];
    if (node.isEnabled === false || isUserIntentNode(node)) continue;
    const source = node.metadata?.isCompressionNode
      ? "summary"
      : node.role === "tool" || node.metadata?.vcpResponse
        ? "tool"
        : node.role === "assistant"
          ? "assistant"
          : undefined;
    if (!source) continue;
    const original = getMessageText(node)
      .replace(/<<<\[TOOL_REQUEST\]>>>[\s\S]*?<<<\[END_TOOL_REQUEST\]>>>/g, "")
      .trim();
    if (!original) continue;
    candidates.push({
      index,
      messageId: node.id,
      source,
      text: original,
      ...(node.metadata?.toolCall?.toolName
        ? { toolName: node.metadata.toolCall.toolName }
        : {}),
    });
    // Keep the latest step explanation even after several tool receipts.
    if (
      candidates.length >= 4 &&
      candidates.some((entry) => entry.source === "assistant")
    )
      break;
  }
  const latestAssistant = candidates.find(
    (entry) => entry.source === "assistant"
  );
  const prioritized = latestAssistant
    ? [
        latestAssistant,
        ...candidates.filter((entry) => entry !== latestAssistant).slice(0, 3),
      ]
    : candidates.slice(0, 4);
  let activityBudget = 2_000;
  const recentActivity = prioritized
    .map((entry) => {
      const text = clipApprovalText(entry.text, Math.min(800, activityBudget));
      activityBudget -= text.length;
      return {
        ...entry,
        text,
        ...(text !== entry.text ? { truncated: true } : {}),
      };
    })
    .filter((entry) => entry.text.trim())
    .sort((a, b) => a.index - b.index)
    .map(({ index: _index, ...entry }) => entry);
  return {
    userMessages,
    recentActivity,
    omittedUserMessages: users.length - selected.length,
  };
}
