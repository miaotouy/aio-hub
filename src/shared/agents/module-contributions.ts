// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "@aiohub/llm-core";
import type { ContextAnchorDefinition } from "../chat/anchors";
import type { ContextProcessorDescriptor } from "../chat/pipeline/types";
import { vcpAgentContribution } from "../vcp/agent-contribution";

export type AgentModuleConfig = Record<string, JsonValue>;
export interface AgentPresetSource extends ContextAnchorDefinition {
  kind: "source";
  slot: string;
  supportedRoles: readonly ("system" | "user" | "assistant")[];
  defaultRole: "system" | "user" | "assistant";
  /** Keep protocol messages separate and in position through formatting. */
  preserveMessageBoundary?: boolean;
  /** A trailing system message from this source applies to the current request. */
  turnScopedSystem?: boolean;
  /** Defer this source's template to its own processor, including colliding macro names. */
  literalMacros?: boolean;
  defaultInjection?: import("../chat/types/message").ChatMessageNode["injectionStrategy"];
  /** Adapt the author template when switching roles, before expanding the slot. */
  templateForRole?(text: string, role: "system" | "user"): string;
  validateTemplate?(text: string, role?: string): string | undefined;
}
export interface AgentModuleContribution {
  moduleId: string;
  sources: readonly AgentPresetSource[];
  processors: readonly ContextProcessorDescriptor[];
  validateConfig(value: JsonValue): string | undefined;
}

/** Built-in module catalogue, available before any page or backend scope opens. */
export const agentModuleContributions: readonly AgentModuleContribution[] = [
  vcpAgentContribution,
];
export function getAgentPresetSource(id?: string) {
  return agentModuleContributions
    .flatMap((entry) => entry.sources)
    .find((source) => source.id === id);
}
export function validateAgentModuleConfig(
  config?: AgentModuleConfig
): string | undefined {
  if (config === undefined) return;
  if (!config || typeof config !== "object" || Array.isArray(config))
    return "智能体模块配置格式无效";
  for (const contribution of agentModuleContributions) {
    const value = config[contribution.moduleId];
    if (value === undefined) continue;
    const error = contribution.validateConfig(value);
    if (error) return error;
  }
}

/** Later presets replace a complete module namespace, including explicit false values. */
export function mergeAgentModuleConfig(
  ...configs: (AgentModuleConfig | undefined)[]
): AgentModuleConfig {
  return Object.assign({}, ...configs.filter(Boolean));
}
