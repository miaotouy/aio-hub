// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
/** Input completion is independent from the conversation generation owner. */
export async function completeChatInput(
  text: string,
  options?: { modelId?: string; profileId?: string }
) {
  const { currentAgentId } = useLlmChatUiState();
  const config = useAgentStore().getAgentConfig(currentAgentId.value || "");
  const profileId = options?.profileId || config?.profileId;
  const modelId = options?.modelId || config?.modelId;
  if (!profileId || !modelId)
    throw new Error("请选择输入补全使用的智能体或模型");
  const response = await useLlmRequest().sendRequest({
    profileId,
    modelId,
    messages: [
      {
        role: "system",
        content:
          "You are a helpful writing assistant. Complete the user's text naturally. Do not repeat the input. Output ONLY the completion part.",
      },
      { role: "user", content: text },
    ],
    inspectorContext: { toolName: "llm-chat", purpose: "complete-input" },
    temperature: 0.3,
    maxTokens: 200,
  });
  return response.content;
}
