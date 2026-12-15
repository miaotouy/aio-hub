// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ProcessableMessage } from "../../../shared/chat/context";
import { isUserIntentNode } from "../../../shared/chat/user-intent";

/** Resolve against original history roles, even after formatters merge messages. */
export function isMemoryInput(message: ProcessableMessage) {
  return (
    message.sourceType === "session_history" &&
    isUserIntentNode({
      role: message._historyRole ?? message.role,
      metadata: message.metadata,
    })
  );
}

export function memoryTurnBoundary(
  messages: ProcessableMessage[],
  turnUserId?: string
) {
  let userIndex = -1;
  let turnHistory = -1;
  let historyEnd = -1;
  for (const [index, message] of messages.entries()) {
    for (const source of message._mergedSources ?? [message]) {
      if (source.sourceType !== "session_history") continue;
      historyEnd = index;
      if (turnUserId ? source.sourceId === turnUserId : isMemoryInput(source)) {
        userIndex = index;
        turnHistory = -1;
      } else if (userIndex >= 0 && index > userIndex && turnHistory < 0) {
        turnHistory = index;
      }
    }
  }
  return { userIndex, turnHistory, historyEnd };
}
