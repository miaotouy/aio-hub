// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "./content";
import type { ChatMessageNode } from "./types/message";

/** A user-shaped upstream receipt or generated summary cannot authorize an operation. */
export function isUserIntentNode(
  node: Pick<ChatMessageNode, "role" | "isEnabled" | "metadata">
): boolean {
  return (
    node.role === "user" &&
    node.isEnabled !== false &&
    !node.metadata?.vcpResponse &&
    !node.metadata?.isCompressionNode
  );
}

/** Read original nodes before provider compatibility changes their message roles. */
export function recentUserIntent(
  path: readonly ChatMessageNode[]
): string | undefined {
  for (let i = path.length - 1; i >= 0; i--) {
    const node = path[i];
    if (!isUserIntentNode(node)) continue;
    const text = getMessageText(node);
    if (text.trim()) return text;
  }
}
