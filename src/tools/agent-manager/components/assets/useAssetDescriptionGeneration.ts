// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onScopeDispose, ref, watch } from "vue";
import { createModuleLogger } from "@/utils/logger";
import {
  generateAssetDescriptions,
  type AssetDescriptionOperation,
} from "../../services/agentAssetDescriptionService";
import type {
  AssetDescriptionBatchResult,
  AssetDescriptionResult,
} from "@/shared/runtime/agent-asset-descriptions";
import type { AgentAsset, AssetGroup } from "../../../../shared/agents/types";
const logger = createModuleLogger("AssetDescriptionGeneration");
export interface AssetDescriptionJob {
  asset: AgentAsset;
  status:
    "pending" | "running" | "succeeded" | "failed" | "skipped" | "cancelled";
  error?: string;
}
interface Options {
  agentId: () => string;
  active: () => boolean;
  groups: () => AssetGroup[];
  apply: (snapshot: AgentAsset, description: string) => boolean;
}
export function useAssetDescriptionGeneration(options: Options) {
  const jobs = ref<AssetDescriptionJob[]>([]),
    running = ref(false),
    cancelled = ref(false);
  let controller: AbortController | undefined,
    operation:
      AssetDescriptionOperation<AssetDescriptionBatchResult> | undefined,
    generation = 0;
  const completed = computed(
    () =>
      jobs.value.filter((job) => !["pending", "running"].includes(job.status))
        .length
  );
  const failed = computed(() =>
    jobs.value.filter((job) => job.status === "failed")
  );
  const succeeded = computed(
    () => jobs.value.filter((job) => job.status === "succeeded").length
  );
  const skipped = computed(
    () => jobs.value.filter((job) => job.status === "skipped").length
  );
  const cancel = async () => {
    const current = operation,
      observer = controller,
      token = generation;
    // Keep observing until cancellation is acknowledged; failed cancellation remains actionable.
    try {
      await current?.cancel();
      if (token !== generation) return;
      cancelled.value = true;
      observer?.abort();
      jobs.value.forEach((job) => {
        if (["pending", "running"].includes(job.status))
          job.status = "cancelled";
      });
    } catch (error) {
      logger.warn("取消资产描述失败", { error });
      if (token === generation) cancelled.value = false;
      throw error;
    }
  };
  const clear = () => {
    controller?.abort();
    controller = undefined;
    operation = undefined;
    generation++;
    running.value = false;
    jobs.value = [];
  };
  const run = async (assets: AgentAsset[], overwrite = false) => {
    if (running.value || !options.active()) return;
    const token = ++generation,
      agentId = options.agentId();
    const current = new AbortController();
    controller = current;
    cancelled.value = false;
    jobs.value = assets.map((asset) => ({
      asset: { ...asset },
      status: !overwrite && asset.description?.trim() ? "skipped" : "pending",
    }));
    const pending = jobs.value.filter((job) => job.status === "pending");
    if (!pending.length) return;
    running.value = true;
    const active = () =>
      !current.signal.aborted &&
      token === generation &&
      agentId === options.agentId() &&
      options.active();
    const applied = new Set<number>();
    const project = (updates: AssetDescriptionResult[]) => {
      if (!active()) return;
      for (const update of updates) {
        const job = pending[update.index];
        if (!job || applied.has(update.index)) continue;
        if (
          update.status === "succeeded" &&
          typeof update.description === "string"
        ) {
          applied.add(update.index);
          job.status = options.apply(job.asset, update.description)
            ? "succeeded"
            : "skipped";
        } else if (["pending", "running", "failed"].includes(update.status)) {
          job.status = update.status;
          job.error = update.error;
        }
      }
    };
    try {
      operation = generateAssetDescriptions(
        agentId,
        pending.map((job) => job.asset),
        options.groups().map((group) => ({ ...group })),
        current.signal,
        project
      );
      project((await operation.result).jobs);
    } catch (error) {
      if (active()) {
        const message = error instanceof Error ? error.message : String(error);
        pending.forEach((job) => {
          if (["pending", "running"].includes(job.status)) {
            job.status = "failed";
            job.error = message;
          }
        });
        logger.warn("资产描述任务失败", { error: message });
      }
    } finally {
      if (token === generation) {
        running.value = false;
        operation = undefined;
      }
    }
  };
  watch(options.agentId, clear);
  watch(options.active, (active) => {
    if (!active) clear();
  });
  onScopeDispose(clear);
  return {
    jobs,
    running,
    cancelled,
    completed,
    failed,
    succeeded,
    skipped,
    run,
    cancel,
    clear,
  };
}
