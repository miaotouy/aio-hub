// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolAgentReference } from "./tools";
import type { LlmParameters } from "../../tools/llm-chat/types/llm";
import type {
  PendingInputData,
  ContextPreviewData,
} from "../../tools/llm-chat/types/context";
export interface ChatContextPreviewCommand {
  requestId: string;
  sessionId: string;
  expectedSessionRevision?: number;
  targetNodeId: string;
  agent?: ToolAgentReference;
  parameterOverrides?: LlmParameters;
  pendingInput?: PendingInputData;
  purpose?: "statistics";
}
export interface ChatContextRpc {
  "chat.previewContext": {
    params: ChatContextPreviewCommand;
    result: ContextPreviewData | null;
  };
  "chat.cancelContextPreview": {
    params: { requestId: string };
    result: boolean;
  };
}
export const CHAT_CONTEXT_METHODS = [
  "chat.previewContext",
  "chat.cancelContextPreview",
] as const satisfies readonly (keyof ChatContextRpc)[];
export function createChatContextClient(transport: {
  call<M extends keyof ChatContextRpc>(
    method: M,
    payload: ChatContextRpc[M]["params"]
  ): Promise<ChatContextRpc[M]["result"]>;
}) {
  return {
    preview: (command: ChatContextPreviewCommand) =>
      transport.call("chat.previewContext", command),
    cancel: (requestId: string) =>
      transport.call("chat.cancelContextPreview", { requestId }),
  };
}
