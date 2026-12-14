// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import AvatarSelector from "./AvatarSelector.vue";

const remove = vi.hoisted(() => vi.fn());
vi.mock("@/platform", () => ({
  BaseDirectory: { AppData: 1 },
  readDirectory: async () => [{ isFile: true, name: "avatar.png" }],
  removeFileOrDir: remove,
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
