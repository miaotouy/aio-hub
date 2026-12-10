// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { reactive } from "vue";
import {
  CHAT_TOPIC_METHOD,
  type ChatTopicCommand,
} from "@/shared/runtime/chat-topic";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
const pending = reactive(new Set<string>());
export function useTopicNamer() {
  return {
    isGenerating: (id: string) => pending.has(id),
    async generate(command: ChatTopicCommand) {
      if (pending.has(command.sessionId))
        throw new Error("会话标题正在生成，请稍候");
      pending.add(command.sessionId);
      try {
        return await backgroundJsRuntimeBridge.call<string | null>(
          CHAT_TOPIC_METHOD,
          command,
          120_000
        );
      } finally {
        pending.delete(command.sessionId);
      }
    },
  };
}
