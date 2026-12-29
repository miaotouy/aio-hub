// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, type Ref } from "vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../shared/chat/session";
import type { SessionTreeMutation } from "@/shared/chat/tree";
import { useSessionNodeHistory } from "../../composables/session/useSessionNodeHistory";
import { executeSessionTreeCommand } from "../../composables/session/sessionTreeCommands";

type HistoryManager = ReturnType<typeof useSessionNodeHistory>;
interface HistoryState {
  sessionIndexMap: Ref<Map<string, ChatSessionIndex>>;
  sessionDetailMap: Ref<Map<string, ChatSessionDetail>>;
  currentSessionId: Ref<string | null>;
}
export function createSessionHistoryManager(
  state: HistoryState,
  submit = executeSessionTreeCommand
) {
  const historyManagerMap = new Map<string, HistoryManager>();
  async function execute(
    mutation: SessionTreeMutation,
    sessionId?: string | null
  ): Promise<void> {
    const id = sessionId || state.currentSessionId.value;
    if (!id) return;
    const detail = state.sessionDetailMap.value.get(id),
      index = state.sessionIndexMap.value.get(id);
    if (!detail || !index) return;
    await submit(index, detail, mutation);
  }
  function getHistoryManager(sessionId?: string | null): HistoryManager | null {
    const id = sessionId || state.currentSessionId.value;
    if (!id) return null;
    let manager = historyManagerMap.get(id);
    if (!manager) {
      manager = useSessionNodeHistory(
        computed(() => state.sessionDetailMap.value.get(id) || null),
        {
          undo: () => execute({ kind: "undo" }, id),
          redo: () => execute({ kind: "redo" }, id),
          clearHistory: () => execute({ kind: "clearHistory" }, id),
          jumpToState: (historyIndex) =>
            execute({ kind: "jump", historyIndex }, id),
        }
      );
      historyManagerMap.set(id, manager);
    }
    return manager;
  }
  return {
    getHistoryManager,
    clearHistory: (sessionId?: string | null) =>
      execute({ kind: "clearHistory" }, sessionId),
    cleanupSession: (id: string) => {
      historyManagerMap.delete(id);
    },
    undo: (sessionId?: string | null) => execute({ kind: "undo" }, sessionId),
    redo: (sessionId?: string | null) => execute({ kind: "redo" }, sessionId),
    jumpToHistory: (historyIndex: number, sessionId?: string | null) =>
      execute({ kind: "jump", historyIndex }, sessionId),
    canUndo: computed(() => getHistoryManager()?.canUndo.value ?? false),
    canRedo: computed(() => getHistoryManager()?.canRedo.value ?? false),
  };
}
