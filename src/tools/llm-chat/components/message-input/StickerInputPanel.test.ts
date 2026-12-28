// @vitest-environment jsdom
// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { h, nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import { useStickerCatalog } from "../materials/useStickerCatalog";
import StickerInputPanel from "./StickerInputPanel.vue";

const profile = ref<{ id: string }>();
const read = vi.fn();
let changed: () => void;
vi.mock("../materials/chatMaterials", () => ({
  useMaterialOwners: () => ({ profile, agent: ref() }),
}));
vi.mock("@/services/imageLibrary", () => ({
  getImageLibrary: (owner: unknown) => read(owner),
  listenImageLibraryChanges: async (notify: () => void) => {
    changed = notify;
    return () => {};
  },
}));
vi.mock("@/tools/user-profile-manager/stores/userProfileStore", () => ({}));
vi.mock("../materials/StickerPackDialog.vue", () => ({ default: {} }));

function library(name?: string) {
  return { groups: [], items: name ? [{ name, path: name, src: name }] : [] };
}

function toolbar() {
  const open = ref(false);
  const wrapper = mount({
    setup() {
      const catalog = useStickerCatalog(() => open.value);
      return () =>
        open.value
          ? h(StickerInputPanel, {
              catalog,
              selectImage: async () => undefined,
              openMaterials: vi.fn(),
              saveSelection: vi.fn(),
              returnToEditor: vi.fn(),
            })
          : null;
    },
  });
  return {
    async toggle() {
      open.value = !open.value;
      await nextTick();
    },
    images: () =>
      wrapper
        .findAll(".sticker-tile img")
        .map((image) => image.attributes("src")),
    unmount: () => wrapper.unmount(),
  };
}

it("reuses a pending read and renders the saved grid on reopen until the library changes", async () => {
  profile.value = undefined;
  let finish!: (value: ReturnType<typeof library>) => void;
  read.mockReset().mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const panel = toolbar();
  expect(read).not.toHaveBeenCalled();
  await panel.toggle();
  await panel.toggle();
  await panel.toggle();
  expect(read).toHaveBeenCalledTimes(1);
  finish(library("first.png"));
  await flushPromises();
  await panel.toggle();
  await panel.toggle();
  expect(panel.images()).toEqual(["first.png"]);
  expect(read).toHaveBeenCalledTimes(1);
  await panel.toggle();
  read.mockResolvedValue(library("new.png"));
  changed();
  await flushPromises();
  expect(read).toHaveBeenCalledTimes(1);
  await panel.toggle();
  await flushPromises();
  expect(panel.images()).toEqual(["new.png"]);
  read.mockResolvedValue(library());
  changed();
  await flushPromises();
  expect(panel.images()).toEqual([]);
  panel.unmount();
});

it("drops the previous profile's grid and ignores its late refresh", async () => {
  profile.value = { id: "first" };
  read.mockReset().mockImplementation(async ({ id }) => library(id));
  const panel = toolbar();
  await panel.toggle();
  await flushPromises();
  expect(panel.images()).toEqual(["first"]);
  let finish!: (value: ReturnType<typeof library>) => void;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  changed();
  profile.value = { id: "second" };
  await nextTick();
  expect(panel.images()).toEqual([]);
  await flushPromises();
  finish(library("stale"));
  await flushPromises();
  expect(panel.images()).toEqual(["second"]);
  panel.unmount();
});
