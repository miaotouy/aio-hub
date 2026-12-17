// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { ComfyImageRequest } from "@/shared/runtime/comfyui";
import ComfyEditorImageDialog from "../ComfyEditorImageDialog.vue";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  invoke: vi.fn(),
  query: vi.fn(),
  execute: vi.fn(),
}));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("@/platform/native/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetUrl: async () => "preview" },
}));
vi.mock("@/components/common/BaseDialog.vue", () => ({
  default: {
    props: ["modelValue"],
    template: '<div v-if="modelValue"><slot/><slot name="footer"/></div>',
  },
}));
vi.mock("@/components/common/WallpaperAssetPicker.vue", () => ({
  default: {
    template: `<button @click="$emit('pick', {id:'selected',name:'test.png'}); $emit('update:modelValue', false)"/>`,
  },
}));

it("远程选图取消或原节点失效时停止发送，确认只上传给发起请求的编辑器", async () => {
  let receive!: (event: { payload: ComfyImageRequest }) => void;
  mocks.listen.mockImplementation(async (_, handler) => {
    receive = handler;
    return vi.fn();
  });
  const source = {
    connectionId: "studio",
    editorUrl: "https://studio.test/editor/",
  };
  const apiBaseUrl = "https://studio.test/api";
  mocks.query.mockResolvedValue([{ ...source, kind: "lan", apiBaseUrl }]);
  mocks.invoke.mockResolvedValue(true);
  mocks.execute.mockResolvedValue("aiohub/input.png");
  const wrapper = mount(ComfyEditorImageDialog, {
    global: { stubs: { ElButton: { template: "<button><slot/></button>" } } },
  });
  const select = async (requestId: string) => {
    receive({ payload: { ...source, requestId } });
    await flushPromises();
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(mocks.execute).not.toHaveBeenCalled();
    return wrapper.findAll("button");
  };
  try {
    const [cancel] = await select("cancelled");
    await cancel.trigger("click");
    expect(mocks.invoke).toHaveBeenCalledWith("comfy_editor_image", {
      ...source,
      requestId: "cancelled",
      filename: "",
    });
    const [, stale] = await select("stale");
    mocks.invoke.mockResolvedValueOnce(false);
    await stale.trigger("click");
    await flushPromises();
    const [, send] = await select("current");
    receive({
      payload: {
        connectionId: "other",
        editorUrl: "https://other.test/",
        requestId: "other",
      },
    });
    await send.trigger("click");
    await flushPromises();
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
      "comfyui",
      "uploadEditorImage",
      {
        ...source,
        confirmedApiBaseUrl: apiBaseUrl,
        assetId: "selected",
      },
      undefined
    );
    expect(mocks.invoke).toHaveBeenLastCalledWith("comfy_editor_image", {
      ...source,
      requestId: "current",
      filename: "aiohub/input.png",
    });
  } finally {
    wrapper.unmount();
  }
});
