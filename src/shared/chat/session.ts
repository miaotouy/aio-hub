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

import type { HistoryEntry } from "./types/history";
import type { LlmParameters } from "./llm";
import type { ChatMessageNode } from "./types/message";

export interface SubAgentSessionNavigation {
  parentSessionId: string | null;
  parentTaskId?: string;
  title: string;
  defaultName: string;
  agentId: string;
  latestTaskId?: string;
  lastUsedAt: string;
}

/**
 * 聊天会话索引（轻量级，用于列表展示）
 */
export interface ChatSessionIndex {
  /** Bun 仓储的已接受版本；编辑副本各自保留版本基线。 */
  repositoryRevision?: number;
  /** Backend-owned navigation, projected from the sub-agent conversation binding. */
  subAgent?: SubAgentSessionNavigation;
  /**
   * 聊天会话的唯一标识符
   */
  id: string;

  /**
   * 会话的标题
   */
  name: string;

  /**
   * 用于 UI 展示的智能体 ID（共享索引采用完整树的最新助手消息；窗口可派生阅读路径展示）
   */
  displayAgentId?: string | null;

  /**
   * 缓存的有效消息总数（排除根节点和未固化开场白）
   * 用于列表展示性能优化
   */
  messageCount: number;

  /** 全部分支中最近一条用户消息的创建时间；尚未发言时为 null。 */
  lastUserMessageAt?: string | null;

  /**
   * 会话创建和最后更新的时间戳
   */
  createdAt: string;
  updatedAt: string;

  /**
   * 是否标记为收藏（星标）
   */
  isFavorite?: boolean;

  /**
   * 所属收藏夹 ID；为空时表示未分类收藏
   */
  favoriteFolderId?: string | null;
}

/**
 * 聊天会话详情（重量级，包含完整消息树和历史记录）
 */
export interface ChatSessionDetail {
  contextTrajectory?: import("./types/requestSnapshot").ContextTrajectoryEntry[];
  repositoryRevision?: number;
  /**
   * 会话 ID，与索引中的 id 对应
   */
  id: string;

  /**
   * 最后更新时间戳（用于同步校验）
   */
  updatedAt: string;

  /**
   * 存储会话中所有消息节点的字典，以节点ID为键
   */
  nodes: Record<string, ChatMessageNode>;

  /**
   * 根节点的ID
   */
  rootNodeId: string;

  /**
   * 当前活跃分支的叶节点ID
   */
  activeLeafId: string;

  /**
   * 会话级别的参数覆盖（可选）
   * 用于临时微调智能体的参数，不影响智能体本身的配置
   */
  parameterOverrides?: Partial<LlmParameters>;

  /**
   * 撤销/重做历史记录
   */
  history: HistoryEntry[];

  /**
   * 当前在历史记录中的索引
   */
  historyIndex: number;

  /**
   * 会话中智能体使用情况统计（可选，通常随详情加载）
   */
  agentUsage?: Record<string, number>;
}

/**
 * 尚未发送首条消息的新会话草稿。
 *
 * 草稿复用正式会话的数据结构以支持开场白、消息预览和跨窗口同步，
 * 稳定身份与配置独立保存，输入草稿按同一 ID 保存；提升前保留在历史列表之外。
 */
export interface ChatSessionDraft {
  index: ChatSessionIndex;
  detail: ChatSessionDetail;
}
