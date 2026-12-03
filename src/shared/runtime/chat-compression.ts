// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolAgentReference } from "./tools";
import type { CompressionResult } from "../chat/types/contextCompression";
export interface ChatCompressionCommand {
  operationId: string;
  sessionId: string;
  expectedSessionRevision: number;
  agent: ToolAgentReference;
  modelOverride?: { profileId: string; modelId: string };
  /** Window reading position; selecting a branch never rewrites the saved tree. */
  activeLeafId?: string;
  /** Omitted compresses the selected path using the Agent's configured protected range. */
  targetNodeId?: string;
}
export interface ChatCompressionSnapshot {
  id: string;
  operationId: string;
  automatic?: true;
  phase?: "summarizing" | "ready" | "committing";
  sessionId: string;
  status: "running" | "completed" | "cancelled" | "failed" | "interrupted";
  acceptedSessionRevision: number;
  sessionRevision?: number;
  acceptedAt: number;
  updatedAt: number;
  messageCount: number;
  visible: boolean;
  result?: CompressionResult;
  error?: string;
}
export interface ChatCompressionRpc {
  "chat.submitCompression": {
    params: ChatCompressionCommand;
    result: ChatCompressionSnapshot;
  };
  "chat.listCompressions": {
    params: { sessionId?: string };
    result: ChatCompressionSnapshot[];
  };
  "chat.cancelCompression": {
    params: { id: string };
    result: ChatCompressionSnapshot;
  };
}
export const CHAT_COMPRESSION_METHODS = [
  "chat.submitCompression",
  "chat.listCompressions",
  "chat.cancelCompression",
] as const satisfies readonly (keyof ChatCompressionRpc)[];
export function createChatCompressionClient(transport: {
  call<M extends keyof ChatCompressionRpc>(
    method: M,
    payload: ChatCompressionRpc[M]["params"]
  ): Promise<ChatCompressionRpc[M]["result"]>;
}) {
  return {
    submit: (command: ChatCompressionCommand) =>
      transport.call("chat.submitCompression", command),
    list: (sessionId?: string) =>
      transport.call("chat.listCompressions", { sessionId }),
    cancel: (id: string) => transport.call("chat.cancelCompression", { id }),
  };
}
