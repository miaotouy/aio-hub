// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onMounted, onUnmounted, ref } from "vue";
import { backendToolsClient } from "@/services/backend-tools-client";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { createConfigManager } from "@/utils/configManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { readTextFile } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import {
  isMediaGeneration,
  mediaTaskKind,
  MEDIA_AGENT_TOOL_ID,
} from "@/shared/runtime/media-generation";
import type {
  ToolTaskHistoryCursor,
  ToolTaskSnapshot,
} from "@/shared/runtime/tools";
import { useComfyTasks } from "./useComfyTasks";
import type { MediaTask } from "../types";

// Removing a row retains the backend receipt and the generated assets.
const preferences = createConfigManager<{ hiddenTaskIds: string[] }>({
  moduleName: "media-generator",
  fileName: "agent-task-list.json",
  version: "1.0.0",
  createDefault: () => ({ hiddenTaskIds: [] }),
});
const handler = createModuleErrorHandler("media-generator/agent-tasks");
const active = (task: ToolTaskSnapshot) =>
  ["accepted", "running", "waitingApproval"].includes(task.status);

/** Read the authoritative tool receipts; generated files remain owned by the asset library. */
function createAgentMediaTasks() {
  const records = new Map<
    string,
    { snapshot: ToolTaskSnapshot; task: MediaTask }
  >();
  const rows = ref<MediaTask[]>([]);
  const hidden = ref<string[]>([]);
  const error = ref("");
  const tasks = computed(() =>
    rows.value.filter((task) => !hidden.value.includes(task.id))
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let initialized = false;
  let refreshing: Promise<void> | undefined;

  async function project(snapshot: ToolTaskSnapshot): Promise<MediaTask> {
    const status: MediaTask["status"] =
      snapshot.status === "completed"
        ? "completed"
        : snapshot.status === "cancelled"
          ? "cancelled"
          : snapshot.status === "running"
            ? "processing"
            : active(snapshot)
              ? "pending"
              : "error";
    const task: MediaTask = {
      id: snapshot.id,
      backendTaskId: snapshot.id,
      type: mediaTaskKind(snapshot.method, snapshot.requestSummary) ?? "image",
      status,
      input: {
        prompt: String(snapshot.requestSummary?.提示词 ?? ""),
        modelId: String(snapshot.requestSummary?.模型 ?? ""),
        profileId: "",
        params: {},
      },
      progress:
        snapshot.progress?.value === undefined
          ? 0
          : snapshot.progress.value * 100,
      statusText:
        snapshot.status === "waitingApproval"
          ? "等待确认"
          : snapshot.progress?.message,
      error: snapshot.error?.message,
      createdAt: snapshot.createdAt,
      ...(!active(snapshot) ? { completedAt: snapshot.updatedAt } : {}),
    };
    const result = snapshot.result as { assetIds?: string[] } | undefined;
    if (Array.isArray(result?.assetIds)) {
      task.resultAssetIds = result.assetIds;
      const assets = await Promise.allSettled(
        result.assetIds.map((id) => assetManagerEngine.getAssetById(id))
      );
      task.resultAssets = assets.flatMap((result) =>
        result.status === "fulfilled" && result.value ? [result.value] : []
      );
      const asset = task.resultAssets[0];
      if (asset) {
        const metadata = asset.metadata as Record<string, any>;
        let generation = metadata?.generation;
        const relative = metadata?.derived?.generation?.path;
        if (!generation && typeof relative === "string") {
          try {
            const root = await assetManagerEngine.getAssetBasePath();
            generation = JSON.parse(
              await readTextFile(await join(root, relative))
            );
          } catch {
            // The receipt and available files still remain usable without editable metadata.
          }
        }
        if (generation && typeof generation.prompt === "string") {
          const params = generation.params ?? {};
          task.input = {
            prompt: generation.prompt,
            negativePrompt: generation.negativePrompt,
            modelId: generation.modelId ?? params.modelId ?? "",
            profileId: params.profileId ?? "",
            params,
          };
          task.inputComplete = true;
        }
      }
    }
    return task;
  }

  function refresh() {
    return (refreshing ??= (async () => {
      try {
        const summaries = new Map<string, ToolTaskSnapshot>();
        let before: ToolTaskHistoryCursor | undefined;
        do {
          const page = await backendToolsClient.taskHistory({
            toolId: MEDIA_AGENT_TOOL_ID,
            limit: 100,
            ...(before ? { before } : {}),
          });
          if (disposed) return;
          for (const task of page.tasks)
            if (isMediaGeneration(task.toolId, task.method))
              summaries.set(task.id, task);
          before = page.next;
        } while (!initialized && before);

        // Old running tasks may have fallen beyond the newest history page.
        for (const { snapshot } of records.values())
          if (active(snapshot) && !summaries.has(snapshot.id))
            summaries.set(
              snapshot.id,
              (await backendToolsClient.read(snapshot.id)).snapshot
            );
        for (const summary of summaries.values()) {
          if (
            hidden.value.includes(summary.id) ||
            summary.resultClearedAt !== undefined
          ) {
            records.delete(summary.id);
            continue;
          }
          const previous = records.get(summary.id);
          if (
            previous?.snapshot.updatedAt === summary.updatedAt &&
            previous.snapshot.status === summary.status
          )
            continue;
          const snapshot = (await backendToolsClient.read(summary.id)).snapshot;
          const task = await project(snapshot);
          if (disposed) return;
          records.set(summary.id, { snapshot, task });
        }
        if (disposed) return;
        initialized = true;
        rows.value = [...records.values()].map(({ task }) => task);
        error.value = "";
      } catch (cause) {
        if (!disposed)
          error.value =
            cause instanceof Error ? cause.message : "Agent 生成任务读取失败";
      }
    })().finally(() => {
      refreshing = undefined;
    }));
  }

  async function remove(ids: string[]) {
    const next = [...new Set([...hidden.value, ...ids])];
    await preferences.save({ hiddenTaskIds: next });
    hidden.value = next;
    for (const id of ids) records.delete(id);
  }
  async function cancel(id: string) {
    await backendToolsClient.cancel(id);
    await refresh();
  }
  async function start() {
    try {
      hidden.value = (await preferences.load()).hiddenTaskIds ?? [];
    } catch (cause) {
      handler.handle(cause, { showToUser: false });
    }
    const poll = async () => {
      await refresh();
      if (!disposed)
        timer = setTimeout(() => {
          void poll();
        }, 2000);
    };
    if (!disposed) void poll();
  }
  function stop() {
    disposed = true;
    clearTimeout(timer);
  }
  return { tasks, error, refresh, remove, cancel, start, stop, hidden };
}

// The workbench quick view and the task tab share one live projection.
let shared: ReturnType<typeof createAgentMediaTasks> | undefined;
let consumers = 0;
export function useAgentMediaTasks() {
  const state = (shared ??= createAgentMediaTasks());
  onMounted(() => {
    if (++consumers === 1) void state.start();
  });
  onUnmounted(() => {
    if (--consumers === 0) {
      state.stop();
      shared = undefined;
    }
  });
  const { start: _start, stop: _stop, ...api } = state;
  return api;
}

/** 任务页和未打开任务页时的运行角标共用同一合并规则。 */
export function useMediaTaskOverview(localTasks: () => MediaTask[]) {
  const agentTasks = useAgentMediaTasks();
  const workflows = useComfyTasks();
  const allTasks = computed(() => [
    ...new Map(
      [
        ...localTasks(),
        ...agentTasks.tasks.value,
        ...workflows.tasks.value.filter(
          (task) => !agentTasks.hidden.value.includes(task.id)
        ),
      ].map((task) => [task.id, task])
    ).values(),
  ]);
  return { agentTasks, workflows, allTasks };
}
