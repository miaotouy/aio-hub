import { USER_PROFILE_TEMPLATE } from "@/shared/agents/migration";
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
 * 锚点注册表服务
 *
 * 管理上下文中可用的锚点（具名插槽）。
 * 锚点用于标记上下文流中可注入的位置，如 'chat_history'、'user_profile' 等。
 */

import { DYNAMIC_MESSAGE_ANCHORS } from "@aiohub/agent-preset-core";
import { markRaw, ref } from "vue";
import { User, ChatDotRound } from "@element-plus/icons-vue";

/**
 * 锚点定义
 */
export interface AnchorDefinition {
  /** 锚点的唯一标识符 */
  id: string;
  /** 显示名称 */
  name: string;
  /** 锚点描述 */
  description: string;
  /** 是否为系统内置锚点 */
  isSystem: boolean;
  /** 缺省为预设占位卡；动态目标仅用于历史定位。 */
  kind?: "placeholder" | "dynamic_message";

  /**
   * 是否为模板锚点
   * - true: 模板锚点，会渲染消息的 content 字段（支持宏替换）
   * - false: 纯占位符，只标记位置，不渲染自身内容
   * 默认为 false
   */
  hasTemplate?: boolean;

  /**
   * 默认模板内容
   * 当 hasTemplate 为 true 时，新建该类型消息时使用此默认内容
   */
  defaultTemplate?: string;

  /** 图标组件 */
  icon?: any;
  /** 主题色 */
  color?: string;
  /** Element Plus 的 Tag 类型 */
  tagType?: "success" | "primary" | "info" | "warning" | "danger";
}

/**
 * 系统内置锚点
 */
export const SYSTEM_ANCHORS: AnchorDefinition[] = [
  {
    kind: "placeholder",
    id: "user_profile",
    name: "用户档案",
    description: "用户档案内容的插入位置，支持模板编辑",
    isSystem: true,
    hasTemplate: true, // 模板锚点
    defaultTemplate: USER_PROFILE_TEMPLATE,
    icon: markRaw(User),
    color: "var(--el-color-primary)",
    tagType: "primary",
  },
  {
    kind: "placeholder",
    id: "chat_history",
    name: "会话历史",
    description: "会话消息的插入位置",
    isSystem: true,
    hasTemplate: false, // 纯占位符
    icon: markRaw(ChatDotRound),
    color: "var(--el-color-warning)",
    tagType: "warning",
  },
  ...DYNAMIC_MESSAGE_ANCHORS.map((anchor): AnchorDefinition => ({
    id: anchor.id,
    name: anchor.name,
    description:
      "在有效会话历史中定位；目标缺失时跳过，工具区段按完整边界插入。",
    kind: "dynamic_message",
    isSystem: true,
    icon: markRaw(ChatDotRound),
  })),
];

// 单例：注册的锚点列表
const registeredAnchors = ref<AnchorDefinition[]>([...SYSTEM_ANCHORS]);

/**
 * 锚点注册表 Composable
 *
 * 提供锚点的查询、注册和管理功能。
 * 用户在消息编辑界面只能选择已注册的锚点，不能自行创建。
 */
export function useAnchorRegistry() {
  /**
   * 获取所有可用的锚点
   */
  const getAvailableAnchors = (): AnchorDefinition[] => {
    return registeredAnchors.value;
  };

  /**
   * 根据 ID 获取锚点定义
   */
  const getAnchorById = (id: string): AnchorDefinition | undefined => {
    return registeredAnchors.value.find((anchor) => anchor.id === id);
  };

  /**
   * 检查锚点是否存在
   */
  const hasAnchor = (id: string): boolean => {
    return registeredAnchors.value.some((anchor) => anchor.id === id);
  };

  /**
   * 注册新锚点（供插件使用）
   *
   * @param anchor 锚点定义
   * @returns 是否注册成功（如果 ID 已存在则返回 false）
   */
  const registerAnchor = (
    anchor: Omit<AnchorDefinition, "isSystem">
  ): boolean => {
    if (hasAnchor(anchor.id)) {
      console.warn(`[AnchorRegistry] 锚点 "${anchor.id}" 已存在，注册失败`);
      return false;
    }

    registeredAnchors.value.push({
      ...anchor,
      isSystem: false,
    });

    console.info(`[AnchorRegistry] 锚点 "${anchor.id}" 注册成功`);
    return true;
  };

  /**
   * 注销锚点（仅限非系统锚点）
   *
   * @param id 锚点 ID
   * @returns 是否注销成功
   */
  const unregisterAnchor = (id: string): boolean => {
    const anchor = getAnchorById(id);
    if (!anchor) {
      console.warn(`[AnchorRegistry] 锚点 "${id}" 不存在，注销失败`);
      return false;
    }

    if (anchor.isSystem) {
      console.warn(`[AnchorRegistry] 系统锚点 "${id}" 不能被注销`);
      return false;
    }

    const index = registeredAnchors.value.findIndex((a) => a.id === id);
    if (index !== -1) {
      registeredAnchors.value.splice(index, 1);
      console.info(`[AnchorRegistry] 锚点 "${id}" 已注销`);
      return true;
    }

    return false;
  };

  /**
   * 获取系统内置锚点列表
   */
  const getSystemAnchors = (): AnchorDefinition[] => {
    return registeredAnchors.value.filter((anchor) => anchor.isSystem);
  };

  /**
   * 获取插件注册的锚点列表
   */
  const getPluginAnchors = (): AnchorDefinition[] => {
    return registeredAnchors.value.filter((anchor) => !anchor.isSystem);
  };

  return {
    getAvailableAnchors,
    getAnchorById,
    hasAnchor,
    registerAnchor,
    unregisterAnchor,
    getSystemAnchors,
    getPluginAnchors,
  };
}
