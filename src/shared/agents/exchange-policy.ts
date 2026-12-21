// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { stripDefaultContextCompressionPromptsFromParameters } from "../chat/llm";
import { requiredPresetFeatures } from "@aiohub/agent-preset-core";
import { getMessageReasoning, getMessageText } from "../chat/message-parts";
import { migrateAgentSchema } from "./agent-schema";
import {
  CURRENT_AGENT_PACKAGE_HEADER,
  LEGACY_AGENT_EXPORT,
  ORDERED_AGENT_FEATURE,
} from "./exchange-format";
import type { ChatAgent } from "./types";
import { portableModuleConfig } from "./module-contributions";

/** Every persisted field has an owner. Only explicitly shared fields enter a package. */
export const agentFields = {
  id: "local",
  repositoryRevision: "local",
  presetOrigin: "local",
  assetCollection: "local",
  createdAt: "local",
  lastUsedAt: "local",
  recallMigrationIssues: "local",
  profileId: "local",
  userProfileId: "local",
  quickActionSetIds: "local",
  worldbookIds: "local",
  name: "identity",
  displayName: "identity",
  description: "identity",
  category: "identity",
  agentSchemaVersion: "identity",
  agentVersion: "upgrade",
  tags: "tags",
  modelId: "model",
  subAgentConfig: "model",
  presetMessages: "preset",
  presetGroups: "preset",
  presetSources: "preset",
  displayPresetCount: "preset",
  greetings: "opening",
  defaultGreetingId: "opening",
  icon: "avatar",
  avatarHistory: "avatar",
  assets: "resources",
  assetGroups: "resources",
  parameters: "parameters",
  moduleConfig: "modules",
  llmThinkRules: "upgrade",
  richTextStyleOptions: "upgrade",
  virtualTimeConfig: "upgrade",
  regexConfig: "upgrade",
  interactionConfig: "upgrade",
  worldbookSettings: "upgrade",
  streamEffect: "preferences",
  toolDisplay: "preferences",
  defaultToolCallCollapsed: "preferences",
  visualGuideline: "preferences",
  variableConfig: "preferences",
  recallConfig: "retrieval",
  recallSettings: "retrieval",
  knowledgeAccess: "retrieval",
  toolCallConfig: "tools",
  extensionConfig: "tools",
} as const satisfies Record<
  keyof ChatAgent,
  | "local"
  | "identity"
  | "upgrade"
  | "tags"
  | "model"
  | "preset"
  | "opening"
  | "avatar"
  | "resources"
  | "parameters"
  | "modules"
  | "preferences"
  | "retrieval"
  | "tools"
>;

type LocalKey = {
  [K in keyof typeof agentFields]: (typeof agentFields)[K] extends "local"
    ? K
    : never;
}[keyof typeof agentFields];
export type PortableAgent = Omit<ChatAgent, LocalKey>;
const fields = Object.keys(agentFields) as (keyof ChatAgent)[];
export const upgradeFields = fields.filter(
  (key) => agentFields[key] === "upgrade"
);

export function portableAgent(agent: ChatAgent) {
  const result = structuredClone(
    Object.fromEntries(
      fields
        .filter(
          (key) => agentFields[key] !== "local" && agent[key] !== undefined
        )
        .map((key) => [key, agent[key]])
    )
  ) as PortableAgent;
  migrateAgentSchema(result);
  if (result.moduleConfig)
    result.moduleConfig = portableModuleConfig(result.moduleConfig);
  if (result.subAgentConfig) delete result.subAgentConfig.isBuiltinBaseline;
  // Keep retrieval preferences separate from access to this machine's collections.
  if (result.recallConfig) {
    result.recallConfig.bindings = [];
    result.recallConfig.enabled = false;
  }
  if (result.knowledgeAccess) {
    result.knowledgeAccess.allowedLibraryIds = [];
    result.knowledgeAccess.enabled = false;
    result.knowledgeAccess.allowSearchAll = false;
  }
  const parameters = stripDefaultContextCompressionPromptsFromParameters(
    result.parameters
  ) ?? { maxTokens: DEFAULT_MAX_OUTPUT_TOKENS };
  const presetMessages = result.presetMessages ?? [];
  for (const message of presetMessages) {
    if (!message.metadata) continue;
    delete message.metadata.lastCalcHash;
    delete message.metadata.contentTokens;
    if (!Object.keys(message.metadata).length) delete message.metadata;
  }
  return { ...result, parameters, presetMessages };
}

export function createAgentPackage(agent: ReturnType<typeof portableAgent>) {
  return {
    ...CURRENT_AGENT_PACKAGE_HEADER,
    requiredFeatures: [
      ...requiredPresetFeatures(agent.presetMessages),
      ORDERED_AGENT_FEATURE,
    ],
    agents: [agent],
  };
}

/** Only the explicit compatibility writer emits either historical `version` field. */
export function createLegacyAgentPackage(
  data: ReturnType<typeof portableAgent>
) {
  const { agentSchemaVersion: _schema, ...agent } = data;
  const requiredFeatures = requiredPresetFeatures(agent.presetMessages);
  const presetMessages = agent.presetMessages.map((message) => {
    const reasoningContent = getMessageReasoning(message);
    const {
      reasoningArtifacts,
      reasoningStateStatus,
      reasoningStateWarning,
      ...metadata
    } = message.metadata ?? {};
    return {
      ...message,
      content: getMessageText(message),
      metadata: {
        ...metadata,
        ...(reasoningContent ? { reasoningContent } : {}),
      },
    };
  });
  return {
    type: LEGACY_AGENT_EXPORT,
    version: requiredFeatures.length ? 2 : 1,
    ...(requiredFeatures.length ? { requiredFeatures } : {}),
    agents: [
      {
        ...agent,
        ...(agent.toolDisplay?.tool && {
          defaultToolCallCollapsed: agent.toolDisplay.tool === "collapsed",
        }),
        version: agent.recallConfig || agent.recallSettings ? 4 : 3,
        presetMessages,
      },
    ],
  };
}

export { clearExchangeMetadata } from "./exchange-format";

/** Repeated imports wrap a package member in a fresh private batch directory. */
export function unwrappedAssetPath(path: string) {
  return path.replace(/^(?:assets\/import-[^/]+\/)+(?=assets\/)/, "");
}
