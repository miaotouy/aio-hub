// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "./types/message";
import type { SessionDocument } from "../runtime/sessions";
export * from "./message-parts";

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
/** Visit the live tree and every node copy that undo/redo can restore. */
export function visitSessionMessageNodes(
  session: Pick<SessionDocument, "nodes"> &
    Partial<Pick<SessionDocument, "history">>,
  visit: (node: ChatMessageNode) => void
): void {
  for (const entry of session.history ?? []) {
    if (entry.isSnapshot) {
      for (const node of Object.values(entry.snapshot ?? {})) visit(node);
      continue;
    }
    for (const delta of entry.deltas) {
      if (delta.type === "create") visit(delta.payload.node);
      if (delta.type === "delete") visit(delta.payload.deletedNode);
      if (delta.type === "update") {
        visit(delta.payload.previousNodeState);
        visit(delta.payload.finalNodeState);
      }
    }
  }
  for (const node of Object.values(session.nodes ?? {})) visit(node);
}

/** Strip client reading position and transport metadata from authoritative content. */
export function sessionContent(value: SessionDocument): SessionDocument {
  return normalizeSessionContent(structuredClone(value));
}

/** Normalize a caller-owned snapshot; live editor objects must be copied first. */
export function normalizeSessionContent(
  session: SessionDocument
): SessionDocument {
  // Capture history has its own writer and never participates in editing baselines.
  delete session.contextTrajectory;
  delete session.subAgent;
  delete session.lastUserMessageAt;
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
  visitSessionMessageNodes(session, (node) => {
    delete node.lastSelectedChildId;
    canonicalizeMessageRole(node);
  });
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
