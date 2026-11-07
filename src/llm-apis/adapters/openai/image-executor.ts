// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.

import {
  executeSyncMediaRequest,
  openAiImageAdapter,
  openRouterImageAdapter,
  isOpenRouterProfile,
  type ProviderProfile,
} from "@aiohub/llm-core";
import type { MediaGenerationOptions, LlmResponse } from "../../types";
import type { ChatAdapterPorts } from "../../execution/chatAdapterPorts";
import type { LlmProfile } from "../../../types/llm-profiles";
import { createOpenAiHeaders } from "./headers";
import { executeSiliconFlowImage } from "../siliconflow/image-executor";
import { toCoreImageRequest, toDesktopImageResponse } from "../media-input";

export async function executeOpenAiImage(
  profile: LlmProfile,
  options: MediaGenerationOptions,
  ports: ChatAdapterPorts
): Promise<LlmResponse> {
  if (profile.channelType === "siliconflow") {
    return executeSiliconFlowImage(profile, options, ports);
  }
  const request = await toCoreImageRequest(options);
  const response = await executeSyncMediaRequest({
    adapter: isOpenRouterProfile(profile)
      ? openRouterImageAdapter
      : openAiImageAdapter,
    profile: toProviderProfile(profile, options.requestId, ports),
    request,
    transport: ports.transport,
    transportOptions: {
      requestId: options.requestId ?? crypto.randomUUID(),
      signal: options.signal,
      timeoutMs: options.timeout,
      observer: options.transportObserver,
      network: {
        strategy: options.forceProxy ? "proxy" : options.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts,
        http1Only: options.http1Only,
      },
    },
  });
  return toDesktopImageResponse(response);
}

function toProviderProfile(
  profile: LlmProfile,
  requestId: string | undefined,
  ports: ChatAdapterPorts
): ProviderProfile {
  return {
    provider: profile.type,
    baseUrl:
      profile.baseUrl ||
      (isOpenRouterProfile(profile)
        ? "https://openrouter.ai/api/v1"
        : "https://api.openai.com/v1"),
    apiKey: profile.apiKeys?.[0],
    headers: createOpenAiHeaders(
      profile,
      requestId,
      ports.resolveCustomHeaders
    ),
    endpoints: profile.customEndpoints as Record<string, string> | undefined,
  };
}
