// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { backendToolsClient as tools } from "@/services/backend-tools-client";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { ComfyRun } from "@/shared/runtime/comfyui";
import type {
  ToolTaskHistoryCursor,
  ToolTaskSnapshot,
} from "@/shared/runtime/tools";
import { execute, query } from "../../comfyui/comfyClient";
import type { MediaTask } from "../types";
import type { Asset } from "@/types/asset-management";

const active = (task: ToolTaskSnapshot) =>
  ["accepted", "running", "waitingApproval"].includes(task.status);

const isSubmission = (method: string) =>
  method === "run" || method === "run_workflow";

function progressId(task: ToolTaskSnapshot, field: "runId" | "promptId") {
  const data = task.progress?.data;
  return data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    typeof data[field] === "string"
    ? data[field]
    : undefined;
}

// A refetch is a new tool invocation, but the original run owns the card and address.
function workflowRows(
  runs: ComfyRun[],
  receipts: Iterable<ToolTaskSnapshot>
): MediaTask[] {
  // Different connections (or a changed URL) may issue the same prompt ID.
  const records = new Map<string, ComfyRun>();
  const byTarget = new Map<string, string>();
  const aliases = new Map<string, string>();
  for (const run of runs) {
    const key = JSON.stringify([
      run.target.connectionId,
      run.target.apiBaseUrl,
      run.promptId,
    ]);
    const existing = byTarget.get(key);
    if (existing) aliases.set(run.runId, existing);
    else {
      byTarget.set(key, run.runId);
      records.set(run.runId, run);
    }
  }
  const latest = new Map<string, ToolTaskSnapshot>();
  for (const task of receipts) {
    if (!isSubmission(task.method) && task.method !== "refetch") continue;
    const id =
      progressId(task, "runId") ??
      (isSubmission(task.method) ? task.id : undefined);
    if (!id) continue;
    const key = aliases.get(id) ?? id;
    const previous = latest.get(key);
    if (
      !previous ||
      task.createdAt > previous.createdAt ||
      (task.createdAt === previous.createdAt &&
        task.updatedAt > previous.updatedAt)
    )
      latest.set(key, task);
  }
  const ids = new Set([...records.keys(), ...latest.keys()]);
  return Array.from(ids, (id): MediaTask => {
    const run = records.get(id);
    const editor = run && "editorAssetIds" in run;
    const task = latest.get(id);
    const status = editor
      ? "completed"
      : !task
        ? "unconfirmed"
        : active(task)
          ? "processing"
          : task.status === "completed"
            ? "completed"
            : task.status === "cancelled"
              ? "cancelled"
              : "error";
    return {
      id: `comfy:${id}`,
      backendTaskId: task?.id,
      comfy: {
        run,
        agent: !!run?.agentId || task?.method === "run_workflow",
        resultCleared: task?.resultClearedAt !== undefined,
      },
      type: "image",
      status,
      input: { prompt: "", modelId: "", profileId: "", params: {} },
      progress: 0,
      statusText:
        status === "processing"
          ? (task?.progress?.message ?? "正在提交工作流")
          : undefined,
      error: status === "error" ? task?.error?.message : undefined,
      createdAt: run?.created ?? task!.createdAt,
      resultAssetIds: editor ? run.editorAssetIds : undefined,
    };
  });
}

