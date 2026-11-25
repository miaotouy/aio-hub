// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolAgentReference } from "./tools";
/** Transient draft completion; no conversation node is created. */
export interface ChatInputCompletionCommand {
  requestId: string;
  text: string;
  sessionId?: string;
  agent?: ToolAgentReference;
  modelOverride?: { profileId?: string; modelId?: string };
}
export interface ChatInputRpc {
  "chat.completeInput": { params: ChatInputCompletionCommand; result: string };
  "chat.cancelInputCompletion": {
    params: { requestId: string };
    result: boolean;
  };
}
export const CHAT_INPUT_METHODS = [
  "chat.completeInput",
  "chat.cancelInputCompletion",
] as const satisfies readonly (keyof ChatInputRpc)[];
export function createChatInputClient(transport: {
  call<M extends keyof ChatInputRpc>(
    method: M,
    payload: ChatInputRpc[M]["params"]
  ): Promise<ChatInputRpc[M]["result"]>;
}) {
  return {
    complete: (command: ChatInputCompletionCommand) =>
      transport.call("chat.completeInput", command),
    cancel: (requestId: string) =>
      transport.call("chat.cancelInputCompletion", { requestId }),
  };
}
