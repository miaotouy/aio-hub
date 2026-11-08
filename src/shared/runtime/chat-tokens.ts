// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolAgentReference } from "./tools";
import type { VirtualTextAttachment } from "../../tools/llm-chat/types/virtual-attachment";
export interface ChatInputTokensCommand {
  requestId: string;
  sessionId?: string;
  agent?: ToolAgentReference;
  modelId?: string;
  profileId?: string;
  text: string;
  assetIds?: string[];
  virtualAttachments?: VirtualTextAttachment[];
  enableMacroParsing?: boolean;
}
export interface ChatTokenEstimate {
  count: number;
  isEstimated: boolean;
}
export interface ChatTokenRpc {
  "chat.measureInputTokens": {
    params: ChatInputTokensCommand;
    result: ChatTokenEstimate;
  };
  "chat.cancelTokenMeasurement": {
    params: { requestId: string };
    result: boolean;
  };
}
export const CHAT_TOKEN_METHODS = [
  "chat.measureInputTokens",
  "chat.cancelTokenMeasurement",
] as const satisfies readonly (keyof ChatTokenRpc)[];
export function createChatTokenClient(transport: {
  call<M extends keyof ChatTokenRpc>(
    method: M,
    payload: ChatTokenRpc[M]["params"]
  ): Promise<ChatTokenRpc[M]["result"]>;
}) {
  return {
    measureInput: (command: ChatInputTokensCommand) =>
      transport.call("chat.measureInputTokens", command),
    cancel: (requestId: string) =>
      transport.call("chat.cancelTokenMeasurement", { requestId }),
  };
}
