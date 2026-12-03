// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type {
  LlmAdapterId,
  LlmExecutionModel,
  LlmExecutionProfile,
  LlmOperation,
  ModelRouteBinding,
  ProviderExecutionDefault,
  ResolvedModelExecution,
} from "./types/routing";

/**
 * Channel identities and their protocol defaults. Aggregate channels resolve
 * through model routing and remap the compatibility view to a wire protocol;
 * direct providers retain their original type on the default execution path.
 */
export const PROVIDER_EXECUTION_DEFAULTS: Readonly<
  Record<string, ProviderExecutionDefault>
> = {
  openai: {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      rerank: "jina-rerank",
      image: "openai-image-generation",
    },
  },
  "openai-compatible": {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      rerank: "jina-rerank",
      image: "openai-image-generation",
    },
  },
  azure: {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: { embedding: "openai-embeddings" },
  },
  deepseek: {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: { embedding: "openai-embeddings" },
  },
  siliconflow: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  groq: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  fireworks: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  deepinfra: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  huggingface: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  modelscope: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  vcp: {
    aggregate: true,
    preferModelProtocols: false,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  // Direct-provider and legacy aliases present in the desktop adapter registry.
  mistral: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  perplexity: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  together: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  lmstudio: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      image: "openai-image-generation",
    },
  },
  vllm: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  volcengine: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  dashscope: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  zhipu: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  moonshot: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  ollama: {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
    },
  },
  // Local audio.cpp inference server. OpenAI-compatible TTS/ASR endpoints.
  audiocpp: {
    defaultAdapterId: "openai-chat-completions",
    operationAdapters: { transcription: "openai-audio-transcriptions" },
    defaultOperation: "chat",
  },
  openrouter: {
    aggregate: true,
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      decision: "openrouter-decisions",
      image: "openai-image-generation",
    },
  },
  "openai-responses": {
    defaultAdapterId: "openai-responses",
    defaultOperation: "chat",
    operationAdapters: {
      embedding: "openai-embeddings",
      image: "openai-responses",
    },
  },
  typesafe: {
    defaultOperation: "decision",
    operationAdapters: { decision: "typesafe-system-one" },
  },
  claude: {
    defaultAdapterId: "anthropic-messages",
    defaultOperation: "chat",
  },
  gemini: {
    defaultAdapterId: "gemini-generate-content",
    defaultOperation: "chat",
    operationAdapters: {
      embedding: "gemini-generate-content",
      image: "gemini-generate-content",
      audio: "gemini-generate-content",
      video: "gemini-generate-content",
    },
  },
  cohere: {
    defaultAdapterId: "cohere-chat",
    defaultOperation: "chat",
    operationAdapters: { embedding: "cohere-chat", rerank: "jina-rerank" },
  },
  vertexai: {
    defaultAdapterId: "vertex-google",
    defaultOperation: "chat",
    operationAdapters: { embedding: "vertex-google" },
  },
  xai: {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      image: "openai-image-generation",
    },
  },
  "suno-newapi": {
    defaultAdapterId: "suno-newapi",
    defaultOperation: "music",
  },
  "minimax-music": {
    defaultAdapterId: "minimax-music",
    defaultOperation: "music",
  },
  // Aggregate channel identities. They have no wire adapter of their own and
  // delegate to protocol adapters through model bindings, discovery, the
  // user-configured channel routing defaults, or the built-in model route
  // table (OpenCode Go). Unresolved models fail with a recoverable
  // UnresolvedModelRouteError instead of guessing from model identifiers.
  "new-api": {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      rerank: "jina-rerank",
      image: "openai-image-generation",
    },
    aggregate: true,
  },
  sub2api: {
    defaultAdapterId: "openai-chat-completions",
    defaultOperation: "chat",
    operationAdapters: {
      transcription: "openai-audio-transcriptions",
      embedding: "openai-embeddings",
      rerank: "jina-rerank",
      image: "openai-image-generation",
    },
    aggregate: true,
  },
  // Generic manual aggregate mode: no server extension fields are assumed,
  // so every model needs an explicit binding, probe result, or channel
  // routing default before execution.
  "aggregate-compatible": {
    defaultOperation: "chat",
    aggregate: true,
  },
  // OpenCode Go subscription API. The official model table maps each model to
  // exactly one protocol; models added by OpenCode after this table was
  // shipped stay unresolved until the user binds or probes them.
  "opencode-go": {
    defaultOperation: "chat",
    modelRoutes: {
      "grok-4.5": "openai-chat-completions",
      "glm-5.2": "openai-chat-completions",
      "glm-5.1": "openai-chat-completions",
      "kimi-k3": "openai-chat-completions",
      "kimi-k2.7-code": "openai-chat-completions",
      "kimi-k2.6": "openai-chat-completions",
      "deepseek-v4-pro": "openai-chat-completions",
      "deepseek-v4-flash": "openai-chat-completions",
      "mimo-v2.5": "openai-chat-completions",
      "mimo-v2.5-pro": "openai-chat-completions",
      hy3: "openai-chat-completions",
      "gpt-5.6-luna": "openai-responses",
      "minimax-m3": "anthropic-messages",
      "minimax-m2.7": "anthropic-messages",
      "minimax-m2.5": "anthropic-messages",
      "qwen3.8-max": "anthropic-messages",
      "qwen3.7-max": "anthropic-messages",
      "qwen3.7-plus": "anthropic-messages",
      "qwen3.6-plus": "anthropic-messages",
    },
    aggregate: true,
  },
};

