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

import type { ChatSessionDraft } from "@/shared/chat/session";

export type ChatSelection =
  | { kind: "empty" }
  | { kind: "draft"; draft: ChatSessionDraft }
  | {
      kind: "saved";
      sessionId: string;
      activeLeafId: string;
      repositoryRevision: number;
    };

export type LlmChatStateKey =
  (typeof CHAT_STATE_KEYS)[keyof typeof CHAT_STATE_KEYS];

export const CHAT_STATE_KEYS = {
  WORKSPACE_UI: "chat-workspace-ui" as const,
  AGENTS: "chat-agents" as const,
  CURRENT_AGENT_ID: "chat-current-agent-id" as const,
  SESSIONS: "chat-sessions" as const,
  FAVORITE_FOLDERS: "chat-favorite-folders" as const,
  SELECTION: "chat-selection" as const,
  PARAMETERS: "chat-parameters" as const,
  INPUT_STATE: "chat-input-state" as const,
  QUICK_ACTION_INDEX: "chat-quick-action-index" as const,
  TOOL_PENDING_REQUESTS: "chat-tool-pending-requests" as const,
} as const;

/**
 * LLM Chat 操作类型枚举
 *
 * 定义了 LLM Chat 模块中所有可代理的操作
 */
export type LlmChatAction =
  | "send-message"
  | "regenerate-from-node"
  | "delete-message"
  | "switch-sibling"
  | "toggle-enabled"
  | "edit-message"
  | "create-branch"
  | "abort-node"
  | "switch-session"
  | "reload-session"
  | "create-session"
  | "begin-new-session"
  | "materialize-new-session"
  | "update-new-session-agent"
  | "delete-session"
  | "batch-delete-sessions"
  | "clear-empty-sessions"
  | "refresh-sessions-index"
  | "update-session"
  | "toggle-favorite"
  | "create-favorite-folder"
  | "rename-favorite-folder"
  | "delete-favorite-folder"
  | "move-session-to-folder"
  | "batch-move-sessions-to-folder";

/**
 * LLM Chat 操作常量
 *
 * 提供类型安全的常量访问方式
 */
export const CHAT_ACTIONS = {
  SEND_MESSAGE: "send-message" as const,
  REGENERATE_FROM_NODE: "regenerate-from-node" as const,
  DELETE_MESSAGE: "delete-message" as const,
  SWITCH_SIBLING: "switch-sibling" as const,
  TOGGLE_ENABLED: "toggle-enabled" as const,
  EDIT_MESSAGE: "edit-message" as const,
  CREATE_BRANCH: "create-branch" as const,
  ABORT_NODE: "abort-node" as const,
  SWITCH_SESSION: "switch-session" as const,
  RELOAD_SESSION: "reload-session" as const,
  CREATE_SESSION: "create-session" as const,
  BEGIN_NEW_SESSION: "begin-new-session" as const,
  MATERIALIZE_NEW_SESSION: "materialize-new-session" as const,
  UPDATE_NEW_SESSION_AGENT: "update-new-session-agent" as const,
  DELETE_SESSION: "delete-session" as const,
  BATCH_DELETE_SESSIONS: "batch-delete-sessions" as const,
  CLEAR_EMPTY_SESSIONS: "clear-empty-sessions" as const,
  REFRESH_SESSIONS_INDEX: "refresh-sessions-index" as const,
  UPDATE_SESSION: "update-session" as const,
  TOGGLE_FAVORITE: "toggle-favorite" as const,
  CREATE_FAVORITE_FOLDER: "create-favorite-folder" as const,
  RENAME_FAVORITE_FOLDER: "rename-favorite-folder" as const,
  DELETE_FAVORITE_FOLDER: "delete-favorite-folder" as const,
  MOVE_SESSION_TO_FOLDER: "move-session-to-folder" as const,
  BATCH_MOVE_SESSIONS_TO_FOLDER: "batch-move-sessions-to-folder" as const,
} as const;

/**
 * 创建 LLM Chat 同步配置的工厂函数
 *
 * @param stateKey 状态键
 * @returns 类型化的同步配置
 */
export function createChatSyncConfig<K extends LlmChatStateKey>(stateKey: K) {
  // 核心性能优化：对于大数据量的会话列表，禁用增量 diff 计算，因为 1000+ 条会话的 diff 计算开销远大于全量传输
  const isLargeArray =
    stateKey === "chat-sessions" || stateKey === "chat-agents";

  return {
    stateKey,
    autoPush: true,
    autoReceive: true,
    enableDelta: !isLargeArray && stateKey !== CHAT_STATE_KEYS.SELECTION,
    deltaThreshold: 0.5,
    debounce: 100,
    requestOnMount: true, // 分离窗口启动时自动请求初始状态
  } as const;
}
