// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, onMounted, onUnmounted, watch, type WatchStopHandle } from "vue";
import { listen } from "@/platform/native/events";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useStateSyncEngine } from "@/composables/useStateSyncEngine";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
/** Preview content is a Bun projection; the bus only supplies a legacy reading selection. */
export function useCanvasStateConsumer(selected?: () => string | null) {
  const activeCanvasId = ref<string | null>(null);
  const lastFileChangeTimestamp = ref(0);
  const previewOverrides = ref<Record<string, string>>({});
  const previewRevision = ref("");
  const previewEntryFile = ref("index.html");
  const error = ref("");
  let cleanupBus: (() => void) | undefined;
  let stop: WatchStopHandle | undefined;
  let engine: ReturnType<typeof useStateSyncEngine> | undefined;
  let initialized = false,
    generation = 0;
  const id = () => (selected ? selected() : activeCanvasId.value);
  async function refresh() {
    const current = id(),
      request = ++generation;
    if (!current) {
      previewOverrides.value = {};
      return;
    }
    try {
      const state = await backendCanvasFilesClient.state(current);
      if (!initialized || request !== generation || current !== id()) return;
      previewOverrides.value = state.preview;
      previewRevision.value = state.revision;
      previewEntryFile.value = state.metadata?.entryFile || "index.html";
      error.value = "";
      lastFileChangeTimestamp.value = Date.now();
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
    if (!selected) {
      engine = useStateSyncEngine(activeCanvasId, {
        stateKey: "canvas:active-id" as any,
        autoPush: false,
        autoReceive: true,
        enableDelta: true,
      });
      useWindowSyncBus().requestInitialState();
    }
    try {
      const unlisten = await listen(
        "canvas-files://changed",
        () => void refresh()
      );
      if (!initialized) {
        unlisten();
        return;
      }
      cleanupBus = unlisten;
      stop = watch(
        id,
        () => {
          previewOverrides.value = {};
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
    cleanupBus?.();
    cleanupBus = undefined;
    stop?.();
    engine?.cleanup();
  }
  onMounted(initialize);
  onUnmounted(cleanup);
  return {
    activeCanvasId,
    lastFileChangeTimestamp,
    previewOverrides,
    previewRevision,
    previewEntryFile,
    error,
    refresh,
    initialize,
    cleanup,
  };
}
