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
 * 分离的 ChatArea Composable (简化版)
 *
 * 这是一个纯粹的“数据读取器”和“操作代理器”。
 * 它假设 Pinia Store 中的数据已经由外部环境（如 useLlmChatStateConsumer）填充完毕。
 *
 * 核心职责：
 * 1. 从 Pinia Store 中读取数据，并将其包装为 computed properties。
 * 2. 提供一系列函数，将组件的操作请求通过 WindowSyncBus 代理到主窗口。
 * 3. 不再包含任何状态同步或数据填充逻辑。
 */
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { computed, getCurrentInstance, nextTick, onUnmounted } from "vue";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { createModuleLogger } from "@/utils/logger";
import { useChatInputManager } from "../input/useChatInputManager";
import { reportSendFailure } from "../../services/composerFeedback";
import { chatWorkspaceWindowLabel } from "./chatWorkspaceWindowLabel";

const logger = createModuleLogger("DetachedChatArea");

export function useDetachedChatArea() {
  const { currentAgentId: uiCurrentAgentId } = useLlmChatUiState();
  const bus = useWindowSyncBus();
  const store = useLlmChatStore();
  const agentStore = useAgentStore();

  logger.info("useDetachedChatArea 已初始化 (简化版)");

  // 1. 操作代理
  const sendMessage = async (payload: {
    sessionId?: string;
    parentId?: string;
    content: string;
    attachments?: import("@/types/asset-management").Asset[];
    virtualAttachments?: import("@/shared/chat/types/virtual-attachment").VirtualTextAttachment[];
    temporaryModel?: import("@/shared/chat/llm").ModelIdentifier | null;
    knowledgeReference?:
      import("@/shared/knowledge/types").KnowledgeReference | null;
    sessionMentions?: import("@/shared/chat/session-mentions").SessionMentions;
    disableMacroParsing?: boolean;
  }) => {
    const { content, attachments, ...options } = payload;
    const sessionId = payload.sessionId ?? store.currentSessionId;
    const parentId = payload.parentId ?? store.currentSessionDetail?.activeLeafId;
    const target = Object.keys(payload.sessionMentions ?? {}).length
      ? chatWorkspaceWindowLabel(bus.windowType, bus.windowLabel)
      : undefined;
    try {
      if (target) {
        await nextTick();
        await useChatInputManager().pushState(true, target);
      }
      await bus.requestAction(
        "llm-chat:send-message",
        { content, options: { ...options, attachments, sessionId, parentId } },
        target ? { target } : undefined
      );
    } catch (error) {
      reportSendFailure(error);
    }
  };

  const regenerateLastMessage = (
    messageId: string,
    options?: { modelId?: string; profileId?: string }
  ) => {
    logger.info("代理重新生成操作", {
      messageId,
      options,
      sessionId: store.currentSessionId,
    });
    return bus.requestAction("llm-chat:regenerate-from-node", {
      nodeId: messageId,
      options: {
        ...options,
        sessionId: store.currentSessionId,
      },
    });
  };

  const deleteMessage = (messageId: string) => {
    logger.info("代理删除消息操作", {
      messageId,
      sessionId: store.currentSessionId,
    });
    return bus.requestAction("llm-chat:delete-message", {
      messageId,
      sessionId: store.currentSessionId,
    });
  };

  const switchSibling = (nodeId: string, direction: "prev" | "next") => {
    logger.info("代理切换兄弟分支操作", {
      nodeId,
      direction,
      sessionId: store.currentSessionId,
    });
    return bus.requestAction("llm-chat:switch-sibling", {
      nodeId,
      direction,
      sessionId: store.currentSessionId,
    });
  };

  const toggleEnabled = (nodeId: string) => {
    logger.info("代理切换节点启用状态操作", {
      nodeId,
      sessionId: store.currentSessionId,
    });
    return bus.requestAction("llm-chat:toggle-enabled", {
      nodeId,
      sessionId: store.currentSessionId,
    });
  };

  const editMessage = (
    nodeId: string,
    newContent: string | ChatMessageNode["content"],
    attachments?: any[]
  ) => {
    logger.info("代理编辑消息操作", {
      nodeId,
      contentLength: newContent.length,
      attachmentCount: attachments?.length,
      sessionId: store.currentSessionId,
    });
    return bus.requestAction("llm-chat:edit-message", {
      nodeId,
      newContent,
      attachments,
      sessionId: store.currentSessionId,
    });
  };

  const createBranch = (nodeId: string) => {
    logger.info("代理创建分支操作", {
      nodeId,
      sessionId: store.currentSessionId,
    });
    return bus.requestAction("llm-chat:create-branch", {
      nodeId,
      sessionId: store.currentSessionId,
    });
  };

  const analyzeContext = (nodeId: string) => {
    logger.info("代理上下文分析操作", { nodeId });
    return bus.requestAction("llm-chat:analyze-context", { nodeId });
  };

  // 4. 导出的计算属性和操作（现在可以直接从 Store 获取）
  // 使用全局的 currentAgentId，而不是会话的 displayAgentId
  // 这样即使切换到新会话，智能体信息也不会消失
  const currentAgentId = computed(() => uiCurrentAgentId.value || undefined);
  const currentModelId = computed(() => {
    const agentId = currentAgentId.value;
    return agentId ? agentStore.getAgentById(agentId)?.modelId : undefined;
  });

  if (getCurrentInstance()) {
    onUnmounted(() => {
      logger.info("DetachedChatArea composable 已卸载");
    });
  }

  return {
    // 状态（直接从 Store 读取）
    messages: computed(() => store.currentActivePathWithPresets),
    isSending: computed(() => store.isCurrentSessionGenerating),
    disabled: computed(() => !store.currentSession),
    currentAgentId,
    currentModelId,

    // 操作代理
    sendMessage,
    completeInput: (
      content: string,
      options?: { modelId?: string; profileId?: string }
    ) =>
      bus.requestAction("llm-chat:complete-input", {
        content,
        options,
        sessionId: store.currentSessionId,
      }),
    selectContinuationModel: () =>
      bus.requestAction("llm-chat:select-continuation-model", {}),
    clearContinuationModel: () =>
      import("../input/useChatInputManager").then(({ useChatInputManager }) =>
        useChatInputManager().clearContinuationModel()
      ),
    deleteMessage,
    regenerateLastMessage,
    switchSibling,
    toggleEnabled,
    editMessage,
    createBranch,
    abortNode: store.abortNodeGeneration,
    analyzeContext,
  };
}
