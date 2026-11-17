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
import { onScopeDispose, ref, watch, type Ref } from "vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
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
  currentSessionId: Ref<string | null>
) {
  const { currentAgentId } = useLlmChatUiState();
  const getLlmContextForPreview = createChatContextPreview();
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
        const requestGeneration = generation;
        const index = currentSessionIndex.value;
        const detail = currentSessionDetail.value;
        const leafId = detail?.activeLeafId;
        logger.debug("[ContextStats] 刷新统计", {
          reason,
          sessionId: index?.id,
          leafId,
        });
        if (!index || !detail || !leafId) {
          contextStats.value = null;
          contextStatsError.value = null;
          continue;
        }
        try {
          const { temporaryModel } = useChatInputManager();

          const previewData = await getLlmContextForPreview(
            detail,
            leafId,
            currentAgentId.value ?? undefined,
            {
              purpose: "statistics",
              pendingInput: temporaryModel.value
                ? { text: "", temporaryModel: temporaryModel.value }
                : undefined,
            }
          );
          if (!disposed && requestGeneration === generation) {
            contextStats.value = previewData?.statistics ?? null;
            contextStatsError.value = null;
          }
        } catch (error) {
          if (!disposed && requestGeneration === generation) {
            contextStats.value = null;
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
    generation++;
    queuedReason = reason;
    contextStatsError.value = null;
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
      () => {
        const chatStore = useLlmChatStore();
        return chatStore.isSending;
      },
      () => currentAgentId.value,
      () => {
        const inputManager = useChatInputManager();
        // 监听临时模型的变化，确保统计口径同步
        return JSON.stringify(inputManager.temporaryModel.value);
      },
      () => {
        const agentStore = useAgentStore();
        if (!currentAgentId.value) return null;
        const agent = agentStore.getAgentById(currentAgentId.value);

        // 仅监听影响上下文计算的核心配置
        return JSON.stringify({
          modelId: agent?.modelId,
          contextCacheOptimization: agent?.parameters?.contextCacheOptimization,
          contextManagement: agent?.parameters?.contextManagement,
          contextPostProcessing: agent?.parameters?.contextPostProcessing,
          presets: agent?.presetMessages,
        });
      },
    ],
    (newValues, oldValues) => {
      generation++; // Invalidate immediately, including the debounce waiting period.
      const [newSessionId, newLeafId, newUpdatedAt, isSending] = newValues;
      const [oldSessionId, oldLeafId, oldUpdatedAt, oldIsSending] =
        oldValues || [];

      if (newSessionId !== oldSessionId) {
        contextStats.value = null;
        contextStatsError.value = null;
      }

      logger.debug(`[ContextStats] Watch 触发`, {
        isSending,
        oldIsSending,
        newLeafId,
        oldLeafId,
        newUpdatedAt,
        newUpdatedAtChanged: newUpdatedAt !== oldUpdatedAt,
        newSessionId,
      });

      // 1. 如果正在发送/生成中
      if (isSending) {
        // 特殊情况：如果是 activeLeafId 变了（说明新消息上屏了，或者切换了分支）
        // 这种情况下即使正在发送（刚开始发送），也应该触发一次刷新，以包含最新的用户消息
        if (newLeafId !== oldLeafId || newSessionId !== oldSessionId) {
          logger.debug(
            `[ContextStats] 发送期间检测到 LeafId 变化，触发防抖刷新`
          );
          debouncedRefreshContextStats();
          return;
        }

        // 其他情况（如流式输出导致的 updatedAt 变化），在发送期间跳过刷新，避免卡顿
        return;
      }

      // 2. 如果是从发送状态刚结束（isSending 从 true 变为 false），立即刷新，不要防抖
      // 这样可以确保在发送完毕后第一时间更新 Token 统计，且此时状态是最新的
      if (oldIsSending === true && isSending === false) {
        logger.debug(`[ContextStats] 检测到发送结束，立即刷新`);
        refreshContextStats("send_end");
        return;
      }

      // 3. 其他非发送状态下的内容变化，使用防抖刷新
      logger.debug(`[ContextStats] 非发送状态变化，防抖刷新`);
      debouncedRefreshContextStats();
    },
    { deep: true, immediate: true, flush: "sync" }
  );

  return {
    contextStatsError,
    contextStats,
    isLoadingContextStats,
    refreshContextStats,
  };
}
