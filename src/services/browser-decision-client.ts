// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeConfiguredChannel } from "../llm-apis/channel-execution";
import {
  executeSystemOneRequest,
  type SystemOneResponse,
  typeSafeSystemOneAdapter,
  openRouterDecisionsAdapter,
  resolveModelExecution,
  resolveOpenRouterDecisionsEndpoint,
  resolveTypeSafeSystemOneEndpoint,
} from "@aiohub/llm-core";
import type { LlmProfile, NetworkStrategy } from "../types/llm-profiles";
import type { DecisionCallOptions } from "../llm-apis/system-one-core";
import { resolveCustomHeaders } from "../views/Settings/llm-service/config/customHeadersPresets";
import { desktopLlmTransport } from "../llm-apis/transports/desktop";

export async function callBrowserDecisionApi(
  profile: LlmProfile,
  options: DecisionCallOptions
): Promise<SystemOneResponse> {
  if (profile.type === "virtual") {
    if (options.adapterId || options.apiKey)
      throw new Error("请在成员渠道中进行指定协议或密钥的决策探测");
    return executeConfiguredChannel({
      profile,
      modelId: options.model,
      operation: "decision",
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      execute: (member, model, signal, timeoutMs) =>
        callBrowserDecisionApi(member, {
          ...options,
          model,
          signal,
          timeoutMs,
          networkStrategy: member.networkStrategy,
          relaxInvalidCerts: member.relaxIdCerts,
          http1Only: member.http1Only,
        }),
    });
  }
  const route = options.adapterId
    ? { adapterId: options.adapterId, effectiveProfile: profile }
    : resolveModelExecution({
        profile,
        model: profile.models.find((model) => model.id === options.model) ?? {
          id: options.model,
        },
        operation: "decision",
      });
  const adapter =
    route.adapterId === "openrouter-decisions"
      ? openRouterDecisionsAdapter
      : route.adapterId === "typesafe-system-one"
        ? typeSafeSystemOneAdapter
        : undefined;
  if (!adapter) throw new Error("当前模型路由未配置结构化决策协议");
  profile = route.effectiveProfile;
  const endpoint =
    route.adapterId === "openrouter-decisions"
      ? resolveOpenRouterDecisionsEndpoint({
          provider: profile.type,
          baseUrl: profile.baseUrl,
          endpoints: profile.customEndpoints,
        })
      : resolveTypeSafeSystemOneEndpoint({
          provider: profile.type,
          baseUrl: profile.baseUrl,
          endpoints: profile.customEndpoints,
        });
  const requestId = options.requestId ?? createRequestId();
  // Preserve the browser transport policy for local and IP-address endpoints.
  const strategy: NetworkStrategy | undefined = isLocalOrIpUrl(endpoint)
    ? "proxy"
    : (options.networkStrategy ?? profile.networkStrategy);
  return executeSystemOneRequest({
    adapter,
    profile: {
      provider: profile.type,
      baseUrl: profile.baseUrl,
      apiKey: options.apiKey ?? profile.apiKeys?.[0],
      headers: resolveCustomHeaders(profile.customHeaders),
      endpoints: profile.customEndpoints,
    },
    request: {
      model: options.model,
      state: options.state,
      questions: options.questions,
      assets: options.assets,
      longContext: options.longContext,
      requestId,
      extensions: options.extensions,
    },
    transport: desktopLlmTransport,
    transportOptions: {
      requestId,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      observer: options.transportObserver,
      network: {
        strategy,
        relaxInvalidCerts: options.relaxInvalidCerts ?? profile.relaxIdCerts,
        http1Only: options.http1Only ?? profile.http1Only,
      },
    },
  });
}

function createRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `decision-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** 判定 baseUrl 是否指向本地地址或 IP（这类请求在前端直连会被 capability 限制拦截）。 */
function isLocalOrIpUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes("localhost") ||
    lower.includes("127.0.0.1") ||
    /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(url)
  );
}
