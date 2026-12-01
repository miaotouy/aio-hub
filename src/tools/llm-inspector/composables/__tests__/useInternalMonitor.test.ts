// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { defineComponent, reactive, ref } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia } from "pinia";
import { InternalInspectorService } from "@/backend/llm-inspector/service";
import { useInspectorRecordsStore } from "../../stores/inspectorRecordsStore";
import { useInspectorStreamStore } from "../../stores/inspectorStreamStore";
import { useInternalMonitor } from "../useInternalMonitor";
import type { InspectorState } from "../../types/hooks";

const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mocks.call },
}));
vi.mock("@utils/logger", () => ({
  createModuleLogger: () => ({ info() {}, debug() {}, warn() {} }),
}));
vi.mock("@utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("reads retained backend records on opening, replaces stream snapshots, and keeps capture enabled after closing", async () => {
  vi.useFakeTimers();
  const backend = new InternalInspectorService();
  backend.configure({ enabled: true });
  mocks.call.mockImplementation(async (method, payload) => {
    switch (method) {
      case "inspector.internal.read":
        return backend.read(payload.after);
      case "inspector.internal.configure":
        return backend.configure(payload);
      case "inspector.internal.clear":
        return backend.clear();
      case "inspector.internal.delete":
        return backend.delete(payload.id);
      default:
        throw Error(method);
    }
  });
  const capture = backend.capture({ profileId: "p", modelId: "m" }, [])!({
    actualProfileId: "p",
    actualModelId: "m",
    providerType: "openai",
  });
  capture.observer.onRequest!({
    requestId: "r",
    startedAt: 1,
    request: {
      method: "POST",
      url: "https://fixture.invalid",
      headers: {},
      streaming: true,
    },
  });
  capture.observer.onResponseStart!({
    requestId: "r",
    startedAt: 1,
    status: 200,
    statusText: "",
    headers: { "content-type": "text/event-stream" },
  });
  const chunk = (text: string) =>
    capture.observer.onResponseChunk!({
      requestId: "r",
      receivedAt: 2,
      chunk: new TextEncoder().encode(text),
    });
  chunk("first");
  const open = () => {
    const pinia = createPinia();
    const state = reactive<InspectorState>({
      isGlobalEnabled: true,
      monitorInternal: false,
      monitorExternal: false,
      externalProxyStatus: "stopped",
    });
    const limit = ref(100);
    let monitor!: ReturnType<typeof useInternalMonitor>;
    const wrapper = mount(
      defineComponent({
        setup() {
          monitor = useInternalMonitor(state, limit);
          return () => null;
        },
      }),
      { global: { plugins: [pinia] } }
    );
    return {
      wrapper,
      state,
      limit,
      get monitor() {
        return monitor;
      },
      records: useInspectorRecordsStore(pinia),
      streams: useInspectorStreamStore(pinia),
    };
  };
  const first = open();
  try {
    await flushPromises();
    expect(first.state.monitorInternal).toBe(true);
    expect(first.records.records).toHaveLength(1);
    expect(first.streams.getStreamContent("r")).toBe("first");
    chunk("second");
    await vi.advanceTimersByTimeAsync(350);
    expect(first.streams.getStreamContent("r")).toBe("firstsecond");
    expect(first.records.records).toHaveLength(1);
  } finally {
    first.wrapper.unmount();
  }
  expect(backend.read().enabled).toBe(true);
  capture.complete({ content: "done" });
  const second = open();
  const third = open();
  try {
    await flushPromises();
    expect(second.streams.isStreamingRecord("r")).toBe(false);
    expect(second.records.records[0].response?.body).toBe("firstsecond");
    second.limit.value = 12;
    await flushPromises();
    await vi.advanceTimersByTimeAsync(350);
    expect(third.limit.value).toBe(12);
    expect(third.records.maxRecords).toBe(12);
    second.state.monitorInternal = false;
    await flushPromises();
    expect(backend.read().enabled).toBe(false);
    await vi.advanceTimersByTimeAsync(350);
    expect(third.state.monitorInternal).toBe(false);
    await second.monitor.clear();
    expect(second.records.records).toEqual([]);
    expect(second.streams.getStreamContent("r")).toBe("");
    await vi.advanceTimersByTimeAsync(350);
    expect(third.records.records).toEqual([]);
  } finally {
    second.wrapper.unmount();
    third.wrapper.unmount();
  }
});
