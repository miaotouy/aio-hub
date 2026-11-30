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

import type { VirtualTextAttachment } from "../../../../shared/chat/types/virtual-attachment";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { ref, watch, computed, onScopeDispose, type Ref } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useTranscriptionManager } from "../features/useTranscriptionManager";
import type { Asset } from "@/types/asset-management";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ModelIdentifier } from "@/shared/chat/llm";

import { useChatSettings } from "../settings/useChatSettings";

import { backendChatTokenClient } from "@/services/backend-chat-token-client";
import { useLlmProfiles } from "@/composables/useLlmProfiles";

const logger = createModuleLogger("ChatInputTokenPreview");
const errorHandler = createModuleErrorHandler("ChatInputTokenPreview");

export interface TokenPreviewOptions {
  inputText: Ref<string>;
  attachments: Ref<Asset[]>;
  virtualAttachments?: Ref<VirtualTextAttachment[]>;
  temporaryModel: Ref<ModelIdentifier | null>;
  debounceMs?: number;
}

/**
 * 专门管理输入框内容到 tokens 预览计算的逻辑
 */
export function useChatInputTokenPreview(options: TokenPreviewOptions) {
  const { inputText, attachments, temporaryModel, debounceMs = 800 } = options;

  const { currentAgentId } = useLlmChatUiState();
  const chatStore = useLlmChatStore();
  const agentStore = useAgentStore();
  const transcriptionManager = useTranscriptionManager();
  const { settings } = useChatSettings();

  const tokenCount = ref<number>(0);
  const isCalculatingTokens = ref(false);
  const tokenEstimated = ref(false);

  /**
   * 检查当前附件中是否有正在转写的任务
   */
  const hasTranscribingAttachments = computed(() => {
    const attachmentIds = new Set(attachments.value.map((a) => a.id));
    return transcriptionManager.tasks.value.some(
      (t) =>
        attachmentIds.has(t.assetId) &&
        (t.status === "pending" || t.status === "processing")
    );
  });

  // 粘贴和路径导入会先展示临时附件；后台只接受已经入库的资产 ID。
  const hasUnavailableAttachments = computed(() =>
    attachments.value.some(
      (asset) => asset.importStatus && asset.importStatus !== "complete"
    )
  );

  /**
   * 确定当前应使用的智能体 ID（用于读取图片压缩等智能体参数）
   */
  const resolveAgentId = (): string | null => {
    const session = chatStore.currentSession;
    return currentAgentId.value || session?.displayAgentId || null;
  };

  /**
   * 确定当前应使用的模型 ID
   */
  const resolveModelId = (): string | undefined => {
    // 1. 优先使用临时选中的模型
    if (temporaryModel.value) {
      return temporaryModel.value.modelId;
    }

    const session = chatStore.currentSessionDetail;
    const index = chatStore.currentSession;
    if (!session || !index) return undefined;

    // 2. 尝试从活动路径的助手消息中获取模型 ID
    let currentId: string | null = session.activeLeafId || null;
    while (currentId !== null) {
      const node: ChatMessageNode | undefined = session.nodes?.[currentId];
      if (node?.role === "assistant" && node.metadata?.modelId) {
        return node.metadata.modelId;
      }
      currentId = node?.parentId ?? null;
    }

    // 3. 如果活动路径上没有，查找整个会话中的任意助手消息
    for (const n of Object.values(session.nodes || {})) {
      const node = n as ChatMessageNode;
      if (node.role === "assistant" && node.metadata?.modelId) {
        return node.metadata.modelId;
      }
    }

    // 4. 尝试使用会话的 displayAgentId
    if (index.displayAgentId) {
      const agent = agentStore.getAgentById(index.displayAgentId);
      if (agent?.modelId) {
        return agent.modelId;
      }
    }

    // 5. 最后尝试使用当前选中的智能体
    if (currentAgentId.value) {
      const agent = agentStore.getAgentById(currentAgentId.value);
      if (agent?.modelId) {
        return agent.modelId;
      }
    }

    return undefined;
  };

  const { profiles } = useLlmProfiles();
  let sequence = 0;
  let activeRequest: string | undefined;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const invalidate = () => {
    sequence++;
    const previous = activeRequest;
    activeRequest = undefined;
    isCalculatingTokens.value = false;
    if (previous)
      void backendChatTokenClient
        .cancel(previous)
        .catch((error) => logger.debug("取消旧 Token 统计失败", error));
  };
  const calculateTokens = async () => {
    invalidate();
    if (timer) clearTimeout(timer);
    if (disposed) return;
    const current = sequence;
    if (
      (!inputText.value.trim() &&
        attachments.value.length === 0 &&
        !options.virtualAttachments?.value.length) ||
      !resolveModelId() ||
      hasUnavailableAttachments.value
    ) {
      tokenCount.value = 0;
      tokenEstimated.value = false;
      return;
    }
    if (hasTranscribingAttachments.value) return;
    const modelId = resolveModelId()!;
    const profileId =
      temporaryModel.value?.profileId ||
      profiles.value.find((profile) =>
        profile.models.some((model) => model.id === modelId)
      )?.id;
    const agentId = resolveAgentId();
    const requestId = crypto.randomUUID();
    activeRequest = requestId;
    isCalculatingTokens.value = true;
    try {
      const result = await backendChatTokenClient.measureInput({
        requestId,
        text: inputText.value,
        modelId,
        profileId,
        sessionId:
          chatStore.newSessionDraft?.index.id === chatStore.currentSessionId
            ? undefined
            : chatStore.currentSessionId || undefined,
        agent: agentId ? { id: agentId } : undefined,
        assetIds: attachments.value.map((asset) => asset.id),
        virtualAttachments: options.virtualAttachments?.value,
      });
      if (disposed || current !== sequence) return;
      tokenCount.value = result.count;
      tokenEstimated.value = result.isEstimated;
    } catch (error) {
      if (disposed || current !== sequence) return;
      errorHandler.error(error, "计算 token 失败");
      tokenCount.value = 0;
      tokenEstimated.value = false;
    } finally {
      if (current === sequence) {
        activeRequest = undefined;
        isCalculatingTokens.value = false;
      }
    }
  };
  const triggerCalculation = () => {
    invalidate();
    if (timer) clearTimeout(timer);
    if (!disposed) timer = setTimeout(calculateTokens, debounceMs);
  };
  onScopeDispose(() => {
    disposed = true;
    invalidate();
    if (timer) clearTimeout(timer);
  });

  // 监听所有可能影响 Token 计算的状态
  // 附件通过 push/splice 添加和替换，粘贴导入完成还会原地更新 ID 与状态。
  // 转写元数据继续由下面的任务状态监听处理。
  watch(
    [
      inputText,
      () => attachments.value.map((asset) => [asset.id, asset.importStatus]),
      () => options.virtualAttachments?.value,
      temporaryModel,
    ],
    () => {
      triggerCalculation();
    },
    { deep: false }
  );

  // 监听会话或智能体变更（可能导致模型 ID 变化）
  watch([() => chatStore.currentSessionId, () => currentAgentId.value], () => {
    triggerCalculation();
  });

  // 监听智能体内部模型变化
  watch(
    () => {
      if (!currentAgentId.value) return null;
      const agent = agentStore.getAgentById(currentAgentId.value);
      return agent?.modelId;
    },
    () => {
      triggerCalculation();
    }
  );

  // 监听图片压缩配置变化（位于智能体 parameters 中，属于深层变更）
  watch(
    () => {
      if (!currentAgentId.value) return null;
      const agent = agentStore.getAgentById(currentAgentId.value);
      const compression = agent?.parameters?.imageCompression;
      if (!compression) return null;
      return `${compression.enabled}:${compression.maxDimension ?? ""}:${compression.format}:${compression.quality}`;
    },
    (newVal, oldVal) => {
      if (newVal !== oldVal) {
        triggerCalculation();
      }
    }
  );

  watch(
    () => [
      settings.value.requestSettings.longImageSlicing?.enabled,
      settings.value.requestSettings.longImageSlicing?.aspectRatioThreshold,
      settings.value.requestSettings.longImageSlicing?.minCutHeight,
    ],
    triggerCalculation
  );

  // 监听转写任务状态变化
  // 当有任务完成时，触发重新计算（因为转写结果可能影响 token 计算）
  watch(
    () => {
      // 快速路径：如果没有附件，不需要监听任务状态
      if (attachments.value.length === 0) return null;

      // 只关注当前附件相关的任务状态
      const attachmentIds = new Set(attachments.value.map((a) => a.id));
      const relevantTasks = transcriptionManager.tasks.value.filter((t) =>
        attachmentIds.has(t.assetId)
      );

      if (relevantTasks.length === 0) return null;

      // 返回一个状态快照字符串，用于检测变化
      return relevantTasks.map((t) => `${t.assetId}:${t.status}`).join(",");
    },
    (newVal, oldVal) => {
      if (newVal && newVal !== oldVal) {
        logger.debug("转写任务状态变化，触发 token 重新计算", {
          newVal,
          oldVal,
        });
        triggerCalculation();
      }
    }
  );

  return {
    tokenCount,
    isCalculatingTokens,
    tokenEstimated,
    calculateTokens, // 手动触发
    triggerCalculation, // 防抖触发
  };
}
