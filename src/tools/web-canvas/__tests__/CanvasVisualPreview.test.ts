// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import CanvasVisualPreview from "../components/CanvasVisualPreview.vue";
const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  begin: vi.fn(),
  report: vi.fn(),
}));
vi.mock("@/services/backend-canvas-files-client", () => ({
  backendCanvasFilesClient: { state: mocks.state },
}));
vi.mock("@/services/backend-canvas-runtime-client", () => ({
  backendCanvasRuntimeClient: { begin: mocks.begin, report: mocks.report },
}));
vi.mock("../composables/useCanvasStorage", () => ({
  useCanvasStorage: () => ({
    getCanvasBasePath: async () => "project",
    readPhysicalFile: async () => "<p>saved</p>",
  }),
}));
vi.mock("@/platform/native/core", () => ({
  convertFileSrc: () => "asset://localhost/project",
}));
const props = { canvasId: "project", revision: "r1", width: 390, height: 844 };
const snapshot = {
  metadata: { id: "project", entryFile: "index.html" },
  revision: "r1",
  preview: { "index.html": "<p>draft</p>" },
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.mockResolvedValue(snapshot);
  mocks.begin.mockImplementation(
    async (_id, _revision, _owner, _generation, id) => ({ id })
  );
  mocks.report.mockResolvedValue({});
});
it("only captures after the selected sandbox document signals readiness and includes startup diagnostics", async () => {
  const wrapper = mount(CanvasVisualPreview, {
    props,
    attachTo: document.body,
  });
  try {
    await flushPromises();
    const iframe = wrapper.get("iframe").element;
    expect(iframe.srcdoc).toContain("<p>draft</p>");
    const id = mocks.begin.mock.calls[0][4];
    const send = (type: string, sessionId = id) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: iframe.contentWindow,
          data: { sessionId, type, message: "missing image", level: "warn" },
        })
      );
    send("canvas-paintable", "old");
    send("canvas-ready");
    expect(wrapper.emitted("paintable")).toBeUndefined();
    expect(wrapper.emitted("ready")).toBeUndefined();
    send("canvas-runtime-error");
    send("canvas-paintable");
    expect(wrapper.emitted("paintable")).toHaveLength(1);
    send("canvas-ready");
    await flushPromises();
    expect(mocks.report).toHaveBeenCalledWith(
      id,
      "1",
      expect.objectContaining({ message: "missing image" })
    );
    expect(wrapper.emitted("ready")).toEqual([
      [{ height: 844, warnings: ["missing image"] }],
    ]);
  } finally {
    wrapper.unmount();
  }
});
it("rejects a changed project both on entry and after loading resources", async () => {
  const wrapper = mount(CanvasVisualPreview, {
    props: { ...props, revision: "old" },
    attachTo: document.body,
  });
  try {
    await flushPromises();
    expect(wrapper.emitted("failed")).toHaveLength(1);
    expect(mocks.begin).not.toHaveBeenCalled();
    await wrapper.setProps(props);
    await flushPromises();
    const source = wrapper.get("iframe").element.contentWindow;
    mocks.state.mockResolvedValue({ ...snapshot, revision: "r2" });
    for (const type of ["canvas-paintable", "canvas-ready"])
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source,
          data: { sessionId: mocks.begin.mock.calls[0][4], type },
        })
      );
    await flushPromises();
    expect(wrapper.emitted("failed")).toHaveLength(2);
    expect(wrapper.emitted("ready")).toBeUndefined();
  } finally {
    wrapper.unmount();
  }
});