/** Maps a protocol adapter to the legacy profile type that implements it. */
export const ADAPTER_PROFILE_TYPES: Readonly<Record<LlmAdapterId, string>> = {
  "openai-chat-completions": "openai-compatible",
  "openai-responses": "openai-responses",
  "anthropic-messages": "claude",
  "gemini-generate-content": "gemini",
  "cohere-chat": "cohere",
  "vertex-google": "vertexai",
  "vertex-anthropic": "vertexai",
  "openai-audio-transcriptions": "openai-compatible",
  "openai-embeddings": "openai-compatible",
  "jina-rerank": "openai-compatible",
  "typesafe-system-one": "typesafe",
  "openrouter-decisions": "openrouter",
  "openai-image-generation": "openai-compatible",
  "suno-newapi": "suno-newapi",
  "minimax-music": "minimax-music",
};

const ADAPTER_ENDPOINT_KEYS: Readonly<Partial<Record<LlmAdapterId, string>>> = {
  "openai-chat-completions": "chatCompletions",
  "openai-responses": "responses",
  "anthropic-messages": "anthropicMessages",
  "gemini-generate-content": "geminiGenerateContent",
  "openai-audio-transcriptions": "audioTranscriptions",
  "openai-embeddings": "embeddings",
  "jina-rerank": "rerank",
  "typesafe-system-one": "systemOne",
  "openrouter-decisions": "decisions",
  "openai-image-generation": "imagesGenerations",
};

const ENDPOINT_TYPE_ADAPTERS: Readonly<Record<string, LlmAdapterId>> = {
  openai: "openai-chat-completions",
  "openai-chat": "openai-chat-completions",
  "openai-chat-completions": "openai-chat-completions",
  "openai-response": "openai-responses",
  "openai-responses": "openai-responses",
  anthropic: "anthropic-messages",
  "anthropic-messages": "anthropic-messages",
  gemini: "gemini-generate-content",
  "gemini-generate-content": "gemini-generate-content",
  "audio-transcriptions": "openai-audio-transcriptions",
  "openai-audio-transcriptions": "openai-audio-transcriptions",
  embeddings: "openai-embeddings",
  "openai-embeddings": "openai-embeddings",
  rerank: "jina-rerank",
  "jina-rerank": "jina-rerank",
  decisions: "openrouter-decisions",
  "openrouter-decisions": "openrouter-decisions",
  typesafe: "typesafe-system-one",
  "system-one": "typesafe-system-one",
  "typesafe-system-one": "typesafe-system-one",
  "image-generation": "openai-image-generation",
  "openai-image-generation": "openai-image-generation",
};

const ADAPTER_OPERATIONS: Readonly<
  Record<LlmAdapterId, readonly LlmOperation[]>
> = {
  "openai-chat-completions": ["chat"],
  "openai-responses": ["chat", "image"],
  "anthropic-messages": ["chat"],
  "gemini-generate-content": ["chat", "embedding", "image", "audio", "video"],
  "cohere-chat": ["chat", "embedding"],
  "vertex-google": ["chat", "embedding"],
  "vertex-anthropic": ["chat"],
  "openai-audio-transcriptions": ["transcription"],
  "openai-embeddings": ["embedding"],
  "jina-rerank": ["rerank"],
  "typesafe-system-one": ["decision"],
  "openrouter-decisions": ["decision"],
  "openai-image-generation": ["image"],
  "suno-newapi": ["music"],
  "minimax-music": ["music"],
};

