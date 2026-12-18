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
  default: {
    name: "CanvasRevisionFrame",
    props: { project: Boolean },
    template: "<input />",
  },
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
it("keeps interactions while switching views and only authorizes the current working preview", async () => {
  mocks.state.mockResolvedValue({ ...snapshot, projectRevision: "disk" });
  const wrapper = await open();
  const frames = () =>
    wrapper.findAllComponents({ name: "CanvasRevisionFrame" });
  const frameFor = (project: boolean) =>
    frames().find((frame) => frame.props("project") === project)!;
  const input = (project: boolean) =>
    frameFor(project).element as HTMLInputElement;
  const enabled = () =>
    !wrapper.get<HTMLButtonElement>("footer .primary").element.disabled;
  try {
    const [live] = frames();
    input(false).value = "in progress";
    const [project, working, both] = wrapper.findAll("nav button");
    await both.trigger("click");
    const saved = frameFor(true);
    input(true).value = "original";
    saved.vm.$emit("paintable");
    await flushPromises();
    expect(enabled()).toBe(false);
    live.vm.$emit("paintable");
    await flushPromises();
    expect(enabled()).toBe(true);
    await project.trigger("click");
    expect(enabled()).toBe(false);
    await working.trigger("click");
    expect(input(false).value).toBe("in progress");
    mocks.state.mockResolvedValue({
      ...snapshot,
      projectRevision: "disk",
      revision: "new-preview",
      draft: { ...draft, revision: "new-draft" },
    });
    mocks.changed();
    await flushPromises();
    await both.trigger("click");
    expect(enabled()).toBe(false);
    expect(input(true).value).toBe("original");
    expect(mocks.read).not.toHaveBeenCalled();
  } finally {
    wrapper.unmount();
  }
});
