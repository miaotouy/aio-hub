// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { backendSubAgentsClient } from "@/services/backend-sub-agents-client";

export const BUILTIN_BASELINE_IDS = ["builtin-subagent"] as const;
export type BuiltinBaselineId = (typeof BUILTIN_BASELINE_IDS)[number];

/** The backend owns materialization; windows refresh their saved Agent projection. */
export class SubAgentBaselineService {
  private materializationPromise: Promise<void> | null = null;
  public ensureBaselineMaterialized(): Promise<void> {
    return (this.materializationPromise ??= (async () => {
      await backendSubAgentsClient.ensureBaseline();
      if (!(await useAgentStore().loadAgents()))
        throw new Error("内置子智能体已保存，列表刷新未完成，请重试");
    })().finally(() => {
      this.materializationPromise = null;
    }));
  }
}
export const subAgentBaselineService = new SubAgentBaselineService();
