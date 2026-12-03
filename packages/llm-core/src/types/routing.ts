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

/**
 * Stable wire-protocol identifiers used by model execution routing.
 *
 * These values intentionally describe the protocol adapter, not the profile
 * identity or model owner. A profile may retain its own provider type while
 * using one of these adapters through a model-level routing binding.
 */
export type LlmAdapterId =
  | "openai-chat-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "gemini-generate-content"
  | "cohere-chat"
  | "vertex-google"
  | "vertex-anthropic"
  | "openai-audio-transcriptions"
  | "openai-embeddings"
  | "jina-rerank"
  | "typesafe-system-one"
  | "openrouter-decisions"
  | "openai-image-generation"
  | "suno-newapi"
  | "minimax-music";

/** Operations for which a model can have an independent execution route. */
export type LlmOperation =
  | "chat"
  | "embedding"
  | "rerank"
  | "transcription"
  | "decision"
  | "image"
  | "audio"
  | "video"
  | "music";

export type ModelRouteSource =
  "manual" | "discovered" | "probe" | "model-preference" | "profile-default";

/** Ordered protocol preferences, restricted at execution to channel-declared support. */
export type ModelProtocolPreferences = Partial<
  Record<LlmOperation, LlmAdapterId[]>
>;

/** A user-selected or system-confirmed route for one model operation. */
export interface ModelRouteBinding {
  adapterId: LlmAdapterId;
  /** Service-specific endpoint type retained for round-tripping and UI. */
  endpointType?: string;
  /** Explicit endpoint path or URL for this route. */
  endpoint?: string;
  source?: Exclude<ModelRouteSource, "profile-default" | "model-preference">;
}

/** Persistable model routing information. */
export interface LlmModelRouting {
  bindings?: Partial<Record<LlmOperation, ModelRouteBinding>>;
  /** Model-owned preferences materialized from metadata or edited locally. */
  preferences?: ModelProtocolPreferences;
  /** Endpoint types reported by the remote model-list API. */
  supportedEndpointTypes?: string[];
  discoveredAt?: string;
}

/**
 * Replaces only the remote declaration portion of a model route. Manual and
 * probe bindings are local execution choices, so a model-list refresh must
 * never overwrite them. Unknown endpoint strings are intentionally retained
 * for forward-compatible import/export and later resolver support.
 */
export function mergeDiscoveredModelRouting(
  existing: LlmModelRouting | undefined,
  discovered: LlmModelRouting | undefined
): LlmModelRouting | undefined {
  if (discovered?.supportedEndpointTypes === undefined) return existing;

  return {
    ...existing,
    supportedEndpointTypes: [...discovered.supportedEndpointTypes],
    ...(discovered.discoveredAt
      ? { discoveredAt: discovered.discoveredAt }
      : {}),
  };
}

/** The minimum profile shape required by the shared execution resolver. */
export interface LlmExecutionProfile {
  type: string;
  /** Original channel identity retained by the runtime compatibility view. */
  channelType?: string;
  customEndpoints?: object;
  /**
   * Aggregate channels: user-configured channel-level fallback routes used
   * when a model has no binding and no discoverable endpoint. Only honored
   * for provider defaults flagged as `aggregate`; legacy channels ignore it.
   */
  options?: {
    routingDefaults?: Partial<Record<LlmOperation, LlmAdapterId>>;
  };
}

/** The minimum model shape required by the shared execution resolver. */
export interface LlmExecutionModel {
  id: string;
  routing?: LlmModelRouting;
}

/**
 * Legacy provider defaults. `adapterId` is observable protocol identity;
 * callers preserve the original profile type for this fallback so all legacy
 * provider-specific headers, URLs and parameter handling remain unchanged.
 *
 * Aggregate channel entries (`aggregate: true`) are channel identities
 * without their own wire adapter. Their fallback resolves through
 * `options.routingDefaults`, the built-in `modelRoutes` table, or the static
 * `defaultAdapterId`, and the compatibility profile is remapped to the
 * resolved protocol adapter's legacy type.
 */
export interface ProviderExecutionDefault {
  defaultAdapterId?: LlmAdapterId;
  defaultOperation: LlmOperation;
  operationAdapters?: Partial<Record<LlmOperation, LlmAdapterId>>;
  /**
   * Built-in model-level routes for aggregate presets (e.g. OpenCode Go).
   * Consulted only when the profile carries no user routing defaults for the
   * operation and the model has no binding or unique discovery.
   */
  modelRoutes?: Readonly<Record<string, LlmAdapterId>>;
  /**
   * Marks channel identities that delegate to wire-protocol adapters.
   * Aggregate channels never keep their own provider type on the fallback
   * execution path; the resolved protocol adapter's legacy type is used
   * instead so request builders and parameter filters see the real protocol.
   */
  aggregate?: boolean;
  /** False for gateways whose compatibility endpoints all convert through Chat. */
  preferModelProtocols?: boolean;
}

/**
 * A model execution route resolved for a concrete operation.
 *
 * `effectiveProfile` is a shallow compatibility view. It only changes its
 * provider type or endpoint when a model-level route overrides a legacy
 * profile default.
 */
export interface ResolvedModelExecution<TProfile extends LlmExecutionProfile> {
  adapterId: LlmAdapterId;
  operation: LlmOperation;
  endpoint?: string;
  routeSource: ModelRouteSource;
  effectiveProfile: TProfile;
}
