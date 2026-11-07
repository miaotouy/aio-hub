// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { createChatResponseHandler } from "../../core/execution/responseHandler";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { isAbortError, isTimeoutError } from "@/llm-apis/common";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";
import { tokenCalculatorService } from "@/tools/token-calculator/token-calculator.registry";
import { processInlineData } from "@/composables/useAttachmentProcessor";
import { useSessionManager } from "../session/useSessionManager";
import { useChatSettings } from "../settings/useChatSettings";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import {
  appendStreamingMessageChunk,
  completeAndDisposeStreamingMessageSource,
} from "./useStreamingMessageSources";
const logger = createModuleLogger("llm-chat/response-handler");
const errorHandler = createModuleErrorHandler("llm-chat/response-handler");
export function useChatResponseHandler() {
  const bus = useWindowSyncBus();
  return createChatResponseHandler({
    logger,
    getRequestSettings: () => useChatSettings().settings.value.requestSettings,
    persistSession: (session) => {
      const index = useLlmChatStore().sessionIndexMap.get(session.id);
      if (index)
        return useSessionManager().persistSession(index, session, session.id);
    },
    calculateTokens: (text, modelId) =>
      tokenCalculatorService.calculateTokens(text, modelId),
    processInlineData,
    async importAssetFromBytes(bytes, name, options) {
      const { useAssetManager } = await import("@/composables/useAssetManager");
      return useAssetManager().importAssetFromBytes(bytes, name, options);
    },
    publishDelta: (delta) =>
      bus.syncState("chat:streaming-delta", delta, 0, true),
    appendStreamChunk: appendStreamingMessageChunk,
    completeStream: completeAndDisposeStreamingMessageSource,
    scheduleFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle as number),
    isAbortError,
    isTimeoutError,
    reportError: (error, userMessage, context) =>
      errorHandler.handle(error as Error, {
        level: ErrorLevel.ERROR,
        userMessage,
        context,
        showToUser: false,
      }),
  });
}
