// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { NativeArgumentEdit } from "@/shared/chat/native-tool-history";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
import type { Asset } from "@/types/asset-management";

export type MessageEditSubmission = [
  operation?: object,
  sessionMentions?: import("@/shared/chat/session-mentions").SessionMentions,
];

export type MessageEditHandler<T = ChatMessageNode["content"]> = (
  content: T,
  attachments?: Asset[],
  virtualAttachments?: ChatMessageNode["virtualAttachments"],
  nativeArgumentEdits?: NativeArgumentEdit[],
  ...submission: MessageEditSubmission
) => Promise<void> | undefined;

/** Each open editor owns its submissions. Reuse the token for an unchanged retry. */
export function createMessageEditAttempt() {
  let previous: { payload: string; operation: object } | undefined;
  return (...input: unknown[]): object => {
    const payload = stableJson(input as JsonValue);
    if (previous?.payload !== payload) previous = { payload, operation: {} };
    return previous.operation;
  };
}
