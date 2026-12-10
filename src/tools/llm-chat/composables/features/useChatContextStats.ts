// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * 上下文统计管理 Composable
 * 负责监听会话和智能体状态变化，并异步刷新上下文统计数据
 */

import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { createChatContextPreview } from "../../services/contextPreview";
import { useChatInputManager } from "../input/useChatInputManager";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import type { ContextPreviewData } from "../../../../shared/chat/context";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("llm-chat/useChatContextStats");

export function useChatContextStats(
  currentSessionIndex: Ref<ChatSessionIndex | null>,
  currentSessionDetail: Ref<ChatSessionDetail | null>,
  currentSessionId: Ref<string | null>,
  isCurrentSessionGenerating: Readonly<Ref<boolean>>
) {
  const { currentAgentId } = useLlmChatUiState();
  const getLlmContextForPreview = createChatContextPreview();
  const { temporaryModel, temporaryThinking } = useChatInputManager();
  const agents = useAgentStore();
  const currentAgent = computed(() =>
    currentAgentId.value ? agents.getAgentById(currentAgentId.value) : undefined
  );
  const binding = computed(() =>
    JSON.stringify([
      currentAgentId.value,
      temporaryModel.value?.profileId ?? currentAgent.value?.profileId,
      temporaryModel.value?.modelId ?? currentAgent.value?.modelId,
    ])
  );
  const contextStats = ref<ContextPreviewData["statistics"] | null>(null);
  const isLoadingContextStats = ref(false);
  const contextStatsError = ref<string | null>(null);

  let generation = 0;
  let disposed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let queuedReason: string | null = null;
  let running: Promise<void> | null = null;

  const cancelDebounce = () => {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
  };

  const drainRefreshes = async () => {
    try {
      while (queuedReason !== null && !disposed) {
        // Yield a task so synchronous Store changes settle before taking a snapshot.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (disposed || queuedReason === null) break;
        const reason = queuedReason;
        queuedReason = null;
        if (isCurrentSessionGenerating.value && contextStats.value) continue;
        const requestGeneration = generation;
        const index = currentSessionIndex.value;
        const detail = currentSessionDetail.value;
        const leafId = detail?.activeLeafId;
        logger.debug("[ContextStats] 刷新统计", {
          reason,
          sessionId: index?.id,
          leafId,
        });
        if (
          !index ||
          !detail ||
          !leafId ||
          detail.id !== currentSessionId.value ||
          index.id !== detail.id
        ) {
          contextStats.value = null;
          contextStatsError.value = null;
          continue;
        }
        try {
          const previewData = await getLlmContextForPreview(
            detail,
            leafId,
            currentAgentId.value ?? undefined,
            {
              purpose: "statistics",
              pendingInput: temporaryModel.value
                ? {
                    text: "",
                    temporaryModel: temporaryModel.value,
                    thinkingOverride: temporaryThinking.value,
                  }
                : undefined,
            }
          );
          if (previewData && !disposed && requestGeneration === generation) {
            contextStats.value = previewData.statistics;
            contextStatsError.value = null;
          }
        } catch (error) {
          if (!disposed && requestGeneration === generation) {
            contextStatsError.value =
              error instanceof Error ? error.message : "上下文统计失败，请重试";
            logger.warn("获取上下文统计失败", error);
          }
        }
      }
    } finally {
      running = null;
      if (!disposed) isLoadingContextStats.value = false;
    }
  };

  const refreshContextStats = (reason = "manual"): Promise<void> => {
    cancelDebounce();
    if (disposed) return Promise.resolve();
    // Compression completion and manual refresh share this entry point. Keep
    // the completed count throughout the running turn, including loop handoffs.
    if (isCurrentSessionGenerating.value && contextStats.value)
      return running ?? Promise.resolve();
    generation++;
    queuedReason = reason;
    isLoadingContextStats.value = true;
    running ??= drainRefreshes();
    return running;
  };

  const debouncedRefreshContextStats = () => {
    cancelDebounce();
    debounceTimer = setTimeout(() => {
      void refreshContextStats("debounced");
    }, 500);
  };

  onScopeDispose(() => {
    disposed = true;
    generation++;
    cancelDebounce();
    queuedReason = null;
    isLoadingContextStats.value = false;
  });

  // 监听核心状态变化
  watch(
    [
      currentSessionId,
      () => currentSessionDetail.value?.activeLeafId,
      () => currentSessionIndex.value?.updatedAt,
      isCurrentSessionGenerating,
      binding,
      () => JSON.stringify(temporaryThinking.value),
      () => currentSessionDetail.value?.repositoryRevision,
      () => {
        const agent = currentAgent.value;

        // 仅监听影响上下文计算的核心配置
        return JSON.stringify({
          repositoryRevision: agent?.repositoryRevision,
          profileId: agent?.profileId,
          modelId: agent?.modelId,
          contextCacheOptimization: agent?.parameters?.contextCacheOptimization,
          contextManagement: agent?.parameters?.contextManagement,
          contextPostProcessing: agent?.parameters?.contextPostProcessing,
          presets: agent?.presetMessages,
        });
      },
    ],
    (newValues, oldValues) => {
      const [sessionId, , , generating, target] = newValues;
      const [previousSessionId, , , , previousTarget] = oldValues;
      const targetChanged =
        sessionId !== previousSessionId || target !== previousTarget;
      if (!generating || targetChanged) generation++;

      if (targetChanged) {
        contextStats.value = null;
        contextStatsError.value = null;
      }

      // Background checkpoints advance throughout the turn. Keep the last
      // completed count until the projection and follow-up saves have settled.
      if (generating) {
        cancelDebounce();
        if (!contextStats.value && (!running || targetChanged))
          void refreshContextStats("generating");
      } else debouncedRefreshContextStats();
    },
    { immediate: true }
  );

  return {
    contextStatsError,
    contextStats,
    isLoadingContextStats,
    refreshContextStats,
  };
}
