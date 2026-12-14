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
  /** Omit for opaque, portable namespaces. A declared schema opts into field-level exchange. */
  exchange?: {
    fields: Readonly<Record<string, "portable" | "resource" | "local">>;
    defaults?: Readonly<Record<string, JsonValue>>;
    merge?: "replace" | "patch";
  };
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

/** Existing and unknown namespaces round-trip intact until their owner declares field policies. */
export function portableModuleConfig(
  config: AgentModuleConfig
): AgentModuleConfig {
  if (typeof config !== "object" || !config || Array.isArray(config))
    throw Error("智能体模块配置格式无效");
  const result = { ...config };
  for (const { moduleId, exchange } of agentModuleContributions) {
    if (!exchange || !Object.prototype.hasOwnProperty.call(config, moduleId))
      continue;
    const value = config[moduleId];
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error(`模块 ${moduleId} 配置格式无效`);
    result[moduleId] = Object.fromEntries(
      Object.entries(exchange.fields)
        .filter(
          ([key, mode]) =>
            mode !== "local" && Object.prototype.hasOwnProperty.call(value, key)
        )
        .map(([key]) => [key, value[key]])
    );
  }
  return result;
}

export function importModuleConfig(
  input: AgentModuleConfig,
  current?: AgentModuleConfig
): AgentModuleConfig {
  const result = portableModuleConfig(input);
  for (const { moduleId, exchange } of agentModuleContributions) {
    if (!exchange || !Object.prototype.hasOwnProperty.call(result, moduleId))
      continue;
    const previous = current?.[moduleId];
    const base =
      previous && typeof previous === "object" && !Array.isArray(previous)
        ? previous
        : {};
    const retained =
      exchange.merge === "patch"
        ? base
        : Object.fromEntries(
            Object.entries(base).filter(
              ([key]) => exchange.fields[key] === "local"
            )
          );
    result[moduleId] = {
      ...exchange.defaults,
      ...retained,
      ...(result[moduleId] as Record<string, JsonValue>),
    };
  }
  return result;
}
