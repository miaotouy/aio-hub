// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onMounted, onUnmounted, watch, type Ref } from "vue";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import { createModuleErrorHandler } from "@utils/errorHandler";
import { useInspectorRecordsStore } from "../stores/inspectorRecordsStore";
import { useInspectorStreamStore } from "../stores/inspectorStreamStore";
import type { InternalInspectorSnapshot } from "@/shared/runtime/llm-inspector";
import type { InspectorState } from "../types/hooks";

const errors = createModuleErrorHandler("LlmInspector/InternalMonitor");

/** Window-local presentation of the Worker's shared internal capture records. */
export function useInternalMonitor(
  state: InspectorState,
  maxRecords: Ref<number>
) {
  const records = useInspectorRecordsStore();
  const streams = useInspectorStreamStore();
  let revision = 0;
  let ready = false;
  let applying = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let internalIds = new Set<string>();

  function apply(snapshot: InternalInspectorSnapshot) {
    if (disposed) return;
    const unchanged = ready && revision === snapshot.revision;
    revision = snapshot.revision;
    applying = true;
    state.monitorInternal = snapshot.enabled;
    if (snapshot.enabled) state.isGlobalEnabled = true;
    if (ready) maxRecords.value = snapshot.maxRecords;
    records.setMaxRecords(snapshot.maxRecords);
    applying = false;
    if (unchanged) return;
    const retained = new Set(snapshot.ids);
    for (const id of internalIds)
      if (!retained.has(id)) streams.clearStreamBuffer(id);
    internalIds = retained;
    records.syncInternalRecords(
      snapshot.ids,
      snapshot.records.map((entry) => entry.record)
    );
    for (const { record, stream } of snapshot.records)
      if (stream)
        streams.setStreamSnapshot(record.id, stream.body, stream.active);
  }

  function run(method: string, payload: unknown, showToUser = false) {
    const task = pending.then(async () => {
      if (disposed) return;
      const snapshot =
        await backgroundJsRuntimeBridge.call<InternalInspectorSnapshot>(
          method,
          payload
        );
      apply(snapshot);
    });
    pending = task.catch((error) => {
      if (disposed) return;
      errors.handle(error, {
        userMessage: "无法读取或更新内置监控，请重试",
        showToUser,
      });
    });
    return pending;
  }

  async function poll() {
    await run("inspector.internal.read", { after: revision });
    if (!disposed) timer = setTimeout(poll, 300);
  }
  watch(
    () => state.isGlobalEnabled && state.monitorInternal,
    (enabled) => {
      if (ready && !applying)
        void run("inspector.internal.configure", { enabled }, true);
    },
    { flush: "sync" }
  );
  watch(
    maxRecords,
    (value) => {
      if (ready && !applying)
        void run("inspector.internal.configure", { maxRecords: value }, true);
    },
    { flush: "sync" }
  );
  onMounted(async () => {
    await run("inspector.internal.read", { after: 0 }, true);
    if (disposed) return;
    await run("inspector.internal.configure", { maxRecords: maxRecords.value });
    ready = true;
    if (!disposed) timer = setTimeout(poll, 300);
  });
  onUnmounted(() => {
    disposed = true;
    clearTimeout(timer);
  });
  return {
    clear: () => run("inspector.internal.clear", null, true),
    delete: (id: string) => run("inspector.internal.delete", { id }, true),
  };
}
