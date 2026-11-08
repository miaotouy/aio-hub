// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { defineStore } from "pinia";
import { listen } from "@/platform/native/events";
import { backendStartupClient } from "@/services/backend-startup-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type {
  StartupSnapshot,
  StartupEnableCommand,
} from "@/shared/runtime/startup";
const errors = createModuleErrorHandler("startup/projection");
export const useStartupStore = defineStore("backend-startup", () => {
  const snapshot = shallowRef<StartupSnapshot | null>(null),
    loading = ref(false),
    saving = ref(false),
    error = ref("");
  const pending = shallowRef<StartupEnableCommand | null>(null);
  let stopped = false,
    version = 0,
    reading: Promise<boolean> | undefined,
    reread = false,
    unlisten: (() => void) | undefined;
  function report(cause: unknown) {
    if (stopped) return;
    error.value =
      cause instanceof Error ? cause.message : "启动项暂时无法更新，请重试";
    errors.handle(cause, { showToUser: false });
  }
  function refresh(discard = false): Promise<boolean> {
    if (stopped) return Promise.resolve(false);
    if (saving.value || (!discard && pending.value)) {
      reread = true;
      return Promise.resolve(false);
    }
    version++;
    if (reading) return reading;
    loading.value = true;
    reading = (async () => {
      try {
        let captured: number, value: StartupSnapshot;
        do {
          captured = version;
          value = await backendStartupClient.read();
        } while (!stopped && captured !== version);
        if (stopped || saving.value || (!discard && pending.value))
          return false;
        snapshot.value = value;
        if (discard) pending.value = null;
        error.value = "";
        reread = false;
        return true;
      } catch (cause) {
        report(cause);
        return false;
      } finally {
        loading.value = false;
        reading = undefined;
      }
    })();
    return reading;
  }
  async function retry() {
    if (stopped || saving.value || !pending.value) return false;
    const command = structuredClone(pending.value);
    saving.value = true;
    version++;
    try {
      const value = await backendStartupClient.setEnabled(command);
      if (stopped) return false;
      snapshot.value = value;
      pending.value = null;
      error.value = "";
      return true;
    } catch (cause) {
      report(cause);
      return false;
    } finally {
      saving.value = false;
      if (reread && !pending.value && !stopped) void refresh();
    }
  }
  async function setEnabled(id: string, enabled: boolean) {
    if (saving.value || loading.value || stopped) return false;
    if (pending.value) {
      error.value = "请先重试保存或重新加载启动项";
      return false;
    }
    const task = snapshot.value?.tasks.find((t) => t.id === id);
    if (!task) {
      error.value = "请先加载启动项后重试";
      return false;
    }
    pending.value = {
      id,
      enabled,
      expectedRevision: task.revision,
      operationId: crypto.randomUUID(),
    };
    return retry();
  }
  const initPromise = (async () => {
    try {
      const stop = await listen("startup://changed", () => {
        void refresh();
      });
      if (stopped) stop();
      else unlisten = stop;
    } catch (cause) {
      report(cause);
    }
    return refresh();
  })();
  onScopeDispose(() => {
    stopped = true;
    unlisten?.();
  });
  return {
    snapshot,
    loading,
    saving,
    error,
    ready: computed(() => snapshot.value !== null),
    hasPendingSave: computed(() => pending.value !== null),
    initPromise,
    refresh,
    reload: () => refresh(true),
    retry,
    setEnabled,
  };
});
