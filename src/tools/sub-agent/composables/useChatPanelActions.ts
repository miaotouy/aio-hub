// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useRouter } from "vue-router";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useChatWorkspace } from "@/tools/llm-chat/composables/ui/useChatWorkspace";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import { panelId } from "@/tools/llm-chat/types/workspace";
export type ChatPanelMode = "sheet" | "pip";
export function useChatPanelActions() {
  const workspace = useChatWorkspace();
  const bus = useWindowSyncBus();
  const router = useRouter();
  function isPanelActive(taskId: string, mode: ChatPanelMode): boolean {
    return Object.values(workspace.workspaceUi.value.sessions).some((session) =>
      session.panels.some(
        (panel) =>
          panel.taskId === taskId &&
          (mode === "pip"
            ? panel.placement === "pip"
            : panel.placement === "pane" &&
              session.activeView === panel.id &&
              workspace.workspaceUi.value.expanded)
      )
    );
  }
  async function openTaskPanel(options: {
    taskId: string;
    childSessionId: string;
    sourceSessionId?: string | null;
    mode?: ChatPanelMode;
  }) {
    const placement = options.mode === "pip" ? "pip" : "pane";
    if (placement === "pane" && bus.windowType !== "detached-component")
      await router.push("/llm-chat");
    const task = subAgentTasks.getSnapshot(options.taskId);
    workspace.openPanel("companion", {
      childSessionId: options.childSessionId,
      taskId: options.taskId,
      sourceSessionId:
        options.sourceSessionId ??
        task?.parentSessionId ??
        workspace.sessionId.value,
      title:
        task?.targetAgent.actorDisplayName ||
        task?.targetAgent.actorName ||
        "子会话",
      placement,
      windowLabel: placement === "pip" ? bus.windowLabel : undefined,
    });
  }
  function toggleTaskPanel(options: Parameters<typeof openTaskPanel>[0]) {
    const mode = options.mode ?? "sheet";
    if (isPanelActive(options.taskId, mode)) {
      const source = Object.entries(workspace.workspaceUi.value.sessions).find(
        ([, session]) => session.panels.some((p) => p.taskId === options.taskId)
      );
      if (source)
        workspace.closePanel(
          panelId("companion", options.childSessionId),
          source[0]
        );
    } else void openTaskPanel(options);
  }
  return { openTaskPanel, toggleTaskPanel, isPanelActive };
}
