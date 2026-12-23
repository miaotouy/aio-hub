// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  rewriteAgentAssetReferences,
  upgradeFields,
} from "../../shared/agents/exchange-policy";
import {
  isAgentShortId,
  parseQualifiedAssetNamespace,
  qualifiedAssetNamespace,
  type AgentAssetExchangeMetadata,
  type AgentAssetIdentity,
} from "../../shared/agents/exchange-format";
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

export interface ImportedAssetNamespace extends AgentAssetIdentity {
  entries: ReadonlyMap<string, string | null>;
}

export function remapImportedAssetReferences(
  agent: ChatAgent,
  config: Partial<ChatAgent>,
  exchange: AgentAssetExchangeMetadata,
  own: ImportedAssetNamespace,
  members: ReadonlyMap<string, ImportedAssetNamespace | null>,
  local: ReadonlyMap<string, AgentAssetIdentity>
) {
  const dependencies = new Map<string, AgentAssetIdentity | null>();
  for (const identity of exchange.assetDependencies ?? []) {
    if (!identity.shortId) continue;
    const previous = dependencies.get(identity.shortId);
    if (previous === undefined || previous?.agentId !== identity.agentId)
      dependencies.set(
        identity.shortId,
        previous === undefined ? identity : null
      );
  }
  const member = (id: string) =>
    id === exchange.assetNamespace?.agentId ? own : members.get(id);
  const incoming = {
    description:
      config.description === undefined ? undefined : agent.description,
    visualGuideline:
      config.visualGuideline === undefined ? undefined : agent.visualGuideline,
    presetMessages:
      config.presetMessages === undefined ? undefined : agent.presetMessages,
    greetings: config.greetings === undefined ? undefined : agent.greetings,
  };
  const references = new Set<string>();
  rewriteAgentAssetReferences(
    incoming,
    (value, binding) => {
      const identity =
        binding ??
        parseQualifiedAssetNamespace(value) ??
        (value === exchange.assetNamespace?.shortId
          ? exchange.assetNamespace
          : dependencies.get(value));
      if (!identity) return isAgentShortId(value) ? `unbound~${value}` : value;
      const target = member(identity.agentId);
      if (target?.shortId) references.add(target.shortId);
      return (
        target?.shortId ??
        local.get(identity.agentId)?.shortId ??
        qualifiedAssetNamespace(identity)
      );
    },
    (binding) => {
      const target = member(binding.agentId);
      const entryId = target?.entries.get(binding.entryId);
      if (target && entryId) {
        const { agentId, shortId, name } = target;
        return { agentId, entryId, shortId, name };
      }
      const display =
        local.get(binding.agentId) ??
        exchange.assetDependencies?.find(
          ({ agentId }) => agentId === binding.agentId
        );
      return { ...display, ...binding };
    }
  );
  if (incoming.description !== undefined)
    agent.description = incoming.description;
  if (incoming.visualGuideline !== undefined)
    agent.visualGuideline = incoming.visualGuideline;
  return references;
}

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
