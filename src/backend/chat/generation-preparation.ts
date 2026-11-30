// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDocument } from "../../shared/runtime/sessions";

/** Keep reserved replies private until their request starts; retain actionable failures. */
export function generationCheckpointSession(
  session: SessionDocument,
  publishedNodeIds: readonly string[],
  cancelled = false
): SessionDocument {
  const published = new Set(publishedNodeIds);
  const pending = Object.values(session.nodes).filter(
    (node) =>
      node.role === "assistant" &&
      !node.metadata?.toolReplyRecovery &&
      !published.has(node.id) &&
      (cancelled || node.metadata?.waitingPhase === "preparing") &&
      (cancelled || node.status !== "error") &&
      !node.childrenIds.length
  );
  if (!pending.length) return session;
  const draft = structuredClone(session);
  for (const node of pending) {
    const parent = node.parentId ? draft.nodes[node.parentId] : undefined;
    if (!parent) continue;
    parent.childrenIds = parent.childrenIds.filter((id) => id !== node.id);
    if (parent.lastSelectedChildId === node.id)
      delete parent.lastSelectedChildId;
    if (draft.activeLeafId === node.id) draft.activeLeafId = parent.id;
    delete draft.nodes[node.id];
  }
  return draft;
}
