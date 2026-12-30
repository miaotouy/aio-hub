// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { LlmRequestOptions } from "../../llm-apis/types";

export type ChatToolFormatMode = "auto" | "text" | "native";
export type ChatToolTransport =
  | "disabled"
  | "local_text"
  | "vcp_mixed"
  | "local_native"
  | "vcp_distributed_text"
  | "upstream_managed";

export interface ChatToolDelivery {
  transport: ChatToolTransport;
  reason: string;
  warning?: string;
  conflict?: string;
  adapterId?: NonNullable<LlmRequestOptions["managedNativeTools"]>;
  declarationCount?: number;
  textToolCount?: number;
  hostedVcpCalls?: true;
  /** Include runtime history methods even with current-session reading switched off. */
  hasSessionMentions?: true;
}

export const chatToolDeliveryLabels: Record<ChatToolTransport, string> = {
  disabled: "当前轮未启用工具",
  local_text: "VCP 文本 · AIO 执行",
  vcp_mixed: "混合 · AIO 原生函数与 VCP 文本工具",
  local_native: "模型原生 · AIO 执行",
  vcp_distributed_text: "VCP 文本 · 上游解析与分派",
  upstream_managed: "上游自管",
};

export const nativeToolProtocolLabels = {
  "openai-chat-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  "gemini-generate-content": "Gemini generateContent",
} satisfies Record<
  NonNullable<LlmRequestOptions["managedNativeTools"]>,
  string
>;

export function suppressedToolMacros(plan?: ChatToolDelivery) {
  if (!plan) return undefined;
  switch (plan.transport) {
    case "vcp_mixed":
    case "local_native":
      return "definitions" as const;
    case "upstream_managed":
    case "disabled":
      return "all" as const;
    default:
      return undefined;
  }
}

export const presetToolConditions = {
  available: "有可用的 AIO 工具",
  text: "含文本工具（含混合模式）",
  text_only: "仅文本工具",
  native_only: "仅原生工具",
} as const;

export type PresetToolCondition = keyof typeof presetToolConditions;

export interface PresetConditionSkip {
  id: string;
  name?: string;
  index: number;
  condition: PresetToolCondition;
}

export interface PresetToolWarning {
  id: string;
  name?: string;
  index: number;
  reference: string;
  reason: "access" | "schema" | "prompt" | "channel" | "renamed";
}

export const presetToolWarningHelp: Record<
  PresetToolWarning["reason"],
  string
> = {
  access: "检查角色的工具和方法开关，或修改预设引用。",
  schema: "更新 VCP 插件的参数声明，或切换到本地文本调用。",
  prompt: "检查预设中的工具说明锚点和工具宏，确认已包含这个方法。",
  channel: "检查当前模型渠道的工具投递方式，或修改预设引用。",
  renamed:
    "请使用 media-generator:agent 下的当前方法。分类生成方法已合并为 generate。",
};

export function matchesPresetToolCondition(
  condition: PresetToolCondition,
  delivery?: ChatToolDelivery
): boolean {
  const transport = delivery?.transport;
  const textOnly =
    transport === "local_text" || transport === "vcp_distributed_text";
  switch (condition) {
    case "available":
      return textOnly
        ? (delivery?.textToolCount ?? 0) > 0
        : (transport === "local_native" || transport === "vcp_mixed") &&
            (delivery?.declarationCount ?? 0) > 0;
    case "text":
      return textOnly || transport === "vcp_mixed";
    case "text_only":
      return textOnly;
    case "native_only":
      return transport === "local_native";
    default:
      return false;
  }
}
