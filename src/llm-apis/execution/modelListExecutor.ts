// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeModelListRequest, modelListAdapter } from "@aiohub/llm-core";
import { getProviderTypeInfo } from "../../config/llm-providers";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "../types";
import type { TransportObserver } from "@aiohub/llm-core";
import { combineTransportObservers } from "./callObservation";
import type { ChatAdapterPorts } from "./chatAdapterPorts";

export type ModelListExecutionOptions = Pick<
  LlmRequestOptions,
  "requestId" | "timeout" | "signal" | "requestCapture"
>;

/** Discovery uses the physical channel draft, including its first/explicit key, without advancing model key health. */
export async function executeModelList(
  profile: LlmProfile,
  options: ModelListExecutionOptions,
  ports: ChatAdapterPorts,
  observer?: TransportObserver
): Promise<LlmResponse> {
  const info = getProviderTypeInfo(profile.type);
  if (!info?.supportsModelList || !info.modelListEndpoint)
    throw Error("当前渠道不支持自动获取模型列表");
  let capture:
    ReturnType<NonNullable<LlmRequestOptions["requestCapture"]>> | undefined;
  try {
    capture = options.requestCapture?.({
      actualProfileId: profile.id,
      actualModelId: "",
      providerType: profile.type,
    });
  } catch {
    /* Optional diagnostics stay independent. */
  }
  try {
    const modelList = await executeModelListRequest({
      adapter: modelListAdapter,
      profile: {
        provider: profile.type,
        baseUrl: profile.baseUrl,
        apiKey: profile.apiKeys[0],
        headers: ports.resolveCustomHeaders(profile.customHeaders),
        endpoints: profile.customEndpoints?.models
          ? { models: profile.customEndpoints.models }
          : undefined,
      },
      request: {
        provider: profile.type,
        endpoint: info.modelListEndpoint,
        includeAllOutputModalities:
          profile.type === "openrouter" ||
          profile.baseUrl.includes("openrouter.ai"),
      },
      transport: ports.transport,
      transportOptions: {
        requestId: options.requestId ?? crypto.randomUUID(),
        timeoutMs: options.timeout ?? 60_000,
        signal: options.signal,
        observer: observer
          ? combineTransportObservers(observer, capture?.observer)
          : capture?.observer,
        network: {
          strategy: "proxy",
          relaxInvalidCerts: profile.relaxIdCerts,
          http1Only: profile.http1Only,
        },
      },
    });
    const response = {
      content: `返回 ${modelList.models.length} 个模型`,
      modelList,
    };
    try {
      capture?.complete(response);
    } catch {
      /* Optional diagnostics stay independent. */
    }
    return response;
  } catch (error) {
    try {
      capture?.error(error);
    } catch {
      /* Optional diagnostics stay independent. */
    }
    throw error;
  }
}