/** The task tab, quick view and running indicator share one feed per window. */
export const useComfyTasks = createSharedComposable(() => {
  const tasks = shallowRef<MediaTask[]>([]);
  const error = ref("");
  const receipts = new Map<string, ToolTaskSnapshot>();
  let runs: ComfyRun[] | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refreshing: Promise<void> | undefined;
  let disposed = false;

  async function load() {
    const updates = new Map<string, ToolTaskSnapshot>();
    let before: ToolTaskHistoryCursor | undefined;
    do {
      const page = await tools.taskHistory({
        toolId: "comfyui",
        limit: 100,
        ...(before && { before }),
      });
      if (disposed) return;
      for (const item of page.tasks) {
        if (
          isSubmission(item.method) ||
          item.method === "refetch" ||
          item.method === "collectEditorOutputs"
        )
          updates.set(item.id, item);
      }
      before = page.next;
    } while (!runs && before);
    // Running progress is kept in memory, including for jobs beyond the first history page.
    for (const prev of receipts.values())
      if (active(prev) && !updates.has(prev.id)) updates.set(prev.id, prev);
    let reload = !runs;
    let changed = !runs;
    for (const [id, summary] of updates) {
      const item = active(summary) ? (await tools.read(id)).snapshot : summary;
      updates.set(id, item);
      const old = receipts.get(id);
      const identityChanged =
        !old ||
        progressId(old, "runId") !== progressId(item, "runId") ||
        progressId(old, "promptId") !== progressId(item, "promptId");
      if (
        !identityChanged &&
        old.status === item.status &&
        old.updatedAt === item.updatedAt &&
        old.resultClearedAt === item.resultClearedAt &&
        old.progress?.message === item.progress?.message
      )
        continue;
      changed = true;
      if (identityChanged || old.status !== item.status) reload = true;
    }
    if (changed) {
      if (reload) runs = await query("runs", {});
      if (disposed) return;
      for (const [id, item] of updates) receipts.set(id, item);
      tasks.value = workflowRows(runs ?? [], receipts.values());
    }
    error.value = "";
  }
  function refresh() {
    return (refreshing ??= load()
      .catch((cause) => {
        error.value =
          cause instanceof Error ? cause.message : "工作流任务读取失败";
      })
      .finally(() => {
        refreshing = undefined;
      }));
  }
  async function poll() {
    await refresh();
    if (!disposed) timer = setTimeout(poll, 2000);
  }
  void poll();
  onScopeDispose(() => {
    disposed = true;
    clearTimeout(timer);
  });

  const retrying = ref(new Set<string>());
  async function refetch(run: ComfyRun) {
    if ("editorAssetIds" in run || retrying.value.has(run.runId)) return;
    retrying.value.add(run.runId);
    try {
      await execute("refetch", { runId: run.runId });
    } finally {
      retrying.value.delete(run.runId);
      await refresh();
    }
  }
  async function stop(taskId: string) {
    await tools.cancel(taskId);
    await refresh();
  }
  return { tasks, error, refresh, refetch, stop, retrying };
});

// Only visible cards need the full result body and asset records.
export function useWorkflowResult(current: () => MediaTask) {
  const assets = shallowRef<Asset[]>();
  const loading = ref(false);
  watch(
    () => {
      const task = current();
      if (
        !task.comfy ||
        task.status !== "completed" ||
        task.comfy.resultCleared
      )
        return;
      return task.backendTaskId ?? task.id;
    },
    async (key, _, cleanup) => {
      assets.value = undefined;
      loading.value = !!key;
      if (!key) return;
      let stale = false;
      cleanup(() => {
        stale = true;
      });
      const task = current();
      try {
        const result =
          task.resultAssetIds ?? (await tools.read(key)).snapshot.result;
        const ids =
          result && typeof result === "object" && !Array.isArray(result)
            ? result.assetIds
            : result;
        if (!Array.isArray(ids) || stale) return;
        const files = await Promise.allSettled(
          ids
            .filter((id): id is string => typeof id === "string")
            .map((id) => assetManagerEngine.getAssetById(id))
        );
        if (!stale)
          assets.value = files.flatMap((file) =>
            file.status === "fulfilled" && file.value ? [file.value] : []
          );
      } catch {
        if (!stale) assets.value = [];
      } finally {
        if (!stale) loading.value = false;
      }
    },
    { immediate: true }
  );
  const task = computed(() =>
    assets.value ? { ...current(), resultAssets: assets.value } : current()
  );
  return { task, loading };
}
