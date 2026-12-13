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

import { useChatEntryPreparation } from "../ui/useChatEntryPreparation";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { computed } from "vue";
import type { ChatSessionIndex } from "../../../../shared/chat/session";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useSessionList } from "./useSessionList";
import { useTopicNamer } from "../../composables/chat/useTopicNamer";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { customMessage } from "@/utils/customMessage";
import { ElMessageBox } from "element-plus";

interface SidebarEmits {
  (e: "switch", sessionId: string): void;
  (e: "delete", sessionId: string): void;
  (e: "clear-empty-sessions", data: { orderedSessionIds: string[] }): void;
  (e: "refresh-session-index"): void;
  (e: "new-session", data: { agentId: string; name?: string }): void;
  (e: "rename", data: { sessionId: string; newName: string }): void;
  (e: "session-updated"): void;
}

interface UseSessionsSidebarLogicOptions {
  props: {
    sessions: ChatSessionIndex[];
    currentSessionId: string | null;
  };
  emit: SidebarEmits;
}

export function useSessionsSidebarLogic({
  props,
  emit,
}: UseSessionsSidebarLogicOptions) {
  const { currentAgentId } = useLlmChatUiState();
  const agentStore = useAgentStore();
  const list = useSessionList(props);
  const { isGenerating } = useTopicNamer();
  const { settings } = useChatSettings();

  const { ensureChatEntryReady } = useChatEntryPreparation();
  const bus = useWindowSyncBus();
  const handleQuickNewSession = () => {
    const agentId = currentAgentId.value || agentStore.defaultAgent?.id;
    if (!agentId) {
      if (bus.windowType === "main")
        void ensureChatEntryReady({ promptForModel: true });
      else customMessage.info("请在主窗口选择对话模型");
      return;
    }
    emit("new-session", { agentId });
  };

  const emptySessionsCount = computed(() => {
    return props.sessions.filter(
      (session) => !session.subAgent && (session.messageCount ?? 0) === 0
    ).length;
  });

  const confirmClearEmptySessions = () => {
    if (emptySessionsCount.value === 0) {
      customMessage.info("没有可清理的空会话");
      return;
    }

    ElMessageBox.confirm(
      `确定要清理 ${emptySessionsCount.value} 个空会话吗？`,
      "清理空会话",
      {
        confirmButtonText: "清理",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    )
      .then(() => {
        emit("clear-empty-sessions", {
          orderedSessionIds: list.displaySessions.value.map(
            (session) => session.id
          ),
        });
      })
      .catch(() => {});
  };

  return {
    ...list,
    emptySessionsCount,
    isGenerating,
    handleQuickNewSession,
    confirmClearEmptySessions,
    settings,
    agentStore,
  };
}
