import { shallowMount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { expect, it, vi } from "vitest";
import { shallowRef } from "vue";
import PresetAttachmentPicker from "./PresetAttachmentPicker.vue";

const { showImages } = vi.hoisted(() => ({ showImages: vi.fn() }));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ show: showImages }),
}));
vi.mock("../../utils/agentAssetUtils", () => ({
  convertAgentAssetToUrl: (_agent: string, path: string) => `asset://${path}`,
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
    ).toEqual(["blob:rain", "asset://assets/sky.png"]);
    await wrapper.get(".attachment-thumbnail").trigger("click");
    expect(showImages).toHaveBeenLastCalledWith(
      ["blob:rain", "asset://assets/sky.png"],
      0
    );
    await wrapper.setProps({ availableAssets: [saved] });
    await wrapper.get(".attachment-thumbnail").trigger("click");
    expect(showImages).toHaveBeenLastCalledWith(["asset://assets/sky.png"], 0);
  } finally {
    wrapper.unmount();
  }
});
