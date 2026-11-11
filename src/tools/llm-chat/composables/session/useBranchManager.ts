// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import { BranchNavigator } from "../../utils/BranchNavigator";

/** Per-window reading navigation. Tree edits are submitted through session commands. */
export function useBranchManager() {
  return {
    switchBranch(session: ChatSessionDetail, nodeId: string): boolean {
      if (!session.nodes[nodeId]) return false;
      session.activeLeafId = nodeId;
      BranchNavigator.updateSelectionMemory(session, nodeId);
      return true;
    },
    switchToSiblingBranch(
      session: ChatSessionDetail,
      nodeId: string,
      direction: "prev" | "next"
    ): string {
      const leaf = BranchNavigator.switchToSibling(session, nodeId, direction);
      session.activeLeafId = leaf;
      BranchNavigator.updateSelectionMemory(session, leaf);
      return leaf;
    },
  };
}
