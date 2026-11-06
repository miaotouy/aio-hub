// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  executeSystemOneRequest,
  typeSafeSystemOneAdapter,
  openRouterDecisionsAdapter,
} from "@aiohub/llm-core";
import { getDecisionInput } from "../decision-input";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "../types";
import type { ChatAdapterPorts } from "../execution/chatAdapterPorts";
/** Physical decision execution over the same provider core and task-owned transport as chat. */
export async function executeDecision(
  profile: LlmProfile,
  options: LlmRequestOptions,
  ports: ChatAdapterPorts
): Promise<LlmResponse> {
  const input = getDecisionInput(options);
  const adapter =
    profile.type === "typesafe"
      ? typeSafeSystemOneAdapter
      : profile.type === "openrouter"
        ? openRouterDecisionsAdapter
        : undefined;
  if (!adapter) throw new Error("当前模型路由未配置结构化决策协议");
  const requestId = options.requestId ?? crypto.randomUUID();
  const decision = await executeSystemOneRequest({
    adapter,
    profile: {
      provider: profile.type,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKeys[0],
      headers: ports.resolveCustomHeaders(profile.customHeaders),
      endpoints: profile.customEndpoints,
    },
    request: { ...input, model: options.modelId, requestId },
    transport: ports.transport,
    transportOptions: {
      requestId,
      timeoutMs: options.timeout,
      signal: options.signal,
      observer: options.transportObserver,
      network: {
        strategy: options.networkStrategy ?? profile.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts ?? profile.relaxIdCerts,
        http1Only: options.http1Only ?? profile.http1Only,
      },
    },
  });
  return {
    content: `返回 ${Object.keys(decision.answers).length} 项结构化决策`,
    decision,
    usage: {
      promptTokens: decision.usage.inputTokens,
      completionTokens: decision.usage.outputTokens,
      totalTokens: decision.usage.inputTokens + decision.usage.outputTokens,
    },
  };
}
