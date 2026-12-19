// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolAgentReference } from "./tools";
import type { LlmParameters } from "../chat/llm";
import type { PendingInputData, ContextPreviewData } from "../chat/context";
import type { SessionDocument } from "./sessions";
export const CHAT_CONTEXT_PROGRESS = "chat-context://progress";
export interface ChatContextProgress {
  requestId: string;
  message: string;
}
export interface ChatContextPreviewCommand {
  requestId: string;
  sessionId: string;
  expectedSessionRevision?: number;
  /** Explicit unsaved new conversation; preview never publishes it. */
  draft?: SessionDocument;
  targetNodeId: string;
  /** Selected assistant supplies the model binding; history still ends at the user. */
  replyNodeId?: string;
  agent?: ToolAgentReference;
  parameterOverrides?: LlmParameters;
  pendingInput?: PendingInputData;
  purpose?: "statistics";
}
export interface ChatContextRpc {
  "chat.previewContext": {
    params: ChatContextPreviewCommand & {
      themeVariables?: Record<string, string>;
    };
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
