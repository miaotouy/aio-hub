// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  executeRerankRequest,
  rerankAdapter,
  resolveModelExecution,
  type ProbePlan,
} from "@aiohub/llm-core";
import { adapters, type LlmAdapter } from "@/llm-apis/adapters";
import { callDecisionApi } from "@/llm-apis/system-one-core";
import { desktopLlmTransport } from "@/llm-apis/transports/desktop";
import type {
  LlmRequestOptions,
  MediaGenerationOptions,
} from "@/llm-apis/common";
import type { LlmModelInfo, LlmProfile } from "@/types/llm-profiles";
import { resolveCustomHeaders } from "../config/customHeadersPresets";
import type { ProbeBackgroundClient } from "./channel-probe-service";
import type { ChannelProbeRequest } from "./types";

/** Browser/test execution is loaded only when the desktop owner is unavailable. */
export async function prepareBrowserProbe(input: {
  profile: LlmProfile;
  model: LlmModelInfo;
  plan: ProbePlan;
  request: ChannelProbeRequest;
  adapters?: Record<string, LlmAdapter>;
  callSystemOne?: typeof callDecisionApi;
}) {
  const { model, plan, request } = input;
  const route = resolveModelExecution({
    profile: input.profile,
    model:
      request.endpointType && request.endpointType !== "auto"
        ? { ...model, routing: undefined }
        : model,
    operation: plan.capability,
  });
  const profile = route.effectiveProfile;
  const adapter = (input.adapters ?? adapters)[profile.type];
  if (!adapter && plan.capability !== "decision")
    throw new Error(`不支持的提供商类型: ${profile.type}`);
  const executor: ProbeBackgroundClient = {
    async sendProbeRequest(_draft, options) {
      switch (plan.capability) {
        case "decision": {
          const decision = await (input.callSystemOne ?? callDecisionApi)(
            profile,
            {
              adapterId: route.adapterId,
              model: model.id,
              state: plan.decision!.state,
              questions: plan.decision!.questions,
              apiKey: request.apiKey,
              timeoutMs: options.timeout,
              signal: options.signal,
              requestId: options.requestId,
              transportObserver: options.transportObserver,
              networkStrategy: profile.networkStrategy,
              relaxInvalidCerts: profile.relaxIdCerts,
              http1Only: profile.http1Only,
            }
          );
          return {
            content: "",
            decision,
            channelExecution: decision.channelExecution,
          };
        }
        case "chat":
          if (!adapter) throw new Error(`不支持的提供商类型: ${profile.type}`);
          return adapter.chat(profile, options as LlmRequestOptions);
        case "image":
          if (!adapter?.image)
            throw new Error("当前 Provider Adapter 不支持图片生成能力");
          return adapter.image(profile, options as MediaGenerationOptions);
        case "audio":
          if (!adapter?.audio)
            throw new Error("当前 Provider Adapter 不支持音频生成能力");
          return adapter.audio(profile, options as MediaGenerationOptions);
        case "rerank": {
          const requestId =
            options.requestId ?? `probe-${profile.id}-${Date.now()}`;
          const rerank = await executeRerankRequest({
            adapter: rerankAdapter,
            profile: {
              provider: profile.type,
              baseUrl: profile.baseUrl,
              apiKey: profile.apiKeys[0],
              headers: resolveCustomHeaders(profile.customHeaders),
              endpoints: profile.customEndpoints,
              options:
                profile.options as import("@aiohub/llm-core").ProviderProfile["options"],
            },
            request: {
              model: model.id,
              query: plan.rerank!.query,
              documents: plan.rerank!.documents,
              requestId,
            },
            transport: desktopLlmTransport,
            transportOptions: {
              requestId,
              signal: options.signal,
              timeoutMs: options.timeout,
              observer: options.transportObserver,
              network: {
                strategy: profile.networkStrategy,
                relaxInvalidCerts: profile.relaxIdCerts,
                http1Only: profile.http1Only,
              },
            },
          });
          return {
            content: `返回 ${rerank.results.length} 条排序结果`,
            rerank,
            usage: rerank.usage?.totalTokens
              ? {
                  promptTokens: rerank.usage.totalTokens,
                  completionTokens: 0,
                  totalTokens: rerank.usage.totalTokens,
                }
              : undefined,
          };
        }
        default:
          throw new Error("该能力不支持自动检查");
      }
    },
    async sendProbeEmbedding(_draft, options) {
      if (!adapter?.embedding)
        throw new Error("当前 Provider Adapter 不支持嵌入能力");
      return adapter.embedding(profile, options);
    },
  };
  return { route, executor };
}
