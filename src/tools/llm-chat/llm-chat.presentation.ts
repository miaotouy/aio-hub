// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import type { DetachableComponentRegistration } from "@/types/detachable";
import { markRaw, computed, type Ref } from "vue";
import { LlmChatIcon } from "@aiohub/tool-icons";
import { useDetachedChatArea } from "./composables/ui/useDetachedChatArea";
import { useDetachedChatInput } from "./composables/ui/useDetachedChatInput";
import { useLlmChatStateConsumer } from "./composables/ui/useLlmChatStateConsumer";
import type { ToolPresentation } from "@/presentation/tools";

function useDetachedChatAreaAdapter(): {
  props: Ref<any>;
  listeners: Record<string, Function>;
} {
  const chatArea = useDetachedChatArea();

  return {
    props: computed(() => ({
      isDetached: true,
      messages: chatArea.messages.value,
      isSending: chatArea.isSending.value,
      disabled: chatArea.disabled.value,
      currentAgentId: chatArea.currentAgentId.value,
      currentModelId: chatArea.currentModelId.value,
    })),
    listeners: {
      send: chatArea.sendMessage,
      abort: chatArea.abortSending,
      "complete-input": chatArea.completeInput,
      "select-continuation-model": chatArea.selectContinuationModel,
      "clear-continuation-model": chatArea.clearContinuationModel,
      "delete-message": chatArea.deleteMessage,
      regenerate: chatArea.regenerateLastMessage,
      "switch-sibling": chatArea.switchSibling,
      "toggle-enabled": chatArea.toggleEnabled,
      "edit-message": chatArea.editMessage,
      "abort-node": chatArea.abortNode,
      "create-branch": chatArea.createBranch,
      "analyze-context": chatArea.analyzeContext,
    },
  };
}

export const toolConfig: ToolConfig = {
  name: "LLM 对话",
  path: "/llm-chat",
  icon: markRaw(LlmChatIcon),
  component: () => import("./LlmChat.vue"),
  description:
    "树状分支对话工具，支持智能体管理、附件上传、多会话系统和上下文分析",
  category: ["AI 工具"],
  version: "5.6.0",
};

export const detachableComponents: Record<
  string,
  DetachableComponentRegistration
> = {
  // LLM Chat: 对话区域
  "llm-chat:chat-area": {
    component: () => import("./components/ChatWorkspace.vue"),
    logicHook: () => useDetachedChatAreaAdapter(),
    initializeEnvironment: () =>
      useLlmChatStateConsumer({ syncAllSessions: true }),
    disableNativeResize: true, // 禁用原生窗口边缘缩放，使用组件自带的缩放逻辑
  },
  // LLM Chat: 消息输入框
  "llm-chat:chat-input": {
    component: () => import("./components/message-input/MessageInput.vue"),
    logicHook: useDetachedChatInput,
    initializeEnvironment: () =>
      useLlmChatStateConsumer({ syncAllSessions: true }),
    disableNativeResize: true, // 禁用原生窗口边缘缩放，使用组件自带的缩放逻辑
  },
};

export default {
  id: "llm-chat",
  toolConfig,
  detachableComponents,
} satisfies ToolPresentation;
