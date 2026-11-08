// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, watch, onMounted, onUnmounted, type WatchStopHandle } from "vue";
import { listen } from "@/platform/native/events";
import { backendCanvasRuntimeClient } from "@/services/backend-canvas-runtime-client";
import type { CanvasRuntimeSnapshot } from "@/shared/canvas/runtime";
/** Only a projection; collectors and other windows share the backend observation store. */
export function useCanvasErrors(selected: () => string) {
  const snapshot = ref<CanvasRuntimeSnapshot>({ revision: "", errors: [] });
  const error = ref("");
  let active = false,
    generation = 0;
  let stop: WatchStopHandle | undefined,
    connecting: Promise<boolean> | undefined;
  const listeners: Array<() => void> = [];
  function connect(): Promise<boolean> {
    if (listeners.length === 2) return Promise.resolve(true);
    return (connecting ??= (async () => {
      try {
        for (const name of [
          "canvas-runtime://changed",
          "canvas-files://changed",
        ]) {
          const unlisten = await listen(name, () => void refresh());
          if (!active) {
            unlisten();
            return false;
          }
          listeners.push(unlisten);
        }
        return true;
      } catch (failure) {
        listeners.splice(0).forEach((fn) => fn());
        if (active)
          error.value =
            failure instanceof Error
              ? failure.message
              : "预览通知连接失败，请重试";
        return false;
      }
    })().finally(() => {
      connecting = undefined;
    }));
  }
  async function refresh() {
    const id = selected(),
      current = ++generation;
    if (!id) {
      snapshot.value = { revision: "", errors: [] };
      return;
    }
    const connected = await connect();
    if (!active || current !== generation || id !== selected()) return;
    try {
      const result = await backendCanvasRuntimeClient.read(id);
      if (active && current === generation && selected() === id) {
        snapshot.value = result;
        if (connected) error.value = "";
      }
    } catch (failure) {
      if (active && current === generation)
        error.value =
          failure instanceof Error
            ? failure.message
            : "预览记录读取失败，请重试";
    }
  }
  async function clear() {
    const id = selected(),
      revision = snapshot.value.revision;
    if (!revision) return;
    try {
      await backendCanvasRuntimeClient.clear(id, revision);
      await refresh();
    } catch (failure) {
      if (active && selected() === id)
        error.value =
          failure instanceof Error ? failure.message : "清空失败，请重试";
    }
  }
  onMounted(async () => {
    active = true;
    await connect();
    if (active)
      stop = watch(
        selected,
        () => {
          snapshot.value = { revision: "", errors: [] };
          void refresh();
        },
        { immediate: true }
      );
  });
  onUnmounted(() => {
    active = false;
    generation++;
    stop?.();
    listeners.splice(0).forEach((fn) => fn());
  });
  return { snapshot, error, refresh, clear };
}
