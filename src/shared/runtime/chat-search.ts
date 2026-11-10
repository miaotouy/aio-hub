// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type ChatSearchScope = "agent" | "session" | "all";
export type ChatSearchMatchMode = "exact" | "and" | "or";
export interface ChatSearchMatch {
  field:
    | "name"
    | "displayName"
    | "description"
    | "presetMessage"
    | "presetMessageName"
    | "content"
    | "reasoningContent";
  context: string;
  role?: string;
  /** UTF-16 offsets, usable by String.substring in both desktop hosts. */
  match_offsets: [number, number][];
}
export interface ChatSearchResult {
  id: string;
  kind: "agent" | "session";
  title: string;
  matches: ChatSearchMatch[];
  updatedAt?: string;
  path: string;
}
export type ChatSearchPayload =
  | { type: "progress"; data: { filesScanned: number; filesMatched: number } }
  | { type: "resultBatch"; data: ChatSearchResult[] }
  | { type: "done"; data: { durationMs: number } };
export interface ChatSearchEvent {
  requestId: string;
  payload: ChatSearchPayload;
}
export interface ChatSearchCommand {
  requestId: string;
  query: string;
  scope?: ChatSearchScope;
  matchMode?: ChatSearchMatchMode;
  limit?: number;
}
/** Read-only request scope; final results reconcile any missed progress events. */
export interface ChatSearchOutcome {
  results: ChatSearchResult[];
  filesScanned: number;
  filesMatched: number;
  durationMs: number;
  canceled: boolean;
  truncated: boolean;
}
export interface ChatSearchRpc {
  "chat.search": { params: ChatSearchCommand; result: ChatSearchOutcome };
  "chat.cancelSearch": { params: { requestId: string }; result: boolean };
}
export const CHAT_SEARCH_METHODS = [
  "chat.search",
  "chat.cancelSearch",
] as const satisfies readonly (keyof ChatSearchRpc)[];
export const CHAT_SEARCH_EVENT = "chat-search://event";
export function createChatSearchClient(transport: {
  call<M extends keyof ChatSearchRpc>(
    method: M,
    payload: ChatSearchRpc[M]["params"]
  ): Promise<ChatSearchRpc[M]["result"]>;
}) {
  return {
    search: (command: ChatSearchCommand) =>
      transport.call("chat.search", command),
    cancel: (requestId: string) =>
      transport.call("chat.cancelSearch", { requestId }),
  };
}
