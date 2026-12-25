// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "./session";
import type { ChatMessageNode } from "./types/message";
import { visitSessionMessageNodes } from "./content";

/** The range selector and reader share the same visible, uncompressed path. */
export function getBranchExportPath(
  detail: ChatSessionDetail,
  nodeId: string,
  includeHidden = false
): ChatMessageNode[] {
  const path: ChatMessageNode[] = [];
  const seen = new Set<string>();
  for (let id: string | null = nodeId; id !== null;) {
    const node: ChatMessageNode | undefined = detail.nodes[id];
    if (!node || seen.has(id))
      throw new Error("导出消息路径已变化，请重新选择消息");
    seen.add(id);
    path.unshift(node);
    id = node.parentId;
  }
  const hidden = new Set(
    includeHidden
      ? []
      : path.flatMap((node) =>
          node.metadata?.isCompressionNode && node.isEnabled !== false
            ? (node.metadata.compressedNodeIds ?? [])
            : []
        )
  );
  return path.filter(
    (node) => node.id !== detail.rootNodeId && !hidden.has(node.id)
  );
}

/** Match the reading order, including branch boundaries, in the picker and the reader. */
export function getSessionExportTree(
  detail: ChatSessionDetail,
  includeHidden = false
) {
  // 收集全树中所有被压缩隐藏的节点 ID
  const allHiddenNodeIds = new Set<string>();
  if (!includeHidden)
    Object.values(detail.nodes).forEach((node) => {
      if (
        node.metadata?.isCompressionNode &&
        node.metadata.compressedNodeIds &&
        node.isEnabled !== false
      ) {
        node.metadata.compressedNodeIds.forEach((id) =>
          allHiddenNodeIds.add(id)
        );
      }
    });

  function* orderedNodes() {
    const pending = [detail.rootNodeId];
    while (pending.length) {
      const node = detail.nodes[pending.pop()!];
      if (!node) continue;
      if (node.id !== detail.rootNodeId) yield node;
      for (let i = node.childrenIds.length - 1; i >= 0; i--)
        pending.push(node.childrenIds[i]);
    }
  }
  return { orderedNodes, allHiddenNodeIds };
}

/** Work on a copy so export preferences never alter saved or undoable messages. */
export function filterSessionExportReasoning(
  detail: ChatSessionDetail,
  includeReasoning = true
): ChatSessionDetail {
  if (includeReasoning) return detail;
  const copy = structuredClone(detail);
  visitSessionMessageNodes(copy, (node) => {
    const content = node.content;
    node.content = node.content.filter((part) => part.type !== "reasoning");
    if (!node.metadata) return;
    for (const batch of node.metadata.hostedVcpBatches ?? [])
      batch.afterParts = content
        .slice(0, batch.afterParts)
        .filter((part) => part.type !== "reasoning").length;
    for (const key of Object.keys(node.metadata))
      if (key.startsWith("reasoning"))
        delete (node.metadata as Record<string, unknown>)[key];
    for (const message of node.metadata.nativeToolExchange?.messages ?? []) {
      delete message.reasoningContent;
      delete message.reasoningArtifacts;
      if (Array.isArray(message.content))
        message.content = message.content.filter(
          (part) => part.type !== "reasoning"
        );
    }
  });
  return copy;
}