/**
 * Lists the protocol adapters that can serve a given operation. Used by
 * routing editors to build per-operation adapter options.
 */
export function listAdaptersForOperation(
  operation: LlmOperation
): LlmAdapterId[] {
  return (Object.keys(ADAPTER_OPERATIONS) as LlmAdapterId[]).filter(
    (adapterId) => ADAPTER_OPERATIONS[adapterId].includes(operation)
  );
}

/**
 * Maps a service-reported endpoint type to the protocol adapter that can
 * serve the requested operation, or undefined when the endpoint type is
 * unknown or incompatible with the operation. The mapping is case-insensitive
 * and intentionally does not guess protocol from model identifiers.
 */
export function resolveAdapterIdForEndpointType(
  endpointType: string,
  operation: LlmOperation
): LlmAdapterId | undefined {
  const adapterId = ENDPOINT_TYPE_ADAPTERS[endpointType.toLowerCase()];
  if (!adapterId) return undefined;
  if (!ADAPTER_OPERATIONS[adapterId].includes(operation)) return undefined;
  return adapterId;
}

export interface ResolveModelExecutionOptions<
  TProfile extends LlmExecutionProfile,
  TModel extends LlmExecutionModel,
> {
  profile: TProfile;
  model: TModel;
  operation: LlmOperation;
  providerDefaults?: Readonly<Record<string, ProviderExecutionDefault>>;
}

/**
 * Raised when an aggregate channel cannot resolve a protocol for one model
 * operation. This is a recoverable configuration error: the user must choose
 * a protocol in the routing editor or confirm one through a probe before the
 * request can run. The resolver intentionally never guesses a protocol from
 * model identifiers.
 */
export class UnresolvedModelRouteError extends Error {
  readonly channelType: string;
  readonly modelId: string;
  readonly operation: LlmOperation;

  constructor(options: {
    channelType: string;
    modelId: string;
    operation: LlmOperation;
  }) {
    super(
      `Model "${options.modelId}" has no execution route for "${options.operation}" on aggregate channel "${options.channelType}". Choose a protocol in the model routing editor or confirm one with a probe first.`
    );
    this.name = "UnresolvedModelRouteError";
    this.channelType = options.channelType;
    this.modelId = options.modelId;
    this.operation = options.operation;
  }
}

/** True when the provider type delegates to protocol adapters (aggregate). */
export function isAggregateChannelType(
  type: string,
  providerDefaults: Readonly<
    Record<string, ProviderExecutionDefault>
  > = PROVIDER_EXECUTION_DEFAULTS
): boolean {
  return providerDefaults[type]?.aggregate === true;
}

/**
 * Resolves the protocol adapter and compatibility profile used for one model
 * operation. Explicit bindings win, followed by model preferences intersected
 * with an aggregate channel's declared endpoints, unique discovery and channel
 * defaults. The runtime never infers protocol preferences from model names.
 */
export function resolveModelExecution<
  TProfile extends LlmExecutionProfile,
  TModel extends LlmExecutionModel,
