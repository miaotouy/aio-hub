// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  normalizeMessageNodeContent,
  type MessagePart,
} from "../chat/message-parts";
import {
  toolDisplayPreferences,
  type ToolDisplayPreferences,
} from "../chat/tool-display";
import { normalizeStaticRecallEntries } from "../recall/static-entries";

// Earlier clients set version 2/3 at creation and 4 only when migrating Recall.
// All three can contain either strings or parts, so inspect the actual bodies.
export const AGENT_SCHEMA_VERSION = 5;
export class AgentExchangeError extends Error {}

export function readAgentSchemaVersion(value: object): number {
  const { version, agentSchemaVersion, packageFormatVersion } = value as Record<
    string,
    unknown
  >;
  if (
    packageFormatVersion !== undefined ||
    (version !== undefined && agentSchemaVersion !== undefined)
  )
    throw new AgentExchangeError("角色结构版本字段冲突，请检查智能体配置");
  if (version === undefined && agentSchemaVersion === undefined) return 0;
  const explicit = agentSchemaVersion !== undefined;
  const number = explicit ? agentSchemaVersion : version;
  if (
    typeof number !== "number" ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > (explicit ? AGENT_SCHEMA_VERSION : 4)
  )
    throw new AgentExchangeError("暂不支持此角色的结构版本，请更新应用后重试");
  return number;
}

/** Upgrade a caller-owned draft. The author's agentVersion is independent. */
export function migrateAgentSchema(agent: {
  toolDisplay?: ToolDisplayPreferences;
  toolCallConfig?: { skillAccess?: object };
  recallConfig?: object;
  defaultToolCallCollapsed?: boolean;
  agentSchemaVersion?: number;
  presetMessages?: { content: MessagePart[]; metadata?: object }[];
}): boolean {
  const version = readAgentSchemaVersion(agent);
  let changed = version < AGENT_SCHEMA_VERSION;
  for (const config of [agent.toolCallConfig, agent.recallConfig]) {
    if (
      config &&
      typeof config === "object" &&
      "autoInjectIfMacroMissing" in config
    ) {
      delete config.autoInjectIfMacroMissing;
      changed = true;
    }
  }
  const recall = agent.recallConfig;
  if (recall && "bindings" in recall && Array.isArray(recall.bindings)) {
    for (const binding of recall.bindings) {
      if (binding?.when !== "static" || !Array.isArray(binding.whenParams))
        continue;
      const entries = normalizeStaticRecallEntries(binding.whenParams);
      if (entries.length !== binding.whenParams.length) {
        binding.whenParams = entries;
        changed = true;
      }
    }
  }
  const skills = agent.toolCallConfig?.skillAccess;
  if (skills && typeof skills === "object" && "autoInject" in skills) {
    delete skills.autoInject;
    changed = true;
  }
  if ("defaultToolCallCollapsed" in agent) {
    const preferences = toolDisplayPreferences(agent);
    if (Object.keys(preferences).length) agent.toolDisplay = preferences;
    else delete agent.toolDisplay;
    delete agent.defaultToolCallCollapsed;
    changed = true;
  }
  for (const message of agent.presetMessages ?? []) {
    if (
      !Array.isArray(message.content) ||
      (message.metadata && "reasoningContent" in message.metadata)
    )
      changed = true;
    normalizeMessageNodeContent(message);
  }
  // 旧版图片渠道和收藏设置随下次正常保存清理，保留现有分组与素材。
  for (const key of ["assetImageAccess", "assetCollection"]) {
    if (key in agent) {
      Reflect.deleteProperty(agent, key);
      changed = true;
    }
  }
  delete (agent as { version?: unknown }).version;
  agent.agentSchemaVersion = AGENT_SCHEMA_VERSION;
  return changed;
}
