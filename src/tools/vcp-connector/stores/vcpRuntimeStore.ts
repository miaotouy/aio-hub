// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineStore } from "pinia";
import { ref, shallowRef, onScopeDispose, computed } from "vue";
import { listen } from "@/platform/native/events";
import { toolCatalog } from "@/services/tool-catalog";
import { vcpRuntimeClient } from "@/services/backend-vcp-runtime-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { VcpRuntimeSnapshot } from "@/shared/vcp/runtime";
const errors = createModuleErrorHandler("vcp-connector/runtime");
/** Disposal releases observation only. The shared backend keeps its resource leases. */
export const useVcpRuntimeStore = defineStore("vcp-runtime", () => {
  const snapshot = shallowRef<VcpRuntimeSnapshot | null>(null),
    loading = ref(false),
    readError = ref(""),
    actionError = ref("");
  const error = computed(() => actionError.value || readError.value);
  let pending = 0;
  let stopped = false,
    unlisten: (() => void) | undefined,
    request = 0,
    applied = 0,
    requested = false,
    reading: Promise<boolean> | undefined;
  let clearPending:
    { operationId: string; expectedSequence: number } | undefined;
  function accept(value: VcpRuntimeSnapshot, id: number) {
    if (stopped || id < applied) return;
    if (
      snapshot.value?.generation === value.generation &&
      snapshot.value.revision > value.revision
    )
      return;
    const previous = snapshot.value;
    if (previous?.generation === value.generation) {
      // 历史只追加、裁剪或清空；同一代内用历史序列定位保留的消息。
      // 心跳等状态快照也会反序列化整份历史，复用对象以保留卡片和测量缓存。
      if (
        previous.sequence === value.sequence &&
        previous.messages.length === value.messages.length
      ) {
        value.messages = previous.messages;
      } else {
        const previousStart = previous.sequence - previous.messages.length;
        const nextStart = value.sequence - value.messages.length;
        value.messages = value.messages.map((message, index) => {
          const previousIndex = nextStart + index - previousStart;
          return previous.messages[previousIndex] ?? message;
        });
      }
    }
    const catalogChanged = previous
      ? previous.generation !== value.generation ||
        previous.distributed.bridgeRevision !== value.distributed.bridgeRevision
      : value.distributed.bridgeRevision > 0;
    if (catalogChanged) {
      void toolCatalog.refreshAfterChange().catch((cause) => {
        errors.handle(cause, { showToUser: false });
      });
    }
    snapshot.value = value;
    applied = id;
    readError.value = "";
  }
  function fail(cause: unknown, action = false) {
    if (stopped) return;
    const target = action ? actionError : readError;
    target.value =
      cause instanceof Error ? cause.message : "VCP 状态读取失败，请重新加载";
    errors.handle(cause, { showToUser: false });
  }
  function refresh(): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    requested = true;
    if (reading) return reading;
    reading = (async () => {
      try {
        do {
          requested = false;
          const id = ++request;
          const next = await vcpRuntimeClient.read();
          accept(next, id);
        } while (requested && !stopped);
        return !stopped;
      } catch (e) {
        fail(e);
        return false;
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  }
  const initPromise = (async () => {
    try {
      const stop = await listen("vcp-runtime://changed", () => {
        void refresh();
      });
      if (stopped) stop();
      else unlisten = stop;
    } catch (e) {
      fail(e);
    }
    return refresh();
  })();
  async function command(
    method: Parameters<typeof vcpRuntimeClient.command>[0]
  ) {
    if (stopped) return false;
    pending++;
    loading.value = true;
    const id = ++request;
    try {
      accept(await vcpRuntimeClient.command(method), id);
      actionError.value = "";
      return true;
    } catch (e) {
      fail(e, true);
      return false;
    } finally {
      loading.value = --pending > 0;
    }
  }
  async function clearMessages() {
    if (!snapshot.value || stopped) return false;
    clearPending ??= {
      operationId: crypto.randomUUID(),
      expectedSequence: snapshot.value.sequence,
    };
    pending++;
    loading.value = true;
    try {
      await vcpRuntimeClient.clear(clearPending);
      clearPending = undefined;
      actionError.value = "";
      return refresh();
    } catch (e) {
      fail(e, true);
      return false;
    } finally {
      loading.value = --pending > 0;
    }
  }
  async function reload() {
    clearPending = undefined;
    actionError.value = "";
    return refresh();
  }
  onScopeDispose(() => {
    stopped = true;
    unlisten?.();
  });
  return {
    snapshot,
    loading,
    error,
    initPromise,
    refresh,
    reload,
    command,
    clearMessages,
  };
});
