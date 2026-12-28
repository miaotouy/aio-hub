// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { DYNAMIC_MESSAGE_ANCHORS } from "@aiohub/agent-preset-core";
import { USER_PROFILE_TEMPLATE } from "../agents/migration";
import { ANCHOR_IDS } from "./context";
import {
  agentModuleContributions,
  getAgentPresetSource,
} from "../agents/module-contributions";
export interface ContextAnchorDefinition {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
  kind?: "placeholder" | "dynamic_message" | "source";
  hasTemplate?: boolean;
  defaultTemplate?: string;
}
export const PRESET_SOURCE_ANCHORS = {
  CHARACTER_DESCRIPTION: "character_description",
  TOOL: "tool_instructions",
  WORLDBOOK: "worldbook",
} as const;
export type PresetSourceAnchor =
  | (typeof PRESET_SOURCE_ANCHORS)[keyof typeof PRESET_SOURCE_ANCHORS]
  | `${string}:${string}`;

export function isPresetSourceAnchor(
  type?: string
): type is PresetSourceAnchor {
  return (
    type === PRESET_SOURCE_ANCHORS.CHARACTER_DESCRIPTION ||
    type === PRESET_SOURCE_ANCHORS.TOOL ||
    type === PRESET_SOURCE_ANCHORS.WORLDBOOK ||
    (typeof type === "string" &&
      /^[a-z][a-z0-9-]*:[a-z][a-z0-9._-]*$/.test(type))
  );
}

export function ownsPresetSource(
  preset: {
    presetSources?: readonly PresetSourceAnchor[];
    presetMessages?: readonly { type?: string }[];
  },
  source: PresetSourceAnchor
): boolean {
  return !!(
    preset.presetSources?.includes(source) ||
    preset.presetMessages?.some((message) => message.type === source)
  );
}

export function isChatHistoryDisabled(
  messages?: readonly { type?: string; isEnabled?: boolean }[]
): boolean {
  return (
    messages?.find((message) => message.type === ANCHOR_IDS.CHAT_HISTORY)
      ?.isEnabled === false
  );
}

export const worldbookEntriesSlot = /(?<!\\)\{\{\s*worldbook_entries\s*\}\}/i;
export const toolContextSlots =
  /(?<!\\)\{\{\s*tool_context\s*(?:::[^}]*)?\}\}/g;
const toolDefinitionSlot =
  /(?<!\\)\{\{\s*(?:tool_prompt|tools\s*(?:::[^}]*)?)\s*\}\}/;
const toolUsageSlot = /(?<!\\)\{\{\s*tool_usage\s*\}\}/;

/** 有效预设可用宏、手写 VCP 定义或请求示例自行安排工具说明。 */
export function hasToolInstructions(text: string): boolean {
  return (
    hasToolSourceSlot(text, true) ||
    text.includes("<<<[TOOL_DEFINITION]>>>") ||
    text.includes("<<<[TOOL_REQUEST]>>>")
  );
}

export function hasToolSourceSlot(text: string, includeUsage = false): boolean {
  return (
    toolDefinitionSlot.test(text) ||
    text.search(toolContextSlots) >= 0 ||
    (includeUsage && toolUsageSlot.test(text))
  );
}

export function presetSourceTemplateError(
  type: string | undefined,
  text: string,
  role?: string
): string | undefined {
  const source = getAgentPresetSource(type);
  if (source) return source.validateTemplate?.(text, role);
  if (type === PRESET_SOURCE_ANCHORS.WORLDBOOK) {
    const slots = text.match(new RegExp(worldbookEntriesSlot.source, "gi"));
    if (slots?.length !== 1)
      return "请在世界书模板中保留一个 {{worldbook_entries}}";
  }
  if (type === PRESET_SOURCE_ANCHORS.TOOL && !hasToolSourceSlot(text))
    return "请在工具说明模板中保留 {{tool_prompt}}、{{tools}} 或 {{tool_context}}";
}

export const CONTEXT_ANCHORS: ContextAnchorDefinition[] = [
  ...agentModuleContributions.flatMap((entry) =>
    entry.sources.map(
      ({
        validateTemplate: _validate,
        templateForRole: _adapt,
        ...descriptor
      }) => descriptor
    )
  ),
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
    id: ANCHOR_IDS.CHAT_HISTORY,
    name: "会话历史",
    description: "会话消息的插入位置",
    kind: "placeholder",
    isSystem: true,
    hasTemplate: false,
  },
  {
    id: PRESET_SOURCE_ANCHORS.CHARACTER_DESCRIPTION,
    name: "角色描述",
    description: "填写角色的主要设定，供世界书的角色描述匹配使用",
    kind: "source",
    isSystem: true,
    hasTemplate: true,
  },
  {
    id: PRESET_SOURCE_ANCHORS.TOOL,
    name: "工具说明",
    description: "在此处发送 AIO 工具说明与运行环境",
    kind: "source",
    isSystem: true,
    hasTemplate: true,
    defaultTemplate: "{{tool_prompt}}\n{{tool_context}}",
  },
  {
    id: PRESET_SOURCE_ANCHORS.WORLDBOOK,
    name: "世界书",
    description: "在此处发送本轮匹配的世界书条目",
    kind: "source",
    isSystem: true,
    hasTemplate: true,
    defaultTemplate: "{{worldbook_entries}}",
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
