// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import type { ComfyPublication } from "@/shared/runtime/comfyui";
import ComfyPublishDialog from "../ComfyPublishDialog.vue";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
  query: vi.fn(),
  execute: vi.fn(),
}));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn(), success: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/components/common/BaseDialog.vue", () => ({
  default: {
    props: ["modelValue"],
    template: '<div v-if="modelValue"><slot/><slot name="footer"/></div>',
  },
}));
const source = {
  connectionId: "studio",
  editorUrl: "https://studio.test/editor/",
  content: "first",
};
const preview = {
  connectionName: "Studio",
  apiBaseUrl: "https://studio.test/api",
  inputs: ["图片"],
  outputs: ["SaveImage"],
};
afterEach(() => vi.resetAllMocks());

it("取消的预览和另一编辑器的发布不能覆盖用户正在确认的画布和目标", async () => {
  let receive!: (event: { payload: ComfyPublication }) => void;
  mocks.listen.mockImplementation(async (_name, handler) => {
    receive = handler;
    return vi.fn();
  });
  const wrapper = mount(ComfyPublishDialog, {
    global: { plugins: [ElementPlus] },
  });
  const click = async (label: string) => {
    await wrapper
      .findAll("button")
      .find((b) => b.text() === label)!
      .trigger("click");
    await flushPromises();
  };
  let resolve!: (value: typeof preview) => void;
  const slow = new Promise<typeof preview>((r) => {
    resolve = r;
  });
  mocks.query.mockReturnValueOnce(slow).mockResolvedValueOnce(preview);
  receive({ payload: source });
  await flushPromises();
  await click("取消");
  const current = { ...source, content: "second" };
  receive({ payload: current });
  await flushPromises();
  await wrapper.get("input").setValue("新应用");
  receive({ payload: { ...source, content: "third" } });
  resolve({ ...preview, apiBaseUrl: "https://old.test" });
  await flushPromises();
  expect(mocks.execute).not.toHaveBeenCalled();
  mocks.execute.mockResolvedValueOnce({ appId: "published", name: "新应用" });
  await click("确认发布");
  expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
    "comfyui",
    "publish",
    { ...current, name: "新应用", confirmedApiBaseUrl: preview.apiBaseUrl },
    undefined
  );
  wrapper.unmount();
});
