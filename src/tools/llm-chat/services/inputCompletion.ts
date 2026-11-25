// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendChatInputClient } from "@/services/backend-chat-input-client";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
/** Only saved identity, text and an optional model selection cross the boundary. */
export function completeChatInput(
  text: string,
  options?: { profileId?: string; modelId?: string; sessionId?: string },
  requestId: string = crypto.randomUUID()
) {
  const id =
    options?.profileId && options.modelId
      ? null
      : useLlmChatUiState().currentAgentId.value;
  return backendChatInputClient.complete({
    requestId,
    text,
    ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
    ...(id ? { agent: { id } } : {}),
    ...(options?.profileId || options?.modelId
      ? {
          modelOverride: {
            profileId: options?.profileId,
            modelId: options?.modelId,
          },
        }
      : {}),
  });
}
export const cancelChatInputCompletion = (requestId: string) =>
  backendChatInputClient.cancel(requestId);
