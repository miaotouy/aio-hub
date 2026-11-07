// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
import type { SessionDocument } from "../runtime/sessions";
export const NODE_TOKEN_CACHE_FIELDS = [
  "contentTokens",
  "tokenCount",
  "tokenCountEstimated",
  "lastCalcHash",
] as const;
export function clearNodeTokenCache(node: ChatMessageNode): void {
  for (const field of NODE_TOKEN_CACHE_FIELDS)
    if (node.metadata) delete node.metadata[field];
}
export function canonicalizeMessageRole(node: ChatMessageNode): void {
  if (node.metadata?.vcpResponse?.kind === "tool") node.role = "tool";
}
/** Strip client reading position and transport metadata from authoritative content. */
export function sessionContent(value: SessionDocument): SessionDocument {
  const session = structuredClone(value);
  delete session.repositoryRevision;
  delete (session as unknown as Record<string, unknown>)._persistence;
  delete (session as unknown as Record<string, unknown>)._repositoryRevision;
  delete (session as unknown as Record<string, unknown>).messageCount;
  session.activeLeafId = session.rootNodeId;
  session.history ??= [];
  session.historyIndex ??= -1;
  let historyIndex = -1;
  session.history = session.history.filter((entry, index) => {
    if (entry.actionTag === "ACTIVE_NODE_SWITCH") return false;
    if (index <= session.historyIndex) historyIndex++;
    if (!entry.isSnapshot)
      entry.deltas = entry.deltas.filter(
        (delta) => delta.type !== "active_leaf_change"
      );
    return true;
  });
  session.historyIndex = historyIndex;
  // History contains user/tool payloads too; only strip node reading links.
  const stripNodes = (nodes: Record<string, ChatMessageNode> | undefined) => {
    for (const node of Object.values(nodes ?? {})) {
      delete node.lastSelectedChildId;
      canonicalizeMessageRole(node);
    }
  };
  for (const entry of session.history) {
    if (entry.isSnapshot) stripNodes(entry.snapshot);
    else
      for (const delta of entry.deltas) {
        if (delta.type === "create") {
          delete delta.payload.node.lastSelectedChildId;
          canonicalizeMessageRole(delta.payload.node);
        }
        if (delta.type === "delete") {
          delete delta.payload.deletedNode.lastSelectedChildId;
          canonicalizeMessageRole(delta.payload.deletedNode);
        }
        if (delta.type === "update") {
          delete delta.payload.previousNodeState.lastSelectedChildId;
          delete delta.payload.finalNodeState.lastSelectedChildId;
          canonicalizeMessageRole(delta.payload.previousNodeState);
          canonicalizeMessageRole(delta.payload.finalNodeState);
        }
      }
  }
  for (const node of Object.values(session.nodes ?? {})) {
    delete node.lastSelectedChildId;
    canonicalizeMessageRole(node);
  }
  const latest = Object.values(session.nodes ?? {})
    .filter((node) => node.role === "assistant" && node.metadata?.agentId)
    .sort(
      (a, b) =>
        (Date.parse(b.timestamp ?? "") || 0) -
          (Date.parse(a.timestamp ?? "") || 0) || b.id.localeCompare(a.id)
    )[0];
  if (latest?.metadata?.agentId)
    session.displayAgentId = latest.metadata.agentId;
  return session;
}

/** Portable backups carry content and reading state; repository baselines stay local. */
export function portableSessionPart<T extends object>(value: T): T {
  const copy = { ...value } as T & {
    repositoryRevision?: unknown;
    _repositoryRevision?: unknown;
    _persistence?: unknown;
  };
  delete copy.repositoryRevision;
  delete copy._repositoryRevision;
  delete copy._persistence;
  return copy;
}
