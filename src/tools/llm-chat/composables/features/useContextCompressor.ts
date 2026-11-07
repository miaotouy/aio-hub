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

import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { useNodeManager } from "../session/useNodeManager";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { tokenCalculatorService } from "@/tools/token-calculator/token-calculator.registry";
import { createContextCompressor } from "../../core/execution/contextCompressor";
const logger = createModuleLogger("llm-chat/context-compressor");
const errorHandler = createModuleErrorHandler("llm-chat/context-compressor");
/** Renderer ports for the shared production compression implementation. */
export function useContextCompressor() {
  const { currentAgentId } = useLlmChatUiState();
  const nodes = useNodeManager();
  const { sendRequest } = useLlmRequest();
  const agents = useAgentStore();
  const store = useLlmChatStore();
  return createContextCompressor({
    ...nodes,
    sendRequest,
    logger,
    getAgentBinding: (id) =>
      agents.getAgentById(id || currentAgentId.value || "") ?? undefined,
    getAgentCompressionConfig: () =>
      agents.getAgentById(currentAgentId.value || "")?.parameters
        ?.contextCompression,
    getContextStats: () => store.contextStats,
    calculateTokens: (...args) =>
      tokenCalculatorService.calculateTokens(...args),
    runContextCompression: (...args) => store.runContextCompression(...args),
    persistSession: () => store.persistSessions(),
    refreshContextStats: () => store.refreshContextStats(),
    reportError: (error, message) =>
      errorHandler.handle(error as Error, {
        userMessage: message,
        showToUser: false,
      }),
  });
}
