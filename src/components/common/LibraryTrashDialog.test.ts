// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, shallowMount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { ElButton, ElCheckbox, default as ElementPlus } from "element-plus";
import type { TrashBatch } from "@/shared/agents/library";
import LibraryTrashDialog from "./LibraryTrashDialog.vue";

const service = vi.hoisted(() => ({
  listTrash: vi.fn(),
  processTrash: vi.fn(),
}));
vi.mock("@/services/imageLibrary", () => ({
  ...service,
  addMaterial: vi.fn(),
  getLibraryCatalog: vi.fn().mockResolvedValue(null),
  listLibraryOwners: vi.fn().mockResolvedValue([]),
  listenImageLibraryChanges: vi.fn().mockResolvedValue(() => {}),
}));

it("opens the requested batch and restores only the selected item", async () => {
  const library = "profile:persona";
  const first: TrashBatch = {
    id: "latest",
    library,
    name: "档案图库",
    actor: "我",
    time: 500,
    expires: 500 + 2_592_000_000,
    items: [],
  };
  const target: TrashBatch = {
    ...first,
    id: "receipt",
    time: 200,
    items: ["衣柜", "立绘"].map((name) => ({
      id: name,
      kind: "group",
      group: { id: name, displayName: name, uid: name },
    })),
  };
  service.listTrash
    .mockResolvedValueOnce([first, target])
    .mockResolvedValueOnce([first, { ...target, items: [target.items[0]] }]);
  service.processTrash.mockResolvedValue({
    count: 1,
    remaining: 1,
    errors: [],
  });
  const wrapper = shallowMount(LibraryTrashDialog, {
    props: { library, batchId: "receipt" },
    global: {
      plugins: [ElementPlus],
      stubs: {
        BaseDialog: {
          template: '<div><slot name="content" /><slot name="footer" /></div>',
        },
      },
      renderStubDefaultSlot: true,
    },
  });
  try {
    await flushPromises();
    const checkbox = wrapper
      .findAllComponents(ElCheckbox)
      .find((control) => control.attributes("aria-label") === "选择立绘");
    expect(checkbox).toBeDefined();
    checkbox!.vm.$emit("change", true);
    await wrapper.vm.$nextTick();
    const restore = wrapper
      .findAllComponents(ElButton)
      .find((control) => control.text().trim() === "恢复 1 项");
    expect(restore).toBeDefined();
    await restore!.trigger("click");
    await flushPromises();
    expect(service.listTrash).toHaveBeenCalledWith(library);
    expect(service.processTrash).toHaveBeenCalledExactlyOnceWith(
      target,
      { itemIds: ["立绘"] },
      false
    );
    expect(wrapper.text()).toContain("衣柜");
  } finally {
    wrapper.unmount();
  }
});
