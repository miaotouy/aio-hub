// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, type Ref } from "vue";
import type { ChatSessionDetail } from "../../../../shared/chat/session";

export interface SessionHistoryCommands {
  undo(): Promise<void>;
  redo(): Promise<void>;
  clearHistory(): Promise<void>;
  jumpToState(index: number): Promise<void>;
}
/** Window projection only. The repository owns recording and replay. */
export function useSessionNodeHistory(
  sessionRef: Ref<ChatSessionDetail | null>,
  commands: SessionHistoryCommands
) {
  return {
    ...commands,
    canUndo: computed(() => (sessionRef.value?.historyIndex ?? 0) > 0),
    canRedo: computed(
      () =>
        (sessionRef.value?.historyIndex ?? -1) <
        (sessionRef.value?.history?.length ?? 0) - 1
    ),
    historyStack: computed(() => sessionRef.value?.history ?? []),
  };
}
