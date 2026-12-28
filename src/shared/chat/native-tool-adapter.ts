// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveModelExecution } from "@aiohub/llm-core";
import { getRequestOperation } from "../../llm-apis/execution/channelRequestExecutor";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmRequestOptions } from "../../llm-apis/types";

/** 调用循环与配置界面共用实际协议的原生工具支持判断。 */
export function resolveNativeToolAdapter(
  profile: LlmProfile,
  modelId: string,
  operation = getRequestOperation({ profileId: profile.id, modelId }, profile)
): NonNullable<LlmRequestOptions["managedNativeTools"]> | undefined {
  const model = profile.models.find((entry) => entry.id === modelId);
  if (!model || profile.type === "virtual" || operation !== "chat")
    return undefined;
  const { adapterId } = resolveModelExecution({ profile, model, operation });
  switch (adapterId) {
    case "openai-chat-completions":
    case "openai-responses":
    case "anthropic-messages":
    case "gemini-generate-content":
      return adapterId;
  }
}

/** 角色草稿预览和请求组装共用协议与模型能力判定。 */
export function nativeToolSupport(
  profile: LlmProfile,
  modelId: string,
  isVcpTextChannel: boolean
) {
  const adapterId = resolveNativeToolAdapter(profile, modelId);
  const model = profile.models.find((entry) => entry.id === modelId);
  const unavailable = (warning: string) => ({ warning }) as const;
  if (
    isVcpTextChannel &&
    adapterId !== "openai-chat-completions" &&
    adapterId !== "openai-responses"
  )
    return unavailable(
      "经 VCP 使用 AIO 原生工具需要物理渠道，并为模型选择 Chat Completions 或 Responses 协议。"
    );
  if (!adapterId)
    return unavailable(
      "当前渠道缺少原生工具续轮支持。请使用支持的物理渠道，或改用 VCP 文本。"
    );
  if (model?.capabilities?.toolUse !== true)
    return unavailable(
      "当前模型未启用工具调用能力。请检查模型能力设置，或改用 VCP 文本。"
    );

  return { adapterId } as const;
}
