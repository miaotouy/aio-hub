// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import type { AssetOwner } from "./session";

// 编辑角色方案时优先使用表单草稿。全局预设叠加个人排版时使用当前聊天角色。
export function usePreviewAgent(draft: () => AssetOwner | undefined) {
  const agents = useAgentStore();
  const { currentAgentId } = useLlmChatUiState();
  return computed(
    () =>
      draft() ??
      (currentAgentId.value
        ? agents.getAgentById(currentAgentId.value)
        : undefined)
  );
}
