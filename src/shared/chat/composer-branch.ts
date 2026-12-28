// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "./session";

/** Track authored edits and moves on this path, independent of stream chunks or title changes. */
export function composerPath(detail: ChatSessionDetail, target: string) {
  const path: [string, string | null, boolean][] = [];
  for (let node = detail.nodes[target]; node;) {
    if (!node.metadata?.isCompressionNode)
      path.push([node.id, node.updatedAt ?? null, node.isEnabled !== false]);
    if (!node.parentId) break;
    node = detail.nodes[node.parentId];
  }
  return path;
}
