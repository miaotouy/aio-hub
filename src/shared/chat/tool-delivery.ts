// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { LlmRequestOptions } from "../../llm-apis/types";

export type ChatToolFormatMode =
  "auto" | "text" | "native" | "upstream" | "vcp_mixed";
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
  hostedVcpCalls?: true;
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
