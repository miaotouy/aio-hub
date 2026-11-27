import { browserModelClients } from "../services/browser-model-clients";
import { getHostCapability } from "../platform/core/capabilities";
import { createDesktopChannelClient } from "../services/desktop-channel-client";
import { getDecisionInput } from "./decision-input";
import type { LlmRequestOptions } from "./types";
import type {
  SystemOneRequest,
  SystemOneResponse,
  TransportObserver,
  LlmAdapterId,
} from "@aiohub/llm-core";
import type { LlmProfile, NetworkStrategy } from "@/types/llm-profiles";

export interface DecisionCallOptions extends SystemOneRequest {
  /** Explicit probe override; ordinary callers use persisted model routing. */
  adapterId?: LlmAdapterId;
  apiKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  transportObserver?: TransportObserver;
  networkStrategy?: NetworkStrategy;
  relaxInvalidCerts?: boolean;
  http1Only?: boolean;
}

/**
 * Desktop decisions use the application task owner; explicit probes prepare an isolated draft.
 * Browser callers retain the shared wire transport.
 */
export async function callDecisionApi(
  profile: LlmProfile,
  options: DecisionCallOptions
): Promise<SystemOneResponse> {
  if (
    !browserModelClients ||
    getHostCapability("backgroundJsRuntime").available
  ) {
    if (profile.type === "virtual" && (options.adapterId || options.apiKey))
      throw new Error("请在成员渠道中进行指定协议或密钥的决策探测");
    if (
      options.adapterId &&
      !["openrouter-decisions", "typesafe-system-one"].includes(
        options.adapterId
      )
    )
      throw new Error("当前模型路由未配置结构化决策协议");
    const request: LlmRequestOptions = {
      profileId: profile.id,
      modelId: options.model,
      requestId: options.requestId,
      decisionInput: getDecisionInput({
        decisionInput: {
          state: options.state,
          questions: options.questions,
          assets: options.assets,
          longContext: options.longContext,
          extensions: options.extensions,
        },
      }),
      timeout: options.timeoutMs,
      signal: options.signal,
      transportObserver: options.transportObserver,
      networkStrategy: options.networkStrategy,
      relaxIdCerts: options.relaxInvalidCerts,
      http1Only: options.http1Only,
    };
    const client = createDesktopChannelClient();
    let result;
    if (options.adapterId || options.apiKey) {
      const model = profile.models.find(
        (model) => model.id === options.model
      ) ?? { id: options.model, name: options.model };
      const draft: LlmProfile = {
        ...profile,
        apiKeys: options.apiKey ? [options.apiKey] : [...profile.apiKeys],
        models: [
          {
            ...model,
            ...(options.adapterId
              ? {
                  routing: {
                    ...model.routing,
                    bindings: {
                      ...model.routing?.bindings,
                      decision: { adapterId: options.adapterId },
                    },
                  },
                }
              : {}),
          },
        ],
      };
      result = await client.sendProbeRequest(draft, request);
    } else result = await client.sendRequest(request);
    if (!result.decision) throw new Error("决策服务未返回结构化结果");
    return { ...result.decision, channelExecution: result.channelExecution };
  }
  return (await browserModelClients.decision()).callBrowserDecisionApi(
    profile,
    options
  );
}

/** Compatibility facade for callers explicitly using TypeSafe's protocol. */
export type TypeSafeSystemOneCallOptions = DecisionCallOptions;
export function callTypeSafeSystemOneApi(
  profile: LlmProfile,
  options: TypeSafeSystemOneCallOptions
): Promise<SystemOneResponse> {
  return callDecisionApi(profile, {
    ...options,
    adapterId: "typesafe-system-one",
  });
}
