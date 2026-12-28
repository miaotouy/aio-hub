// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, shallowMount } from "@vue/test-utils";
import { nextTick } from "vue";
import ElementPlus from "element-plus";
import { expect, it, vi } from "vitest";
import AvatarSelector from "@/components/common/AvatarSelector.vue";
import { getBasename, invoke } from "@/platform";
import { readFile, stat } from "@/platform/native/fs";
import { createDefaultUserProfileConfig } from "@/shared/user-profiles/types";
import UserProfileForm from "../UserProfileForm.vue";

const library = vi.hoisted(() => ({
  get: vi.fn(),
  listen: vi.fn(),
  add: vi.fn(),
}));
vi.mock("@/services/imageLibrary", async (load) => ({
  ...(await load<typeof import("@/services/imageLibrary")>()),
  getImageLibrary: library.get,
  listenImageLibraryChanges: library.listen,
  addMaterial: library.add,
}));
vi.mock("@/platform", async (load) => ({
  ...(await load<typeof import("@/platform")>()),
  getBasename: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("@/platform/native/fs", async (load) => ({
  ...(await load<typeof import("@/platform/native/fs")>()),
  readFile: vi.fn(),
  stat: vi.fn(),
}));

it("returns focus and the selected text to the description after editing or resizing", async () => {
  const wrapper = shallowMount(UserProfileForm, {
    attachTo: document.body,
    props: {
      modelValue: {
        ...createDefaultUserProfileConfig(),
        content: "first second",
      },
    },
    global: {
      plugins: [ElementPlus],
      renderStubDefaultSlot: true,
      stubs: {
        ElInput: false,
        ElButton: false,
        ElTabs: { template: "<div><slot /></div>" },
        ElTabPane: { template: "<div><slot /></div>" },
      },
    },
  });
  try {
    await flushPromises();
    const field = wrapper.get<HTMLTextAreaElement>(
      ".description textarea"
    ).element;
    const [preview, expand] = wrapper.findAll<HTMLButtonElement>(
      ".description-toolbar button"
    );
    expect(
      wrapper.get<HTMLLabelElement>(".description-toolbar label").element
        .control
    ).toBe(field);
    expect(field.autofocus).toBe(false);
    field.focus();
    field.setSelectionRange(1, 4);
    async function click(button: typeof preview) {
      button.element.focus();
      await button.trigger("click");
      await nextTick();
    }
    await click(preview);
    expect(document.activeElement).not.toBe(field);
    await click(expand);
    expect(document.activeElement).not.toBe(field);
    for (const button of [preview, expand, expand]) {
      await click(button);
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4]);
    }
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  } finally {
    wrapper.unmount();
  }
});

it("keeps draft edits across tabs and resolves a draft portrait by entry after a library update", async () => {
  const oldImage = {
    entryId: "art",
    name: "original.png",
    src: "asset://original.png",
    path: "original.png",
  };
  const editedImage = {
    ...oldImage,
    name: "replacement.png",
    src: "asset://replacement.png",
    path: "replacement.png",
  };
  const teardown = vi.fn();
  let onLibraryChange!: () => void;
  library.listen.mockImplementation(async (refresh: () => void) => {
    onLibraryChange = refresh;
    return teardown;
  });
  library.get.mockResolvedValue({
    items: [oldImage],
    groups: [],
    shortId: "my-library",
  });
  const InitialModel = {
    ...createDefaultUserProfileConfig(),
    id: "profile",
    name: "我的称呼",
    content: "旧描述",
  };
  const wrapper = shallowMount(UserProfileForm, {
    props: { modelValue: InitialModel, profileId: "profile" },
    global: {
      plugins: [ElementPlus],
      renderStubDefaultSlot: true,
      stubs: {
        ElTabs: {
          name: "ElTabs",
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template: "<div><slot /></div>",
        },
        ElTabPane: { props: ["name"], template: "<div><slot /></div>" },
        ElInput: {
          name: "ElInput",
          props: ["modelValue", "type"],
          emits: ["update:modelValue"],
          template: "<div />",
        },
        ProfileAssetsPanel: {
          name: "ProfileAssetsPanel",
          props: ["data", "portrait"],
          emits: ["portrait"],
          template: "<div />",
        },
      },
    },
  });
  try {
    await flushPromises();
    const lastDraft = () =>
      wrapper.emitted("update:modelValue")?.at(-1)?.[0] as typeof InitialModel;
    const description = wrapper
      .findAllComponents({ name: "ElInput" })
      .find((control) => control.props("type") === "textarea");
    expect(description).toBeDefined();
    description!.vm.$emit("update:modelValue", "我的新描述");
    await wrapper.setProps({ modelValue: lastDraft() });

    wrapper
      .getComponent({ name: "ElTabs" })
      .vm.$emit("update:modelValue", "assets");
    await nextTick();
    const assets = wrapper.getComponent({ name: "ProfileAssetsPanel" });
    assets.vm.$emit("portrait", oldImage);
    expect(lastDraft()).toMatchObject({
      content: "我的新描述",
      portraitEntryId: "art",
      portraitAsset: "original.png",
    });
    await wrapper.setProps({ modelValue: lastDraft() });

    library.get.mockResolvedValue({
      items: [editedImage],
      groups: [],
      shortId: "my-library",
    });
    onLibraryChange();
    await flushPromises();
    expect(assets.props("portrait")).toEqual(editedImage);
    expect(description!.props("modelValue")).toEqual("我的新描述");
    expect(wrapper.emitted("update:modelValue")).toHaveLength(2);
  } finally {
    wrapper.unmount();
  }
  expect(teardown).toHaveBeenCalledOnce();
});

it("adds two different avatar files with the same basename to one profile", async () => {
  vi.mocked(stat).mockResolvedValue({ size: 1 } as Awaited<
    ReturnType<typeof stat>
  >);
  vi.mocked(readFile)
    .mockResolvedValueOnce(new Uint8Array([1]))
    .mockResolvedValueOnce(new Uint8Array([2]));
  vi.mocked(getBasename).mockResolvedValue("avatar.png");
  library.get.mockResolvedValue({
    items: [],
    groups: [],
    shortId: "my-library",
  });
  library.listen.mockResolvedValue(() => {});
  library.add
    .mockResolvedValueOnce({ entryId: "first-avatar" })
    .mockResolvedValueOnce({ entryId: "second-avatar" });
  vi.stubGlobal(
    "Image",
    class {
      decode = async () => {};
      naturalWidth = 10;
      naturalHeight = 10;
    }
  );
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = () => "blob:test";
      static revokeObjectURL = () => {};
    }
  );
  const wrapper = shallowMount(UserProfileForm, {
    props: {
      modelValue: { ...createDefaultUserProfileConfig(), id: "profile" },
      profileId: "profile",
    },
    global: { plugins: [ElementPlus], renderStubDefaultSlot: true },
  });
  try {
    const fileDraft = wrapper.getComponent(AvatarSelector).props("fileDraft")!;
    const first = await fileDraft.stage("first/avatar.png", ".png");
    const second = await fileDraft.stage("second/avatar.png", ".png");
    const owner = { kind: "profile", id: "profile" };
    expect(library.add).toHaveBeenNthCalledWith(
      1,
      owner,
      "avatar.png",
      new Uint8Array([1]),
      "头像",
      { renameOnConflict: true }
    );
    expect(library.add).toHaveBeenNthCalledWith(
      2,
      owner,
      "avatar.png",
      new Uint8Array([2]),
      "头像",
      { renameOnConflict: true }
    );
    expect(first).not.toBe(second);
    expect(invoke).toHaveBeenCalledWith(
      "save_uploaded_file",
      expect.objectContaining({ filename: first, fileData: [1] })
    );
    expect(invoke).toHaveBeenCalledWith(
      "save_uploaded_file",
      expect.objectContaining({ filename: second, fileData: [2] })
    );
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
  }
});
