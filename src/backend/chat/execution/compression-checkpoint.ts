// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "../../../shared/chat/session";
import type { ChatMessageNode } from "../../../shared/chat/types/message";

/** Insert after a settled ancestor, keeping descendants and selection links intact. */
export function insertCompressionCheckpoint(
  detail: ChatSessionDetail,
  summary: ChatMessageNode
) {
  const parent = detail.nodes[summary.parentId!];
  const branch = summary.metadata?.compressionBranch;
  const children = branch
    ? parent.childrenIds.filter((id) => id === branch.successorId)
    : [...parent.childrenIds];
  summary.childrenIds = children;
  if (
    parent.lastSelectedChildId &&
    children.includes(parent.lastSelectedChildId)
  )
    summary.lastSelectedChildId = parent.lastSelectedChildId;
  detail.nodes[summary.id] = summary;
  parent.childrenIds = branch
    ? parent.childrenIds.flatMap((id) =>
        children.includes(id) ? [summary.id] : [id]
      )
    : [summary.id];
  if (!parent.childrenIds.includes(summary.id))
    parent.childrenIds.push(summary.id);
  if (
    !branch ||
    !parent.lastSelectedChildId ||
    children.includes(parent.lastSelectedChildId)
  )
    parent.lastSelectedChildId = summary.id;
  for (const id of children) detail.nodes[id].parentId = summary.id;
  if (detail.activeLeafId === parent.id) detail.activeLeafId = summary.id;
}
