import { mount, shallowMount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { expect, it, vi } from "vitest";
import { defineComponent, h, ref, shallowRef } from "vue";
import PresetAttachmentPicker from "./PresetAttachmentPicker.vue";
import { provideAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import type { AgentAsset, ChatAgent } from "@/shared/agents/types";
import type { PresetAttachmentRef } from "@/shared/chat/types/message";

const { showImages } = vi.hoisted(() => ({ showImages: vi.fn() }));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ show: showImages }),
}));
vi.mock("../../utils/agentAssetUtils", () => ({
  buildAgentAssetUrlSync: (asset: AgentAsset, owner: { id: string }) =>
    `asset://${owner.id}/${asset.path}`,
}));

it("uses the staged URL for attachment previews and follows the restored asset list", async () => {
  const staged = {
    id: "rain",
    path: "stage/rain.png",
    filename: "rain.png",
    type: "image",
  } as const;
  const saved = {
    id: "sky",
    path: "assets/sky.png",
    filename: "sky.png",
    type: "image",
  } as const;
  const wrapper = shallowMount(PresetAttachmentPicker, {
    props: {
      agentId: "agent",
      modelValue: [{ assetId: "rain" }, { assetId: "sky" }],
      availableAssets: [staged, saved],
    },
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-asset-draft": shallowRef({
          preview: (path: string) =>
            path === staged.path ? "blob:rain" : undefined,
        }),
      },
    },
  });
  try {
    expect(
      wrapper.findAll("img").map((image) => image.attributes("src"))
    ).toEqual(["blob:rain", "asset://agent/assets/sky.png"]);
    await wrapper.get(".attachment-thumbnail").trigger("click");
    expect(showImages).toHaveBeenLastCalledWith(
      ["blob:rain", "asset://agent/assets/sky.png"],
      0
    );
    await wrapper.setProps({ availableAssets: [saved] });
    await wrapper.get(".attachment-thumbnail").trigger("click");
    expect(showImages).toHaveBeenLastCalledWith(
      ["asset://agent/assets/sky.png"],
      0
    );
  } finally {
    wrapper.unmount();
  }
});

it("selects by full identity, filters shared groups, and replaces a deleted binding explicitly", async () => {
  const local: AgentAsset = {
    id: "开心",
    entryId: "own-entry",
    filename: "own.png",
    path: "own.png",
    type: "image",
  };
  const shared: AgentAsset = {
    ...local,
    entryId: "shared-entry",
    group: "expressions",
    filename: "shared.png",
    path: "shared.png",
  };
  const viewer = ref({
    id: "local",
    name: "viewer-handle",
    displayName: "小雪",
    shortId: "a1234567",
    assets: [local],
    assetLibraries: [{ agentId: "shared", groupIds: ["expressions"] }],
  } as ChatAgent);
  const library = ref({
    id: "shared",
    name: "library-handle",
    displayName: "小雪",
    shortId: "b1234567",
    assets: [
      shared,
      { ...shared, id: "私有", entryId: "private-entry", group: "private" },
    ],
    assetGroups: [
      { id: "expressions", displayName: "表情" },
      { id: "private", displayName: "私有" },
    ],
  } as ChatAgent);
  const selected = ref<PresetAttachmentRef[]>([]);
  const wrapper = mount(
    defineComponent({
      setup() {
        provideAgentAssetContext(
          () => viewer.value,
          () => [library.value]
        );
        return () =>
          h(PresetAttachmentPicker, {
            availableAssets: [],
            modelValue: selected.value,
            "onUpdate:modelValue": (references) => {
              selected.value = references;
            },
          });
      },
    }),
    {
      global: {
        plugins: [ElementPlus],
        stubs: {
          ElPopover: {
            template: "<div><slot name='reference' /><slot /></div>",
          },
          VideoViewer: true,
        },
      },
    }
  );
  try {
    const choose = (filename: string) =>
      wrapper
        .findAll("button.asset-selector-item")
        .find((button) => button.text().includes(filename))!;
    expect(wrapper.findAll("button.asset-selector-item")).toHaveLength(2);
    expect(wrapper.text()).toContain("小雪 · b1234567 / 表情");
    await choose("shared.png").trigger("click");
    expect(selected.value).toEqual([
      {
        assetId: "开心",
        binding: {
          agentId: "shared",
          entryId: "shared-entry",
          shortId: "b1234567",
          name: "小雪",
        },
      },
    ]);
    expect(wrapper.get(".attachment-thumbnail img").attributes("src")).toBe(
      "asset://shared/shared.png"
    );

    library.value.assets = [{ ...shared, id: "改名" }];
    await wrapper.vm.$nextTick();
    expect(wrapper.get(".attachment-name").text()).toBe("改名");
    library.value.assets = [
      { ...shared, entryId: "new-entry", filename: "new.png", path: "new.png" },
    ];
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".attachment-thumbnail").exists()).toBe(false);
    const attachment = wrapper.get(".attachment-item");
    await attachment
      .findAll("button")
      .find((button) => button.text() === "重选")!
      .trigger("click");
    await choose("new.png").trigger("click");
    expect(selected.value.map(({ binding }) => binding?.entryId)).toEqual([
      "new-entry",
    ]);

    await wrapper.get('input[type="radio"][value="relative"]').setValue(true);
    expect(wrapper.findAll("button.asset-selector-item")).toHaveLength(1);
    await choose("own.png").trigger("click");
    expect(selected.value[1]).toEqual({ assetId: "开心" });
  } finally {
    wrapper.unmount();
  }
});
