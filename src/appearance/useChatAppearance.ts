// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { usePageShell } from "@/composables/useWindowShell";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import type { Activity } from "@/shared/chat/appearance";
import { agentBook, compileAppearance, emptyBook } from "./compile";
import { builtinProfiles } from "./presets";
import {
  provideAppearance,
  type AppearanceInteractionSources,
} from "./session";

export function useChatAppearance(
  detached = false,
  sources?: AppearanceInteractionSources
) {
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
  // 整个工具（含独立工具窗）拥有外框；单独分离的工作区和输入框只绘制自身。
  if (!detached) usePageShell(() => ir.value.shell);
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
  const session = provideAppearance({
    ir,
    agent: () => agent.value,
    activity: () => activity.value,
    generationNode: () => chat.currentBranchGenerationNodeId ?? undefined,
    interactions: () =>
      chat.currentSessionWaitingApproval ? ["waitingApproval"] : [],
    detached,
  });
  if (sources) session.bindInteractions(sources);
  return session.attrs;
}
