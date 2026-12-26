// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { stripDefaultContextCompressionPromptsFromParameters } from "../chat/llm";
import {
  mapPresetCompositionText,
  requiredPresetFeatures,
  validatePresetComposition,
} from "@aiohub/agent-preset-core";
import {
  applyMessageTextEdits,
  getMessageReasoning,
  getMessageText,
} from "../chat/message-parts";
import type { PresetAttachmentRef } from "../chat/types/message";
import { messageAssetPattern } from "./asset-bindings";
import { migrateAgentSchema } from "./agent-schema";
import {
  CURRENT_AGENT_PACKAGE_HEADER,
  AGENT_ASSET_NAMESPACE_FEATURE,
  LEGACY_AGENT_EXPORT,
  ORDERED_AGENT_FEATURE,
  isAgentShortId,
  parseQualifiedAssetNamespace,
  type AgentAssetIdentity,
  type AgentAssetExchangeMetadata,
} from "./exchange-format";
import type { ChatAgent } from "./types";
import { portableModuleConfig } from "./module-contributions";

/** Every persisted field has an owner. Only explicitly shared fields enter a package. */
export const agentFields = {
  id: "local",
  shortId: "local",
  assetLibraries: "local",
  assetListLibraries: "local",
  repositoryRevision: "local",
  presetOrigin: "local",
  createdAt: "local",
  lastUsedAt: "local",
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
  chatAppearance: "preferences",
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
export type PortableAgent = Omit<ChatAgent, LocalKey> &
  AgentAssetExchangeMetadata;
const fields = Object.keys(agentFields) as (keyof ChatAgent)[];
export const upgradeFields = fields.filter(
  (key) => agentFields[key] === "upgrade"
);

type AssetBinding = NonNullable<PresetAttachmentRef["binding"]>;
type AssetReferenceText = Pick<
  ChatAgent,
  "description" | "visualGuideline" | "presetMessages" | "greetings"
>;

/** Visit only the fields that carry message/agent prose and structured asset references. */
export function rewriteAgentAssetReferences(
  agent: AssetReferenceText,
  namespace: (value: string, binding?: AssetBinding) => string,
  mapBinding: (binding: AssetBinding) => AssetBinding
) {
  const address = (ref: string, binding?: AssetBinding) =>
    ref.replace(
      /^(agent-asset:\/\/|aio-asset:\/\/)([^/]+)(\/[^/]+\/[^/]+)$/,
      (_, protocol, owner, tail) => {
        const decoded = parseQualifiedAssetNamespace(owner)
          ? owner
          : decodeNamespace(owner);
        const next = namespace(decoded, binding);
        return next === decoded ? ref : protocol + next + tail;
      }
    );
  const mapText = (text: string) =>
    text.replace(messageAssetPattern, (ref) => address(ref));
  for (const key of ["description", "visualGuideline"] as const)
    if (typeof agent[key] === "string") agent[key] = mapText(agent[key]);
  for (const greeting of agent.greetings ?? [])
    if (typeof greeting?.content === "string")
      greeting.content = mapText(greeting.content);
  for (const message of agent.presetMessages ?? []) {
    const bindings = message.metadata?.assetBindings;
    for (const [type, text] of [
      ["text", getMessageText(message)],
      ["reasoning", getMessageReasoning(message)],
    ] as const) {
      const edits = [...text.matchAll(messageAssetPattern)].flatMap((match) => {
        const ref = match[0];
        const replacement = address(ref, bindings?.[ref]);
        return replacement === ref
          ? []
          : [
              {
                start: match.index,
                end: match.index + ref.length,
                text: replacement,
              },
            ];
      });
      if (edits.length)
        message.content = applyMessageTextEdits(message.content, type, edits);
    }
    if (
      message.presetComposition &&
      !validatePresetComposition(message.presetComposition).length
    )
      message.presetComposition = mapPresetCompositionText(
        message.presetComposition,
        mapText
      );
    if (bindings)
      message.metadata!.assetBindings = Object.fromEntries(
        Object.entries(bindings).map(([ref, binding]) => [
          address(ref, binding),
          mapBinding(binding),
        ])
      );
    for (const attachment of message.presetAttachments ?? [])
      if (attachment?.binding)
        attachment.binding = mapBinding(attachment.binding);
  }
}

function decodeNamespace(value: string) {
  try {
    const decoded = decodeURIComponent(value);
    return isAgentShortId(decoded) ? decoded : value;
  } catch {
    return value;
  }
}

type AssetLibraryIdentity = Pick<
  ChatAgent,
  "id" | "shortId" | "name" | "displayName"
>;
export function agentAssetIdentity(
  agent: AssetLibraryIdentity
): AgentAssetIdentity {
  return {
    agentId: agent.id,
    ...(isAgentShortId(agent.shortId) ? { shortId: agent.shortId } : {}),
    name: agent.displayName || agent.name,
  };
}

export function portableAgent(
  agent: ChatAgent,
  libraries: readonly AssetLibraryIdentity[] = []
) {
  const result = structuredClone(
    Object.fromEntries(
      fields
        .filter(
          (key) => agentFields[key] !== "local" && agent[key] !== undefined
        )
        .map((key) => [key, agent[key]])
    )
  ) as unknown as PortableAgent;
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
  const data = { ...result, parameters, presetMessages };
  const own = agentAssetIdentity(agent);
  const known = new Map(
    libraries.map((library) => [library.id, agentAssetIdentity(library)])
  );
  known.set(own.agentId, own);
  const byCode = new Map(
    [...known.values()].map((identity) => [identity.shortId, identity])
  );
  const dependencies = new Map<string, AgentAssetIdentity>();
  const remember = ({ agentId, shortId, name }: AgentAssetIdentity) => {
    const identity = {
      agentId,
      ...(shortId ? { shortId } : {}),
      ...(name ? { name } : {}),
    };
    const knownIdentity = known.get(identity.agentId) ?? identity;
    if (identity.agentId !== own.agentId)
      dependencies.set(identity.agentId, {
        ...dependencies.get(identity.agentId),
        ...knownIdentity,
      });
    return knownIdentity;
  };
  rewriteAgentAssetReferences(
    data,
    (value, binding) => {
      const identity =
        binding ?? parseQualifiedAssetNamespace(value) ?? byCode.get(value);
      if (identity) remember(identity);
      return value;
    },
    ({ entryId, agentId, shortId, name }) => {
      const identity = remember({ agentId, shortId, name });
      return { ...identity, entryId };
    }
  );
  data.assetNamespace = own;
  if (dependencies.size) data.assetDependencies = [...dependencies.values()];
  return data;
}

const namespaceFeatures = (agent: PortableAgent) =>
  agent.assetDependencies?.length ||
  agent.presetMessages?.some(
    (message) =>
      message.presetAttachments?.some((attachment) => attachment?.binding) ||
      Object.keys(message.metadata?.assetBindings ?? {}).length
  )
    ? [AGENT_ASSET_NAMESPACE_FEATURE]
    : [];

export function createAgentPackage(agent: ReturnType<typeof portableAgent>) {
  return {
    ...CURRENT_AGENT_PACKAGE_HEADER,
    requiredFeatures: [
      ...requiredPresetFeatures(agent.presetMessages),
      ...namespaceFeatures(agent),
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
  const requiredFeatures = [
    ...requiredPresetFeatures(agent.presetMessages),
    ...namespaceFeatures(agent),
  ];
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
