// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "@/shared/chat/session";
import type { SessionTreeMutation } from "@/shared/chat/tree";
import { applyTreeMutation } from "@/shared/chat/treeMutations";
import { sessionContent } from "@/shared/chat/content";
import { useChatStorageSeparated } from "../storage/useChatStorageSeparated";
import { sessionViews } from "../storage/sessionViews";
import { isSessionVolatile, useSessionManager } from "./useSessionManager";
import { saveNewSessionDraft } from "../storage/useNewSessionDraftStorage";
import { BranchNavigator } from "../../utils/BranchNavigator";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errorHandler = createModuleErrorHandler("llm-chat/tree-commands");

export async function executeSessionTreeCommand(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  mutation: SessionTreeMutation,
  operation?: object
): Promise<void> {
  try {
    if (isSessionVolatile(index.id)) {
      // A new-session draft has no accepted repository identity yet.
      const next = sessionContent(
        JSON.parse(JSON.stringify({ ...index, ...detail }))
      );
      const target = applyTreeMutation(
        next,
        JSON.parse(JSON.stringify(mutation))
      );
      const leaf = detail.activeLeafId;
      sessionViews.remember(detail);
      sessionViews.restore(next);
      if (next.nodes[leaf]) next.activeLeafId = leaf;
      if (
        (mutation.kind === "branch" || mutation.kind === "branchFromEdit") &&
        target
      ) {
        next.activeLeafId = target;
        BranchNavigator.updateSelectionMemory(next, target);
      }
      Object.assign(detail, {
        nodes: next.nodes,
        history: next.history,
        historyIndex: next.historyIndex,
        activeLeafId: next.activeLeafId,
      });
      detail.updatedAt = new Date().toISOString();
      const manager = useSessionManager();
      const indices = new Map([[index.id, index]]);
      manager.updateMessageCount(index.id, detail.nodes, indices);
      manager.updateSessionDisplayAgent(index.id, detail, indices);
      sessionViews.remember(detail);
      await saveNewSessionDraft({ index, detail });
    } else {
      await useChatStorageSeparated().mutateTree(
        index,
        detail,
        mutation,
        operation
      );
    }
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage:
        error instanceof Error
          ? error.message
          : "消息操作未完成，请保留内容并重新打开会话",
      showToUser: true,
      context: { sessionId: index.id, action: mutation.kind },
    });
    throw error;
  }
}
