// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useLlmChatStore } from "../stores/llmChatStore";
import { backendChatContextClient } from "@/services/backend-chat-context-client";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { useChatStorageSeparated } from "../composables/storage/useChatStorageSeparated";
import type { ChatSessionDetail } from "../../../shared/chat/session";
import type {
  ContextPreviewData,
  GetContextPreviewOptions,
} from "../../../shared/chat/context";
/** Independent preview consumer; this factory never creates a conversation executor. */
export function createChatContextPreview() {
  let active: string | undefined;
  return async function getLlmContextForPreview(
    session: ChatSessionDetail,
    targetNodeId: string,
    agentId?: string,
    options?: GetContextPreviewOptions
  ): Promise<ContextPreviewData | null> {
    const requestId = crypto.randomUUID(),
      previous = active;
    active = requestId;
    if (previous)
      void backendChatContextClient.cancel(previous).catch(() => {});
    try {
      await useChatStorageSeparated().flushSession(session.id);
      if (active !== requestId) return null;
      const selected =
        agentId ||
        session.nodes[targetNodeId]?.metadata?.agentId ||
        useLlmChatUiState().currentAgentId.value;
      if (!selected) return null;
      // Automatic counts read the saved branch through generation and metadata
      // commits. Only the explicit analyzer pins the window's revisions.
      const statistics = options?.purpose === "statistics";
      const draft = useLlmChatStore().newSessionDraft;
      const draftDocument =
        draft?.index.id === session.id
          ? JSON.parse(JSON.stringify({ ...draft.index, ...session }))
          : undefined;
      const result = await backendChatContextClient.preview({
        requestId,
        sessionId: session.id,
        targetNodeId,
        expectedSessionRevision:
          draftDocument || statistics ? undefined : session.repositoryRevision,
        ...(draftDocument ? { draft: draftDocument } : {}),
        agent: statistics
          ? { id: selected }
          : {
              id: selected,
              expectedRevision:
                useAgentStore().getAgentById(selected)?.repositoryRevision,
            },
        parameterOverrides: options?.parameterOverrides,
        pendingInput: options?.pendingInput,
        purpose: options?.purpose,
      });
      return active === requestId ? result : null;
    } catch (error) {
      if ((error as { code?: string })?.code === "CONTEXT_PREVIEW_CANCELED")
        return null;
      throw error;
    } finally {
      if (active === requestId) active = undefined;
    }
  };
}
