// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "./types/message";

/** The same compression projection is used by loading, budgeting and continuation. */
export function effectiveChatHistory(path: readonly ChatMessageNode[]) {
  const hidden = new Set<string>();
  for (const node of path)
    if (node.isEnabled !== false && node.metadata?.isCompressionNode)
      for (const id of node.metadata.compressedNodeIds ?? []) hidden.add(id);
  return path.filter(
    (node) => node.isEnabled !== false && !hidden.has(node.id)
  );
}

export function requiredChatHistoryIds(path: readonly ChatMessageNode[]) {
  const history = effectiveChatHistory(path);
  let start = history.length - 1;
  while (
    start > 0 &&
    history[start].role !== "user" &&
    !history[start].metadata?.isCompressionNode
  )
    start--;
  return new Set(history.slice(Math.max(0, start)).map(({ id }) => id));
}

/** Include the originals represented by an older checkpoint when replacing it. */
export function compressionCoveredIds(nodes: readonly ChatMessageNode[]) {
  return [
    ...new Set(
      nodes.flatMap((node) => [
        node.id,
        ...(node.metadata?.compressedNodeIds ?? []),
      ])
    ),
  ];
}
