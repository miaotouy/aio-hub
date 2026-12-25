// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import type { Activity } from "@/shared/chat/appearance";
import { agentBook, compileAppearance, emptyBook } from "./compile";
import { builtinProfiles } from "./presets";
import { provideAppearance } from "./session";

export function useChatAppearance(detached = false) {
  const { settings } = useChatSettings();
  const agents = useAgentStore();
  const chat = useLlmChatStore();
  const { currentAgentId } = useLlmChatUiState();
  const agent = computed(() => agents.getAgentById(currentAgentId.value ?? ""));
  const ir = computed(() => {
    const prefs = settings.value.uiPreferences;
    const role = agent.value;
    return compileAppearance(
      prefs.chatAppearance ?? emptyBook(),
      builtinProfiles,
      role ? agentBook(role, prefs.sidebarPortraits?.[role.id]) : undefined
    );
  });
  const activity = computed<Activity>(() => {
    const leaf = chat.currentActivePath.at(-1);
    if (leaf?.status === "error") return "error";
    if (chat.currentSessionWaitingApproval) return "tool";
    if (!chat.currentBranchGenerationNodeId) return "idle";
    if (
      leaf?.role === "tool" ||
      leaf?.metadata?.toolCallsRequested?.some((call) =>
        ["pending", "executing", "awaiting_approval"].includes(call.status)
      )
    )
      return "tool";
    return leaf?.role === "assistant" &&
      leaf.content.some((p) => p.type === "text" && p.text)
      ? "reply"
      : "thinking";
  });
  return provideAppearance({
    ir,
    agent: () => agent.value,
    activity: () => activity.value,
    detached,
  }).attrs;
}
