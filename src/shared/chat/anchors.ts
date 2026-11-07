// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { DYNAMIC_MESSAGE_ANCHORS } from "@aiohub/agent-preset-core";
import { USER_PROFILE_TEMPLATE } from "../agents/migration";
export interface ContextAnchorDefinition {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
  kind?: "placeholder" | "dynamic_message";
  hasTemplate?: boolean;
  defaultTemplate?: string;
}
export const CONTEXT_ANCHORS: ContextAnchorDefinition[] = [
  {
    id: "user_profile",
    name: "用户档案",
    description: "用户档案内容的插入位置，支持模板编辑",
    kind: "placeholder",
    isSystem: true,
    hasTemplate: true,
    defaultTemplate: USER_PROFILE_TEMPLATE,
  },
  {
    id: "chat_history",
    name: "会话历史",
    description: "会话消息的插入位置",
    kind: "placeholder",
    isSystem: true,
    hasTemplate: false,
  },
  ...DYNAMIC_MESSAGE_ANCHORS.map((anchor) => ({
    id: anchor.id,
    name: anchor.name,
    description:
      "在有效会话历史中定位；目标缺失时跳过，工具区段按完整边界插入。",
    kind: "dynamic_message" as const,
    isSystem: true,
  })),
];
