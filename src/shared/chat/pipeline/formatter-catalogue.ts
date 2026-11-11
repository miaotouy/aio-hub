// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextProcessorDescriptor } from "../../../tools/llm-chat/types/pipeline";
export const DEFAULT_SEPARATOR = "\n\n---\n\n";
export const DEFAULT_USER_PLACEHOLDER = "继续";
export const DEFAULT_ASSISTANT_PLACEHOLDER = "好的";
/** The formatter's configurable subrules share metadata with the Agent editor. */
export const AvailableFormatters: ContextProcessorDescriptor[] = [
  {
    id: "post:merge-system-to-head",
    name: "合并 System 消息到头部",
    description: "将所有 system 角色的消息合并为一条，并放在消息列表的最开头。",
    priority: 810,
    isCore: true,
    defaultEnabled: true,
    configFields: [
      {
        key: "separator",
        label: "合并分隔符",
        type: "text",
        placeholder: `默认: ${DEFAULT_SEPARATOR.replace(/\n/g, "\\n")}`,
        default: DEFAULT_SEPARATOR,
      },
    ],
  },
  {
    id: "post:merge-consecutive-roles",
    name: "合并连续相同角色",
    description: "合并连续出现的相同角色消息（如两个 user 消息相邻）。",
    priority: 820,
    isCore: true,
    defaultEnabled: true,
    configFields: [
      {
        key: "separator",
        label: "合并分隔符",
        type: "text",
        placeholder: `默认: ${DEFAULT_SEPARATOR.replace(/\n/g, "\\n")}`,
        default: DEFAULT_SEPARATOR,
      },
    ],
  },
  {
    id: "post:convert-system-to-user",
    name: "转换 System 为 User",
    description:
      "将所有 system 角色转换为 user 角色（适用于不支持 system 角色的模型）。",
    priority: 830,
    isCore: true,
    defaultEnabled: false,
  },
  {
    id: "post:ensure-alternating-roles",
    name: "确保角色交替",
    description: "强制实现 user 和 assistant 的严格交替对话模式。",
    priority: 840,
    isCore: true,
    defaultEnabled: false,
    configFields: [
      {
        key: "userPlaceholder",
        label: "User 占位符",
        type: "text",
        placeholder: `默认: ${DEFAULT_USER_PLACEHOLDER}`,
        default: DEFAULT_USER_PLACEHOLDER,
      },
      {
        key: "assistantPlaceholder",
        label: "Assistant 占位符",
        type: "text",
        placeholder: `默认: ${DEFAULT_ASSISTANT_PLACEHOLDER}`,
        default: DEFAULT_ASSISTANT_PLACEHOLDER,
      },
    ],
  },
];
