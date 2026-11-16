// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { defineComponent, reactive, ref } from "vue";
import { mount } from "@vue/test-utils";
import type { InspectorConfig } from "../../types/config";
import type { InspectorState } from "../../types/hooks";
const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  request: vi.fn(),
  response: vi.fn(),
  stream: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  process: vi.fn(),
  clear: vi.fn(),
  unlisten: vi.fn(),
}));
vi.mock("../../core/proxyService", () => ({
  startInspectorService: mocks.start,
  stopInspectorService: mocks.stop,
  getInspectorServiceStatus: vi.fn(),
  updateInspectorTarget: vi.fn(),
  onRequestEvent: mocks.request,
  onResponseEvent: mocks.response,
  onStreamUpdateEvent: mocks.stream,
  clearAllEventListeners: mocks.clear,
}));
vi.mock("../../stores/inspectorRecordsStore", () => ({
  useInspectorRecordsStore: () => ({
    addRequestRecord: mocks.add,
    updateResponseRecord: mocks.update,
  }),
}));
vi.mock("../../stores/inspectorStreamStore", () => ({
  useInspectorStreamStore: () => ({ processStreamUpdate: mocks.process }),
}));
vi.mock("../../core/configManager", () => ({
  validateInspectorConfig: () => ({ valid: true, errors: [] }),
}));
vi.mock("@utils/logger", () => ({
  createModuleLogger: () => ({ info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("@utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
import { useExternalProxy } from "../useExternalProxy";
afterEach(() => {
  vi.resetAllMocks();
});
it("subscribes before opening the proxy listener so its first request is recorded, and releases failed-start listeners", async () => {
  const request = { id: "first", method: "POST" };
  let deliver: ((record: unknown) => void) | undefined;
  mocks.request.mockImplementation(async (callback) => {
    deliver = callback;
    return mocks.unlisten;
  });
  mocks.response.mockResolvedValue(mocks.unlisten);
  mocks.stream.mockResolvedValue(mocks.unlisten);
  mocks.start.mockImplementation(async () => {
    deliver?.(request);
    return "started";
  });
  const state = reactive({
    externalProxyStatus: "stopped",
    monitorExternal: false,
  }) as InspectorState;
  let proxy!: ReturnType<typeof useExternalProxy>;
  const wrapper = mount(
    defineComponent({
      setup() {
        proxy = useExternalProxy({
          config: ref<InspectorConfig>({
            port: 8999,
            target_url: "http://localhost:10000",
            header_override_rules: [],
          }),
          state,
        });
        return () => null;
      },
    })
  );
  try {
    await proxy.startInspector();
    expect(mocks.add).toHaveBeenCalledWith(request);
    expect(state.externalProxyStatus).toBe("running");
    await proxy.stopInspector();
    expect(state.externalProxyStatus).toBe("stopped");
    mocks.unlisten.mockClear();
    mocks.start.mockRejectedValue(new Error("occupied"));
    await expect(proxy.startInspector()).rejects.toThrow("occupied");
    expect(mocks.unlisten).toHaveBeenCalledTimes(3);
    expect(state.externalProxyStatus).toBe("error");
  } finally {
    wrapper.unmount();
  }
});
