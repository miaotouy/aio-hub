// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "@aiohub/llm-core";
import type {
  AgentModuleContribution,
  AgentPresetSource,
} from "../agents/module-contributions";

export const VCP_MODULE_ID = "vcp-connector";
export const VCP_CONTEXT_BRIDGE = "VCPContextBridge";
export const VCP_CONTEXT_TOOL_ID = `vcp:${VCP_CONTEXT_BRIDGE}`;
export const LEGACY_CONTEXT_BRIDGE = "AIOContextBridge";

// Normalize both plugin IDs and disabled method IDs (plugin:method).
export function canonicalVcpBridgeId(id: string) {
  return id === LEGACY_CONTEXT_BRIDGE ||
    id.startsWith(`${LEGACY_CONTEXT_BRIDGE}:`)
    ? VCP_CONTEXT_BRIDGE + id.slice(LEGACY_CONTEXT_BRIDGE.length)
    : id;
}

export const VCP_ENVIRONMENT_SOURCE = "vcp-connector:environment";
export const VCP_ENVIRONMENT_SLOT = "{{vcp_environment}}";
export const VCP_MEMORY_SOURCE = "vcp-connector:memory";
export const VCP_MEMORY_SLOT = "{{vcp_memory}}";
export const VCP_MEMORY_PROCESSOR = {
  id: "primary:vcp-context-processor",
  name: "VCP 记忆与环境",
  description: "通过 VCP 服务端或上下文桥展开环境预设、日记和知识库。",
  priority: 10100,
  defaultEnabled: true,
  settingsPath: "/vcp-connector",
  settingsLabel: "连接与工具桥接设置",
};
export interface VcpMemoryConfig {
  enabled: boolean;
  directiveText: string;
}
const object = (value: unknown): value is Record<string, JsonValue> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function readVcpMemoryConfig(value: unknown): VcpMemoryConfig {
  const memory = object(value) && object(value.memory) ? value.memory : {};
  return {
    enabled: memory.enabled === true,
    directiveText:
      typeof memory.directiveText === "string" ? memory.directiveText : "",
  };
}
export function readVcpEnvironmentConfig(value?: JsonValue) {
  const env =
    object(value) && object(value.environment) ? value.environment : {};
  return {
    enabled: env.enabled === true,
    template: typeof env.template === "string" ? env.template : "",
  };
}
export const vcpEnvironmentSource: AgentPresetSource = {
  id: VCP_ENVIRONMENT_SOURCE,
  name: "VCP 环境",
  description: "展开智能体的 VCP 环境宏和模板",
  kind: "source",
  isSystem: true,
  hasTemplate: true,
  slot: VCP_ENVIRONMENT_SLOT,
  defaultTemplate: VCP_ENVIRONMENT_SLOT,
  defaultRole: "system",
  supportedRoles: ["system"],
  turnScopedSystem: true,
  preserveMessageBoundary: true,
  literalMacros: true,
  defaultInjection: {
    type: "anchor",
    anchorTarget: "chat_history",
    anchorPosition: "after",
    order: 80,
  },
  validateTemplate(text, role) {
    if (text.split(VCP_ENVIRONMENT_SLOT).length !== 2)
      return "请在 VCP 环境模板中保留一个 {{vcp_environment}}";
    if (role && role !== "system") return "VCP 环境需要 System 角色";
  },
};
export const vcpMemorySource: AgentPresetSource = {
  id: VCP_MEMORY_SOURCE,
  name: "VCP 记忆",
  description: "按智能体的日记召回配置生成本轮记忆指令",
  kind: "source",
  isSystem: true,
  hasTemplate: true,
  slot: VCP_MEMORY_SLOT,
  defaultTemplate: "[系统通知]\n{{vcp_memory}}\n[系统通知结束]",
  defaultRole: "user",
  supportedRoles: ["system", "user"],
  turnScopedSystem: true,
  templateForRole(text, role) {
    const notice = /^\s*\[系统通知\]([\s\S]*)\[系统通知结束\]\s*$/.exec(text);
    if (role === "user")
      return notice ? text : `[系统通知]\n${text}\n[系统通知结束]`;
    return notice ? notice[1].replace(/^\r?\n|\r?\n$/g, "") : text;
  },
  preserveMessageBoundary: true,
  defaultInjection: {
    type: "anchor",
    anchorTarget: "chat_history",
    anchorPosition: "after",
    order: 100,
  },
  validateTemplate(text, role) {
    if (text.split(VCP_MEMORY_SLOT).length !== 2)
      return "请在 VCP 记忆模板中保留一个 {{vcp_memory}}";
    if (role && role !== "system" && role !== "user")
      return "VCP 记忆支持 System 和 User 角色";
    if (
      role === "user" &&
      (!text.trimStart().startsWith("[系统通知]") ||
        !text.trimEnd().endsWith("[系统通知结束]"))
    )
      return "User 记忆消息请使用 [系统通知] 和 [系统通知结束] 包裹";
  },
};
export const vcpAgentContribution: AgentModuleContribution = {
  moduleId: VCP_MODULE_ID,
  exchange: { fields: { memory: "portable", environment: "portable" } },
  sources: [vcpMemorySource, vcpEnvironmentSource],
  processors: [VCP_MEMORY_PROCESSOR],
  validateConfig(value) {
    if (!object(value)) return "VCP 配置格式无效";
    if (value.environment !== undefined) {
      const env = value.environment;
      if (
        !object(env) ||
        typeof env.enabled !== "boolean" ||
        typeof env.template !== "string"
      )
        return "请填写有效的 VCP 环境配置";
      if (env.enabled && !env.template.trim())
        return "启用 VCP 环境后请填写环境模板";
    }
    if (value.memory === undefined) return;
    if (
      !object(value.memory) ||
      typeof value.memory.enabled !== "boolean" ||
      typeof value.memory.directiveText !== "string"
    )
      return "请填写有效的 VCP 记忆配置";
    if (value.memory.enabled && !value.memory.directiveText.trim())
      return "启用 VCP 记忆后请填写日记召回指令";
  },
};
