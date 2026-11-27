// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const CHAT_TOPIC_METHOD = "chat.generateSessionTopic";
export interface ChatTopicCommand {
  sessionId: string;
  activeLeafId: string;
  expectedRevision: number;
}
