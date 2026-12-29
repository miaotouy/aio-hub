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

import { ref, watch, onScopeDispose } from "vue";
import { useStateSyncEngine } from "@/composables/useStateSyncEngine";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { useWorldbookStore } from "@/tools/st-worldbook-manager/stores/worldbookStore";
import { useLlmChatUiState } from "./useLlmChatUiState";
import { useChatSettings } from "../settings/useChatSettings";
import type { FavoriteFolder } from "@/shared/chat/types/persistence";
import type { ChatAgent } from "../../../../shared/agents/types";
import type { ChatSessionIndex } from "../../../../shared/chat/session";
import type { ChatSelection } from "../../types/sync";
import { CHAT_STATE_KEYS, createChatSyncConfig } from "../../types/sync";
import { useChatWorkspace } from "./useChatWorkspace";

export function useLlmChatStateConsumer() {
  const store = useLlmChatStore();
  const agentStore = useAgentStore();
  const userProfileStore = useUserProfileStore();
  const worldbookStore = useWorldbookStore();
  const bus = useWindowSyncBus();
  const uiState = useLlmChatUiState();
  const workspace = useChatWorkspace();
  useChatSettings();

  const syncedAgents = ref<ChatAgent[]>([]);
  const syncedCurrentAgentId = ref<string | null>(null);
  const syncedSessions = ref<ChatSessionIndex[]>([]);
  const syncedFavoriteFolders = ref<FavoriteFolder[]>([]);
  const selection = ref<ChatSelection>({ kind: "empty" });
  const engines = [
    { state: workspace.workspaceUi, key: CHAT_STATE_KEYS.WORKSPACE_UI },
    { state: syncedAgents, key: CHAT_STATE_KEYS.AGENTS },
    { state: syncedCurrentAgentId, key: CHAT_STATE_KEYS.CURRENT_AGENT_ID },
    { state: syncedSessions, key: CHAT_STATE_KEYS.SESSIONS },
    { state: syncedFavoriteFolders, key: CHAT_STATE_KEYS.FAVORITE_FOLDERS },
    { state: selection, key: CHAT_STATE_KEYS.SELECTION },
  ];

  for (const { state, key } of engines) {
    useStateSyncEngine<unknown>(state, {
      ...createChatSyncConfig(key),
      autoPush: false,
      requestOnMount: false, // 所有状态由一次总请求触发
    });
  }

  watch(selection, (next) => store.selectDetachedSession?.(next));
  const check = () => store.checkDetachedSession?.();
  window.addEventListener("focus", check);
  onScopeDispose(() => {
    window.removeEventListener("focus", check);
    store.releaseDetachedSession?.();
  });
  void bus.requestInitialState();

  watch(syncedAgents, (agents) => {
    agentStore.agents = agents;
  });
  watch(syncedCurrentAgentId, (id) => {
    uiState.currentAgentId.value = id;
  });
  watch(syncedSessions, (sessions) => store.setSessions(sessions));
  watch(syncedFavoriteFolders, (folders) => {
    store.favoriteFolders = folders;
  });

  void userProfileStore.loadProfiles();
  void worldbookStore.loadWorldbooks();
}
