// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref } from "vue";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useLlmChatUiState } from "./useLlmChatUiState";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  applyWorkspaceAction,
  createWorkspaceUi,
  panelId,
  visibleWorkspace,
  type ChatWorkspaceAction,
  type ChatPanelDescriptor,
  type ChatPanelType,
} from "../../types/workspace";

const workspaceUi = ref(createWorkspaceUi());
const pending = new Set<Promise<unknown>>();
const viewFlushers = new Set<() => Promise<unknown>>();
let actionQueue: Promise<unknown> = Promise.resolve();
const errors = createModuleErrorHandler("ChatWorkspace");

export function useChatWorkspace() {
  const bus = useWindowSyncBus();
  const store = useLlmChatStore();
  const preferences = useLlmChatUiState();
  const sessionId = computed(() => store.currentSessionId ?? "draft");
  const current = computed(() =>
    visibleWorkspace(workspaceUi.value, sessionId.value)
  );
  const panels = computed(() => current.value.panels);
  const activeView = computed(() => current.value.activeView);

  async function acceptNow(action: ChatWorkspaceAction) {
    if (
      action.kind === "open" &&
      action.panel.type === "companion" &&
      action.panel.placement === "pane" &&
      action.panel.sourceSessionId !== sessionId.value &&
      action.panel.sourceSessionId !== "draft"
    )
      await store.switchSession(action.panel.sourceSessionId);
    if (
      action.kind === "place" &&
      action.placement === "pane" &&
      action.sessionId !== sessionId.value &&
      action.sessionId !== "draft"
    )
      await store.switchSession(action.sessionId);
    applyWorkspaceAction(workspaceUi.value, action);
    preferences.sidePaneExpanded.value = workspaceUi.value.expanded;
    preferences.sidePaneWidth.value = workspaceUi.value.preferredWidth;
  }
  function accept(action: ChatWorkspaceAction) {
    const operation = actionQueue.catch(() => {}).then(() => acceptNow(action));
    actionQueue = operation;
    return operation;
  }
  function dispatch(action: ChatWorkspaceAction): Promise<void> {
    const operation =
      bus.windowType === "detached-component"
        ? bus.requestAction<ChatWorkspaceAction, void>(
            "llm-chat:workspace-ui",
            action
          )
        : accept(action);
    pending.add(operation);
    void operation.finally(() => pending.delete(operation)).catch(() => {});
    return operation;
  }
  function run(action: ChatWorkspaceAction) {
    const operation = dispatch(action);
    void operation.catch((error) => errors.error(error, "更新聊天功能区失败"));
    return operation;
  }
  function openPanel(
    type: ChatPanelType,
    context: Partial<ChatPanelDescriptor> = {}
  ) {
    return run({
      kind: "open",
      panel: {
        ...context,
        id: panelId(type, context.childSessionId),
        type,
        sourceSessionId: context.sourceSessionId ?? sessionId.value,
        placement: context.placement ?? "pane",
      },
    });
  }
  return {
    workspaceUi,
    sessionId,
    panels,
    activeView,
    accept,
    dispatch,
    run,
    openPanel,
    showStartPage: () => run({ kind: "start", sessionId: sessionId.value }),
    activatePanel: (panelId: string) =>
      run({ kind: "activate", sessionId: sessionId.value, panelId }),
    closePanel: (panelId: string, sourceSessionId = sessionId.value) =>
      run({ kind: "close", sessionId: sourceSessionId, panelId }),
    setExpanded: (expanded: boolean) => run({ kind: "expand", expanded }),
    restorePreferences: () => {
      workspaceUi.value.expanded = preferences.sidePaneExpanded.value;
      workspaceUi.value.preferredWidth = preferences.sidePaneWidth.value;
    },
    registerViewFlush: (callback: () => Promise<unknown>) => {
      viewFlushers.add(callback);
      return () => {
        viewFlushers.delete(callback);
      };
    },
    flush: async () => {
      await Promise.all([...viewFlushers].map((callback) => callback()));
      while (pending.size) await Promise.all(pending);
    },
  };
}
