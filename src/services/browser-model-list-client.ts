// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeModelListRequest, modelListAdapter } from "@aiohub/llm-core";
import { getProviderTypeInfo } from "../config/llm-providers";
import type { LlmProfile } from "../types/llm-profiles";
import type { ModelFetchOptions } from "../llm-apis/model-fetcher";
import { desktopLlmTransport } from "../llm-apis/transports/desktop";
import { resolveCustomHeaders } from "../views/Settings/llm-service/config/customHeadersPresets";

/** Browser-only model discovery. Desktop discovery stays with the task owner. */
export function fetchBrowserModels(
  profile: LlmProfile,
  options: ModelFetchOptions & { requestId: string }
) {
  const providerInfo = getProviderTypeInfo(profile.type);
  if (!providerInfo?.modelListEndpoint)
    throw new Error("当前提供商未配置模型列表端点");
  const requestId = options.requestId;
  return executeModelListRequest({
    adapter: modelListAdapter,
    profile: {
      provider: profile.type,
      baseUrl: profile.baseUrl,
      apiKey: options.apiKey ?? profile.apiKeys?.[0],
      headers: resolveCustomHeaders(profile.customHeaders),
      endpoints: profile.customEndpoints?.models
        ? { models: profile.customEndpoints.models }
        : undefined,
    },
    request: {
      provider: profile.type,
      endpoint: providerInfo.modelListEndpoint,
      includeAllOutputModalities:
        profile.type === "openrouter" ||
        profile.baseUrl.includes("openrouter.ai"),
    },
    transport: desktopLlmTransport,
    transportOptions: {
      requestId,
      timeoutMs: options.timeoutMs ?? 60_000,
      signal: options.signal,
      observer: options.observer,
      network: {
        strategy: "proxy",
        relaxInvalidCerts: profile.relaxIdCerts,
        http1Only: profile.http1Only,
      },
    },
  });
}
