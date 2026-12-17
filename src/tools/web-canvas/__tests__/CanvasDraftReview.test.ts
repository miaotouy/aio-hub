// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import CanvasDraftReview from "../components/CanvasDraftReview.vue";
const mocks = vi.hoisted(() => ({
  state: vi.fn(),
  accept: vi.fn(),
  discard: vi.fn(),
  read: vi.fn(),
  confirm: vi.fn(),
  changed: () => {},
}));
vi.mock("@/services/backend-canvas-files-client", () => ({
  backendCanvasFilesClient: { state: mocks.state },
}));
vi.mock("../services/canvasDraftClient", () => ({ canvasDraftClient: mocks }));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/platform/native/events", () => ({
  listen: async (_: string, changed: () => void) => {
    mocks.changed = changed;
    return () => {};
  },
}));
vi.mock("../components/CanvasRevisionFrame.vue", () => ({
  default: { name: "CanvasRevisionFrame", template: "<div />" },
}));
const draft = {
  id: "batch",
  canvasId: "canvas",
  status: "ready",
  paths: ["index.html"],
  conflicts: [],
  revision: "draft-1",
};
const snapshot = { revision: "frame-1", metadata: { name: "canvas" }, draft };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.mockResolvedValue(snapshot);
});
async function open() {
  const wrapper = mount(CanvasDraftReview, {
    props: { modelValue: true, canvasId: "canvas", draftId: "batch" },
    global: {
      stubs: {
        ElDialog: {
          template: `<div><slot/><footer><slot name="footer"/></footer></div>`,
        },
        ElButton: {
          props: ["type", "disabled"],
          template: `<button :class="type" :disabled="disabled"><slot/></button>`,
        },
      },
    },
  });
  await flushPromises();
  return wrapper;
}
it("locks acceptance to a delivered conflict-free draft and the revision shown in the frame", async () => {
  mocks.state.mockResolvedValue({
    ...snapshot,
    draft: { ...draft, status: "editing" },
  });
  const wrapper = await open();
  try {
    wrapper.getComponent({ name: "CanvasRevisionFrame" }).vm.$emit("paintable");
    await flushPromises();
    expect(
      wrapper.get<HTMLButtonElement>("footer .primary").element.disabled
    ).toBe(true);
    mocks.state.mockResolvedValue({
      ...snapshot,
      draft: { ...draft, conflicts: ["index.html"] },
    });
    mocks.changed();
    await flushPromises();
    expect(
      wrapper.get<HTMLButtonElement>("footer .primary").element.disabled
    ).toBe(true);
    mocks.state.mockResolvedValue({
      ...snapshot,
      revision: "frame-2",
      draft: { ...draft, revision: "draft-2" },
    });
    mocks.changed();
    await flushPromises();
    expect(
      wrapper.get<HTMLButtonElement>("footer .primary").element.disabled
    ).toBe(true);
    wrapper.getComponent({ name: "CanvasRevisionFrame" }).vm.$emit("paintable");
    await flushPromises();
    await wrapper.get("footer .primary").trigger("click");
    expect(mocks.accept).toHaveBeenCalledWith({
      canvasId: "canvas",
      draftId: "batch",
      expectedRevision: "draft-2",
    });
  } finally {
    wrapper.unmount();
  }
});
it("never redirects a pending discard or an old review card to the next batch", async () => {
  let confirm!: () => void;
  mocks.confirm.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        confirm = done;
      })
  );
  const wrapper = await open();
  try {
    await wrapper.get("footer .danger").trigger("click");
    mocks.state.mockResolvedValue({
      ...snapshot,
      draft: { ...draft, id: "other" },
    });
    mocks.changed();
    await flushPromises();
    confirm();
    await flushPromises();
    expect(mocks.discard).not.toHaveBeenCalled();
    expect(
      wrapper.findComponent({ name: "CanvasRevisionFrame" }).exists()
    ).toBe(false);
    expect(wrapper.find("footer .primary").exists()).toBe(false);
  } finally {
    wrapper.unmount();
  }
});
