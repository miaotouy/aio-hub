// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import {
  CHAT_CONTEXT_PROGRESS,
  type ChatContextProgress,
} from "@/shared/runtime/chat-context";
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
import { createModuleLogger } from "@/utils/logger";
const logger = createModuleLogger("llm-chat/context-preview");
/** Independent preview consumer; this factory never creates a conversation executor. */
export function createChatContextPreview() {
  let active: string | undefined;
  return async function getLlmContextForPreview(
    session: ChatSessionDetail,
    targetNodeId: string,
    agentId?: string,
    options?: GetContextPreviewOptions & {
      signal?: AbortSignal;
      onProgress?: (message: string) => void;
    }
  ): Promise<ContextPreviewData | null> {
    const requestId = crypto.randomUUID(),
      previous = active;
    active = requestId;
    if (previous)
      void backendChatContextClient.cancel(previous).catch(() => {});
    const started = performance.now();
    const node = session.nodes[targetNodeId];
    const statistics = options?.purpose === "statistics";
    // Reading position belongs to the window. A user can have several replies
    // sent to different models, including a tool loop on the selected branch.
    const reply =
      !statistics && !options?.pendingInput && node?.role === "user"
        ? useLlmChatStore()
            .getActivePathBySessionId(session.id)
            .find(
              (child) =>
                child.parentId === targetNodeId && child.role === "assistant"
            )
        : undefined;
    const historical =
      options?.pendingInput || statistics
        ? undefined
        : (reply?.metadata ?? node?.metadata);
    const trace = {
      requestId,
      sessionId: session.id,
      targetNodeId,
      role: node?.role,
      greeting: node?.metadata?.isGreeting === true,
      purpose: statistics ? "statistics" : "analysis",
      agentId:
        agentId ||
        historical?.agentId ||
        useLlmChatUiState().currentAgentId.value,
    };
    const agent = trace.agentId
      ? useAgentStore().getAgentById(trace.agentId)
      : undefined;
    const binding = options?.pendingInput?.temporaryModel ?? historical;
    const target = {
      ...trace,
      profileId: binding?.profileId || agent?.profileId,
      modelId: binding?.modelId || agent?.modelId,
    };
    const { signal, onProgress } = options ?? {};
    let stop: (() => void) | undefined;
    const cancel = () => {
      if (active !== requestId) return;
      active = undefined;
      void backendChatContextClient.cancel(requestId).catch(() => {});
    };
    try {
      onProgress?.("正在同步会话…");
      await useChatStorageSeparated().flushSession(session.id);
      if (active !== requestId || signal?.aborted) return null;
      const selected = target.agentId;
      if (!selected) {
        logger.warn("上下文预览缺少智能体", target);
        return null;
      }
      // Automatic counts read the saved branch through generation and metadata
      // commits. Only the explicit analyzer pins the window's revisions.
      const draft = useLlmChatStore().newSessionDraft;
      const draftDocument =
        draft?.index.id === session.id
          ? JSON.parse(JSON.stringify({ ...draft.index, ...session }))
          : undefined;
      if (onProgress && !statistics) {
        onProgress("正在准备上下文…");
        stop = await listen<ChatContextProgress>(
          CHAT_CONTEXT_PROGRESS,
          ({ payload }) => {
            if (
              active === requestId &&
              payload.requestId === requestId &&
              !signal?.aborted
            )
              onProgress(payload.message);
          }
        ).catch(() => undefined);
        if (active !== requestId || signal?.aborted) return null;
      }
      signal?.addEventListener("abort", cancel, { once: true });
      const result = await backendChatContextClient.preview({
        requestId,
        sessionId: session.id,
        targetNodeId,
        ...(reply && { replyNodeId: reply.id }),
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
      if (active !== requestId || signal?.aborted) return null;
      if (result) {
        const s = result.statistics;
        const summary = {
          ...target,
          elapsedMs: Math.round(performance.now() - started),
          profileId: result.agentInfo?.profileId ?? target.profileId,
          modelId: result.agentInfo?.modelId ?? target.modelId,
          messageCount: s.messageCount,
          totalChars: s.totalCharCount,
          totalTokens: s.totalTokenCount,
          presetChars: s.presetMessagesCharCount,
          historyChars: s.chatHistoryCharCount,
          estimated: s.isEstimated,
          processors: result.processorIds,
        };
        if (!statistics || !s.totalTokenCount)
          logger.info("上下文预览结果", summary);
        else logger.debug("上下文预览结果", summary);
      } else logger.debug("上下文预览无结果", target);
      return result;
    } catch (error) {
      if (signal?.aborted || active !== requestId) return null;
      if ((error as { code?: string })?.code === "CONTEXT_PREVIEW_CANCELED")
        return null;
      logger.warn("上下文预览失败", {
        ...target,
        code: (error as { code?: string })?.code,
        elapsedMs: Math.round(performance.now() - started),
      });
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      stop?.();
      if (active === requestId) active = undefined;
    }
  };
}
