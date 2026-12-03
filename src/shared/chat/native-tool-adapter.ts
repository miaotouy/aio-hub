// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveModelExecution } from "@aiohub/llm-core";
import { getRequestOperation } from "../../llm-apis/execution/channelRequestExecutor";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmRequestOptions } from "../../llm-apis/types";

/** 调用循环与配置界面共用实际协议的原生工具支持判断。 */
export function resolveNativeToolAdapter(
  profile: LlmProfile,
  modelId: string
): NonNullable<LlmRequestOptions["managedNativeTools"]> | undefined {
  const model = profile.models.find((entry) => entry.id === modelId);
  const operation = getRequestOperation(
    { profileId: profile.id, modelId },
    profile
  );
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
