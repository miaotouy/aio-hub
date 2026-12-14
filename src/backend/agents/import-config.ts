// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { upgradeFields } from "../../shared/agents/exchange-policy";
import { mergeAgentModuleConfig } from "../../shared/agents/module-contributions";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { normalizePresetGroupState } from "@aiohub/agent-preset-core";
import { importPresetMessage } from "../../shared/chat/preset-content";
import { migrateAgent } from "../../shared/agents/migration";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  AgentCategory,
  AgentCategoryLabels,
  type ChatAgent,
} from "../../shared/agents/types";
import {
  DEFAULT_AGENT_KNOWLEDGE_ACCESS,
  normalizeAgentKnowledgeAccess,
} from "../../shared/agents/knowledge-access";
export function sanitizeImportedAgent(agent: Partial<ChatAgent>): ChatAgent {
  const source = structuredClone(agent) as ChatAgent;
  delete source.repositoryRevision;
  migrateAgent(source);
  source.presetMessages = (source.presetMessages ?? []).map(
    (message: import("../../shared/chat/types/message").ChatMessageNode) =>
      importPresetMessage(message)
  );
  source.presetMessages = normalizePresetGroupState(
    source.presetMessages,
    source.presetGroups
  );
  const sanitized = {
    ...source,
    parameters: {
      maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      ...(source.parameters || {}),
    },
    presetMessages: source.presetMessages ?? [],
    greetings: source.greetings ?? [],
    avatarHistory: source.avatarHistory ?? [],
    worldbookIds: source.worldbookIds ?? [],
    quickActionSetIds: source.quickActionSetIds ?? [],
    presetGroups: source.presetGroups ?? [],
    presetSources: source.presetSources ?? [],
    subAgentConfig: source.subAgentConfig ?? { enabled: false },
    extensionConfig: source.extensionConfig ?? {
      ...DEFAULT_AGENT_EXTENSION_CONFIG,
      enabled: true,
      extensionToggles: {},
      defaultExtensionEnabled: true,
    },
    toolCallConfig: source.toolCallConfig ?? {
      enabled: false,
      mode: "auto",
      toolToggles: {},
      methodToggles: {},
      autoApproveTools: {},
      autoApproveMethods: {},
      defaultToolEnabled: false,
      defaultAutoApprove: false,
      maxIterations: 20,
      timeout: 30000,
      parallelExecution: false,
      protocol: "vcp",
      convertToolRoleToUser: true,
    },
    recallConfig: source.recallConfig ?? {
      enabled: false,
      bindings: [],
      groups: [],
      autoInjectIfMacroMissing: true,
      autoInjectPosition: "context_head",
    },
    recallSettings: source.recallSettings ?? {
      defaultPresetId: "comprehensive",
    },
    knowledgeAccess: normalizeAgentKnowledgeAccess(
      source.knowledgeAccess ?? DEFAULT_AGENT_KNOWLEDGE_ACCESS
    ),
  };
  return sanitized;
}

export function importedCategory(value: unknown): AgentCategory | undefined {
  if (typeof value !== "string") return undefined;
  if (Object.values(AgentCategory).includes(value as AgentCategory))
    return value as AgentCategory;
  return (Object.entries(AgentCategoryLabels).find(
    ([, label]) => label === value
  )?.[0] ??
    (
      {
        工具: AgentCategory.Workflow,
        编程: AgentCategory.Expert,
        写作: AgentCategory.Creative,
        角色扮演: AgentCategory.Character,
        助手: AgentCategory.Assistant,
      } as Record<string, AgentCategory>
    )[value]) as AgentCategory | undefined;
}
export function mergeAgentUpgrade(
  current: ChatAgent,
  input: Partial<ChatAgent>
): ChatAgent {
  const merged: ChatAgent = {
    ...current,
    moduleConfig: mergeAgentModuleConfig(
      current.moduleConfig,
      input.moduleConfig
    ),
    parameters: { ...current.parameters, ...input.parameters },
    tags: [...new Set([...(current.tags ?? []), ...(input.tags ?? [])])],
  };
  for (const key of upgradeFields)
    if (input[key] != null) Object.assign(merged, { [key]: input[key] });
  if (input.presetMessages !== undefined) {
    merged.presetMessages = input.presetMessages;
    merged.presetGroups = input.presetGroups ?? [];
    merged.presetSources = input.presetSources ?? [];
    merged.displayPresetCount = input.displayPresetCount;
  }
  if (input.greetings !== undefined) {
    merged.greetings = input.greetings;
    merged.defaultGreetingId = input.greetings?.some(
      (g) => g.id === input.defaultGreetingId
    )
      ? input.defaultGreetingId
      : undefined;
  }
  if (input.assets !== undefined) {
    merged.assets = input.assets;
    merged.assetGroups = input.assetGroups ?? [];
  } else if (input.assetGroups !== undefined)
    merged.assetGroups = input.assetGroups;
  return merged;
}
