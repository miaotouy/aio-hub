// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, onMounted, onUnmounted, watch, type WatchStopHandle } from "vue";
import type { CanvasDraftSummary } from "@/shared/canvas/files";
import { listen } from "@/platform/native/events";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import { canvasDraftClient } from "../services/canvasDraftClient";

export function useCanvasStateConsumer(
  id: () => string | null,
  project = false
) {
  const previewOverrides = ref<Record<string, string>>({});
  const previewRevision = ref("");
  const previewEntryFile = ref("index.html");
  const draft = ref<CanvasDraftSummary>();
  const error = ref("");
  let unlistenFiles: (() => void) | undefined;
  let stop: WatchStopHandle | undefined;
  let initialized = false,
    generation = 0;
  async function refresh() {
    const current = id(),
      request = ++generation;
    if (!current) {
      previewOverrides.value = {};
      return;
    }
    try {
      const state = await (project
        ? canvasDraftClient.project(current)
        : backendCanvasFilesClient.state(current));
      if (!initialized || request !== generation || current !== id()) return;
      draft.value = state.draft;
      previewOverrides.value = state.preview;
      previewRevision.value = state.revision;
      previewEntryFile.value = state.metadata?.entryFile || "index.html";
      error.value = "";
    } catch (failure) {
      if (initialized && request === generation) {
        previewOverrides.value = {};
        error.value =
          failure instanceof Error
            ? failure.message
            : "预览状态读取失败，请刷新重试";
      }
    }
  }
  async function initialize() {
    if (initialized) return;
    initialized = true;
    try {
      const unlisten = await listen(
        "canvas-files://changed",
        () => void refresh()
      );
      if (!initialized) {
        unlisten();
        return;
      }
      unlistenFiles = unlisten;
      stop = watch(
        id,
        () => {
          previewOverrides.value = {};
          draft.value = undefined;
          previewRevision.value = "";
          void refresh();
        },
        { immediate: true }
      );
    } catch (failure) {
      error.value =
        failure instanceof Error
          ? failure.message
          : "预览通知连接失败，请刷新重试";
    }
  }
  function cleanup() {
    initialized = false;
    ++generation;
    unlistenFiles?.();
    unlistenFiles = undefined;
    stop?.();
  }
  onMounted(initialize);
  onUnmounted(cleanup);
  return {
    draft,
    previewOverrides,
    previewRevision,
    previewEntryFile,
    error,
    refresh,
  };
}
