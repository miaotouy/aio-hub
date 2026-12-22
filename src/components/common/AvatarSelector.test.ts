// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import AvatarSelector from "./AvatarSelector.vue";

const { remove, invoke, showOpenDialog, readClipboard } = vi.hoisted(() => ({
  remove: vi.fn(),
  invoke: vi.fn(),
  showOpenDialog: vi.fn(),
  readClipboard: vi.fn(),
}));
vi.mock("@/platform", () => ({
  BaseDirectory: { AppData: 1 },
  readDirectory: async () => [{ isFile: true, name: "avatar.png" }],
  removeFileOrDir: remove,
  getExtname: async () => "png",
  invoke,
  showOpenDialog,
}));
vi.mock("@/platform/browser", () => ({
  getBrowserClipboard: () => ({ read: readClipboard }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));
vi.mock("@/composables/useImageViewer", () => ({ useImageViewer: () => ({}) }));
vi.mock("@/utils/avatarImageCache", () => ({}));
vi.mock("@/composables/useThemeAwareIcon", () => ({}));
vi.mock("@/config/preset-icons", () => ({ PRESET_ICONS: [] }));
vi.mock("./Avatar.vue", () => ({ default: {} }));
vi.mock("./IconPresetSelector.vue", () => ({ default: {} }));
vi.mock("./BaseDialog.vue", () => ({ default: {} }));

const directory = "agent-manager/agents/one";
const local = `appdata://${directory}/avatar.png`;
const removeHistory = async (entry: string) => {
  remove.mockClear();
  const wrapper = mount(AvatarSelector, {
    props: {
      entityId: "one",
      storageSubdirectory: directory,
      modelValue: "avatar.png",
      avatarHistory: [entry],
    },
    global: {
      stubs: {
        BaseDialog: { template: '<div><slot name="content" /></div>' },
        ElInput: true,
        ElTooltip: true,
        ElIcon: true,
        Avatar: true,
        IconPresetSelector: true,
      },
    },
  });
  await wrapper.get(".delete-overlay").trigger("click");
  await flushPromises();
  expect(wrapper.emitted("update:avatarHistory")).toEqual([[[]]]);
  const selected = wrapper.emitted("update:modelValue");
  wrapper.unmount();
  return selected;
};

it.each([
  "appdata://agent-manager/agents/other/avatar.png",
  "missing.png",
  `appdata://${directory}/assets/import-1/avatar.png`,
])("removes only the history reference for %s", async (entry) => {
  expect(await removeHistory(entry)).toBeUndefined();
  expect(remove).not.toHaveBeenCalled();
});

it("deletes an owned avatar using its local filename and clears the matching selection", async () => {
  expect(await removeHistory(local)).toEqual([[""]]);
  expect(remove).toHaveBeenCalledWith(`${directory}/avatar.png`, {
    baseDir: 1,
  });
});

it("routes upload, paste and history removal through the optional draft", async () => {
  remove.mockClear();
  invoke.mockClear();
  showOpenDialog.mockResolvedValue("C:/Pictures/upload.png");
  const image = new Blob(["image"], { type: "image/png" });
  readClipboard.mockResolvedValue([
    { types: ["image/png"], getType: async () => image },
  ]);
  const fileDraft = {
    stage: vi
      .fn()
      .mockResolvedValueOnce("upload.png")
      .mockResolvedValueOnce("paste.png"),
    markRemoval: vi.fn().mockResolvedValue(undefined),
    preview: (name: string) =>
      name === "upload.png" ? "blob:upload" : undefined,
  };
  const wrapper = mount(AvatarSelector, {
    props: {
      entityId: "one",
      storageSubdirectory: directory,
      modelValue: "upload.png",
      avatarHistory: ["upload.png"],
      fileDraft,
    },
    global: {
      stubs: {
        BaseDialog: { template: '<div><slot name="content" /></div>' },
        ElButton: { template: "<button><slot /></button>" },
        ElButtonGroup: { template: "<div><slot /></div>" },
        ElInput: true,
        ElTooltip: {
          props: ["content"],
          template: '<span :data-tooltip="content"><slot /></span>',
        },
        ElIcon: true,
        Avatar: { props: ["src"], template: '<img :src="src" />' },
        IconPresetSelector: true,
      },
    },
  });
  expect(wrapper.get("img").attributes("src")).toBe("blob:upload");
  await wrapper.get('[data-tooltip="上传专属头像"] button').trigger("click");
  await flushPromises();
  await wrapper
    .get('[data-tooltip="从剪贴板粘贴图片"] button')
    .trigger("click");
  await flushPromises();
  await wrapper.get(".delete-overlay").trigger("click");
  await flushPromises();
  expect(fileDraft.stage.mock.calls).toEqual([
    ["C:/Pictures/upload.png", "png"],
    [image, "png"],
  ]);
  expect(fileDraft.markRemoval).toHaveBeenCalledWith("upload.png");
  expect(wrapper.emitted("update:modelValue")).toEqual([
    ["upload.png"],
    ["paste.png"],
    [""],
  ]);
  expect(wrapper.emitted("update:avatarHistory")).toEqual([
    [["upload.png"]],
    [["paste.png", "upload.png"]],
    [[]],
  ]);
  expect(invoke).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  wrapper.unmount();
});