>(
  options: ResolveModelExecutionOptions<TProfile, TModel>
): ResolvedModelExecution<TProfile> {
  const { profile, model, operation } = options;
  const binding = model.routing?.bindings?.[operation];
  if (binding && isKnownAdapterId(binding.adapterId)) {
    return resolveBoundExecution(profile, operation, binding);
  }

  const defaults = options.providerDefaults ?? PROVIDER_EXECUTION_DEFAULTS;
  const providerDefault = defaults[profile.type];
  if (
    providerDefault?.aggregate &&
    providerDefault.preferModelProtocols !== false
  ) {
    const supported = new Set(
      (model.routing?.supportedEndpointTypes ?? [])
        .map((type) => resolveAdapterIdForEndpointType(type, operation))
        .filter((adapter) => adapter !== undefined)
    );
    const preferences = model.routing?.preferences?.[operation];
    const preferred = Array.isArray(preferences)
      ? preferences.find((adapter) => supported.has(adapter))
      : undefined;
    if (preferred) {
      const execution = resolveBoundExecution(profile, operation, {
        adapterId: preferred,
      });
      // Native adapters accept chatCompletions for legacy direct-provider
      // configs. An automatic protocol switch must use its own endpoint.
      if (preferred !== "openai-chat-completions" && profile.customEndpoints) {
        const customEndpoints = { ...profile.customEndpoints } as Record<
          string,
          string | undefined
        >;
        delete customEndpoints.chatCompletions;
        execution.effectiveProfile = {
          ...execution.effectiveProfile,
          customEndpoints,
        };
      }
      return {
        ...execution,
        routeSource: "model-preference",
      };
    }
  }

  const discoveredAdapter = resolveUniqueDiscoveredAdapter(
    model.routing?.supportedEndpointTypes,
    operation
  );
  if (discoveredAdapter) {
    return resolveBoundExecution(profile, operation, {
      adapterId: discoveredAdapter,
      source: "discovered",
    });
  }

  if (!providerDefault) {
    throw new Error(
      `No default execution adapter is registered for provider type: ${profile.type}`
    );
  }

  const aggregate = providerDefault.aggregate === true;
  const rawUserFallback = profile.options?.routingDefaults?.[operation];
  // Empty or unknown adapter strings are treated as unset so a cleared
  // channel default falls through to the built-in route or static default.
  const userFallback =
    typeof rawUserFallback === "string" && isKnownAdapterId(rawUserFallback)
      ? rawUserFallback
      : undefined;
  const fallbackAdapterId = aggregate
    ? (userFallback ??
      providerDefault.modelRoutes?.[model.id] ??
      providerDefault.operationAdapters?.[operation] ??
      providerDefault.defaultAdapterId)
    : (providerDefault.operationAdapters?.[operation] ??
      providerDefault.defaultAdapterId);

  if (!fallbackAdapterId) {
    throw new UnresolvedModelRouteError({
      channelType: profile.type,
      modelId: model.id,
      operation,
    });
  }

  if (aggregate) {
    return {
      adapterId: fallbackAdapterId,
      operation,
      routeSource: "profile-default",
      effectiveProfile: {
        ...profile,
        channelType: profile.channelType ?? profile.type,
        type: ADAPTER_PROFILE_TYPES[fallbackAdapterId],
      } as TProfile,
    };
  }

  return {
    adapterId: fallbackAdapterId,
    operation,
    routeSource: "profile-default",
    effectiveProfile: profile,
  };
}

function isKnownAdapterId(adapterId: unknown): adapterId is LlmAdapterId {
  return (
    typeof adapterId === "string" &&
    Object.prototype.hasOwnProperty.call(ADAPTER_PROFILE_TYPES, adapterId)
  );
}

function resolveBoundExecution<TProfile extends LlmExecutionProfile>(
  profile: TProfile,
  operation: LlmOperation,
  binding: ModelRouteBinding
): ResolvedModelExecution<TProfile> {
  const endpointKey = ADAPTER_ENDPOINT_KEYS[binding.adapterId];
  const customEndpoints =
    endpointKey && binding.endpoint
      ? {
          ...((profile.customEndpoints as
            Record<string, string | undefined> | undefined) ?? {}),
          [endpointKey]: binding.endpoint,
        }
      : profile.customEndpoints;
  const effectiveProfile = {
    ...profile,
    channelType: profile.channelType ?? profile.type,
    type: ADAPTER_PROFILE_TYPES[binding.adapterId],
    ...(customEndpoints ? { customEndpoints } : {}),
  } as TProfile;

  return {
    adapterId: binding.adapterId,
    operation,
    endpoint: binding.endpoint,
    routeSource: binding.source ?? "manual",
    effectiveProfile,
  };
}

function resolveUniqueDiscoveredAdapter(
  endpointTypes: readonly string[] | undefined,
  operation: LlmOperation
): LlmAdapterId | undefined {
  if (!endpointTypes?.length) return undefined;

  const candidates = new Set<LlmAdapterId>();
  for (const endpointType of endpointTypes) {
    const adapterId = ENDPOINT_TYPE_ADAPTERS[endpointType.toLowerCase()];
    if (adapterId && ADAPTER_OPERATIONS[adapterId].includes(operation)) {
      candidates.add(adapterId);
    }
  }

  return candidates.size === 1 ? [...candidates][0] : undefined;
}
