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

import type { RichTextRendererStyleOptions } from "@/shared/rich-text/types";

export interface ProfileAvatarCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProfileAvatarSource {
  library: string;
  entryId: string;
  crop: ProfileAvatarCrop;
}

export interface ProfileStickerPack {
  libraryId: string;
  groupUid: string;
  coverEntryId?: string;
  name: string;
}

/**
 * 用户档案 (User Profile)
 * 描述用户角色的身份、形象与偏好
 */
export interface UserProfile {
  /** Backend acceptance version, carried by this exact editor draft. */
  repositoryRevision?: number;
  /**
   * 档案的唯一标识符
   */
  id: string;

  /**
   * 档案名称（用作唯一标识符的一部分，也是宏替换的 ID）
   */
  name: string;

  /**
   * 显示名称（UI 显示优先使用，不影响宏替换）
   */
  displayName?: string;

  /**
   * 档案图标（emoji、图标路径或相对文件名）
   */
  icon?: string;

  /** 当前档案的默认立绘，引用用户资产中的图片文件名。 */
  portraitAsset?: string;
  portraitEntryId?: string;

  /**
   * 历史头像列表（相对文件名）
   * 用于在头像选择器中快速显示，由系统自动维护
   */
  avatarHistory?: string[];
  avatarSources?: Record<string, ProfileAvatarSource>;
  stickerPacks?: ProfileStickerPack[];

  /**
   * 档案内容（描述性文本）
   */
  content: string;

  /**
   * 是否启用（默认为 true）
   * 禁用的档案在选择列表中不显示
   */
  enabled?: boolean;

  /**
   * 创建时间
   */
  createdAt: string;

  /**
   * 最后使用时间
   */
  lastUsedAt?: string;

  /**
   * 富文本渲染器样式配置
   * 用于自定义该用户档案下，用户消息的 Markdown 样式
   */
  richTextStyleOptions?: RichTextRendererStyleOptions;

  /**
   * 消息样式行为
   * - follow_agent (默认): 跟随当前智能体的样式配置
   * - custom: 使用用户档案自己独立的样式配置
   */
  richTextStyleBehavior?: "follow_agent" | "custom";

  /**
   * 正则管道配置
   * 用于对消息内容进行动态清洗、格式转换等
   */
  regexConfig?: import("@/shared/chat/chat-regex").ChatRegexConfig;

  /**
   * 关联的世界书 ID 列表
   */
  worldbookIds?: string[];

  /**
   * 关联的快捷操作组 ID 列表
   */
  quickActionSetIds?: string[];
}

/**
 * 用户档案编辑/创建数据
 * 剔除系统生成的只读字段
 */
export type UserProfileEditData = Omit<
  UserProfile,
  "id" | "createdAt" | "lastUsedAt" | "repositoryRevision"
>;

/**
 * 用户档案更新数据（编辑模式）
 * 包含 id 用于标识要更新的档案
 */
export type UserProfileUpdateData = UserProfileEditData & {
  id: string;
  repositoryRevision?: number;
};

/**
 * 获取默认的用户档案配置
 * 用于初始化表单或创建新档案时的默认值
 */
export const createDefaultUserProfileConfig = (): UserProfileEditData => ({
  name: "",
  displayName: "",
  icon: "",
  avatarHistory: [],
  content: "",
  enabled: true,
  richTextStyleOptions: {},
  richTextStyleBehavior: "follow_agent",
  regexConfig: { presets: [] },
  worldbookIds: [],
  quickActionSetIds: [],
});
