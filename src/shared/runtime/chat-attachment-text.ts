// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export interface ChatAttachmentTextCommand {
  requestId: string;
  assetIds: string[];
  modelId?: string;
  profileId?: string;
  messageDepth?: number;
  /** Characters uses model transcription policy; export includes available saved transcription. */
  purpose: "characters" | "export";
}
export interface ChatAttachmentTextResult {
  characterCount: number;
  /** Empty for character-only reads. Content preserves the shared attachment formatting. */
  texts: Array<{ assetId: string; content: string }>;
}
export interface ChatAttachmentTextRpc {
  "chat.readAttachmentText": {
    params: ChatAttachmentTextCommand;
    result: ChatAttachmentTextResult;
  };
  "chat.cancelAttachmentText": {
    params: { requestId: string };
    result: boolean;
  };
}
export const CHAT_ATTACHMENT_TEXT_METHODS = [
  "chat.readAttachmentText",
  "chat.cancelAttachmentText",
] as const satisfies readonly (keyof ChatAttachmentTextRpc)[];
export function createChatAttachmentTextClient(transport: {
  call<M extends keyof ChatAttachmentTextRpc>(
    method: M,
    payload: ChatAttachmentTextRpc[M]["params"]
  ): Promise<ChatAttachmentTextRpc[M]["result"]>;
}) {
  return {
    read: (command: ChatAttachmentTextCommand) =>
      transport.call("chat.readAttachmentText", command),
    cancel: (requestId: string) =>
      transport.call("chat.cancelAttachmentText", { requestId }),
  };
}
