// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "./types/message";
import { getMessageText, type MessagePart } from "./content";

/** A saved tool result or compression checkpoint; VCP replies may end inside a message. */
export interface ToolReplySource {
  nodeId: string;
  textEnd?: number;
}
export interface ToolReplyRecovery {
  source?: ToolReplySource;
  state: "retrying" | "failed";
  retries: number;
  limit: number;
  message: string;
}

/** Resolve only a saved ancestor boundary, shared by acceptance and execution. */
export function resolveToolReplySource(
  nodes: Record<string, ChatMessageNode>,
  targetId: string,
  source = nodes[targetId]?.metadata?.toolReplyRecovery?.source ??
    nodes[targetId]?.metadata?.toolReplySource
): ToolReplySource | undefined {
  const node = source && nodes[source.nodeId];
  if (
    !source ||
    !node ||
    (!node.metadata?.isCompressionNode &&
      !["tool", "assistant"].includes(node.role)) ||
    (node.metadata?.isCompressionNode &&
      (node.status !== "complete" || source.textEnd !== undefined)) ||
    node.isEnabled === false ||
    (source.textEnd !== undefined &&
      (!Number.isSafeInteger(source.textEnd) ||
        source.textEnd < 1 ||
        source.textEnd > getMessageText(node).length))
  )
    return;
  const seen = new Set<string>();
  for (
    let current = nodes[targetId];
    current && !seen.has(current.id);
    current = nodes[current.parentId!]
  ) {
    if (current.id === source.nodeId) return { ...source };
    seen.add(current.id);
  }
}

/** Apply only the selected branch's saved reply boundaries to a temporary history view. */
export function projectToolReplyHistory(
  nodes: Record<string, ChatMessageNode>,
  leafId: string
): Record<string, ChatMessageNode> {
  const sources = new Map<string, ToolReplySource>();
  const seen = new Set<string>();
  for (
    let node = nodes[leafId];
    node && !seen.has(node.id);
    node = nodes[node.parentId!]
  ) {
    seen.add(node.id);
    const saved = node.metadata?.toolReplySource;
    if (node.isEnabled === false || !saved || saved.nodeId === node.id)
      continue;
    const source = resolveToolReplySource(nodes, node.id, saved);
    if (source?.textEnd !== undefined && !sources.has(source.nodeId))
      sources.set(source.nodeId, source);
  }
  if (!sources.size) return nodes;
  const projected = { ...nodes };
  for (const source of sources.values())
    projected[source.nodeId] = projectToolReplySource(
      nodes[source.nodeId],
      source
    );
  return projected;
}

/** Keep source text and hosted-call offsets consistent for history replay. */
export function projectToolReplySource(
  node: ChatMessageNode,
  source: ToolReplySource
): ChatMessageNode {
  if (source.textEnd === undefined) return node;
  let remaining = source.textEnd;
  const content: MessagePart[] = [];
  for (const part of node.content) {
    if (part.type === "reasoning") {
      if (remaining > 0) content.push({ ...part });
      continue;
    }
    if (remaining <= 0) break;
    const text = part.text.slice(0, remaining);
    content.push({ ...part, text });
    remaining -= text.length;
  }
  const hostedVcpBatches = node.metadata?.hostedVcpBatches?.filter((batch) => {
    const before = getMessageText({
      content: node.content.slice(0, batch.afterParts),
    }).length;
    return (
      batch.receiptChars > 0 && before + batch.receiptChars <= source.textEnd!
    );
  });
  return {
    ...node,
    content,
    metadata: {
      ...node.metadata,
      hostedVcpBatches,
      reasoningArtifacts: undefined,
      toolReplyRecovery: undefined,
      error: undefined,
      emptyResponseDiagnostic: undefined,
    },
  };
}
