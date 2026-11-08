// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { useStartupStore } from "@/stores/startupStore";
export interface StartupExecutionResult {
  toolId: string;
  label: string;
  success: boolean;
  duration: number;
  error?: string;
  autoDisabled?: boolean;
}
/** Compatibility observer for SDK consumers; execution is owned by Bun. */
export const startupManager = {
  results: computed<StartupExecutionResult[]>(() =>
    (useStartupStore().snapshot?.tasks ?? []).flatMap((task) =>
      task.execution
        ? [
            {
              toolId: task.id,
              label: task.label,
              success: task.execution.status === "completed",
              duration: task.execution.duration,
              ...(task.execution.error ? { error: task.execution.error } : {}),
              autoDisabled: task.state.autoDisabled,
            },
          ]
        : []
    )
  ),
  async run() {
    const store = useStartupStore();
    await store.initPromise;
    await store.refresh();
  },
  getResults(): StartupExecutionResult[] {
    return [...this.results.value];
  },
};
