// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import {
  ElInput,
  ElButton,
  ElForm,
  ElFormItem,
  ElAlert,
  ElMessageBox,
} from "element-plus";
const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  events: new Set<() => void>(),
}));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mocks.call },
}));
vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async (_event, cb) => {
    mocks.events.add(cb);
    return () => mocks.events.delete(cb);
  }),
}));
vi.mock("../../../services/agentAssetDescriptionService", () => ({
  getAssetDescriptionBindings: vi.fn(async () => []),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn(), error: vi.fn() }),
}));
import Dialog from "../AgentAssetDescriptionSettingsDialog.vue";
let saved = { prompt: "已保存" },
  revision: string;
const wrappers: ReturnType<typeof mount>[] = [];
const open = () => {
  const wrapper = mount(Dialog, {
    props: { modelValue: true },
    global: {
      components: { ElInput, ElButton, ElForm, ElFormItem, ElAlert },
      stubs: {
        BaseDialog: { template: '<div><slot/><slot name="footer"/></div>' },
      },
    },
  });
  wrappers.push(wrapper);
  return wrapper;
};
const button = (w: ReturnType<typeof mount>, label: string) =>
  w.findAll("button").find((b) => b.text() === label)!;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.events.clear();
  saved = { prompt: "已保存" };
  revision = "a".repeat(64);
  mocks.call.mockImplementation(async (method, payload) => {
    if (method === "assetDescriptionSettings.read")
      return { config: { ...saved }, revision };
    if (method === "assetDescriptionSettings.save") {
      saved = { ...payload.config };
      revision = "b".repeat(64);
      return { revision };
    }
    throw Error(method);
  });
});
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.restoreAllMocks();
});
it("preserves an uncertain save identity and draft until explicit retry is acknowledged", async () => {
  const wrapper = open();
  await flushPromises();
  await wrapper.find("textarea").setValue("当前草稿");
  let dropped = true;
  const normal = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (method, payload) => {
    const result = await normal(method, payload);
    if (method === "assetDescriptionSettings.save" && dropped) {
      dropped = false;
      throw Error("保存回执丢失");
    }
    return result;
  });
  await button(wrapper, "保存").trigger("click");
  await flushPromises();
  expect(wrapper.find("textarea").element.value).toBe("当前草稿");
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  await button(wrapper, "重试保存").trigger("click");
  await flushPromises();
  const commands = mocks.call.mock.calls.filter(
    ([method]) => method === "assetDescriptionSettings.save"
  );
  expect(commands[0][1]).toEqual(commands[1][1]);
  expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
});
it("retains a stale window draft on invalidation and reloads only after confirmation", async () => {
  const wrapper = open();
  await flushPromises();
  await wrapper.find("textarea").setValue("本地草稿");
  saved = { prompt: "另一窗口" };
  revision = "c".repeat(64);
  mocks.events.forEach((cb) => cb());
  await flushPromises();
  expect(wrapper.find("textarea").element.value).toBe("本地草稿");
  const normal = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (method, payload) => {
    if (method === "assetDescriptionSettings.save")
      throw Error("其他窗口已更新");
    return normal(method, payload);
  });
  await button(wrapper, "保存").trigger("click");
  await flushPromises();
  vi.spyOn(ElMessageBox, "confirm").mockImplementation(
    async () => "confirm" as never
  );
  await button(wrapper, "重新加载").trigger("click");
  await flushPromises();
  expect(ElMessageBox.confirm).toHaveBeenCalled();
  expect(wrapper.find("textarea").element.value).toBe("另一窗口");
});
it("closes after accepted save when its own invalidation refresh overlaps the reply", async () => {
  const normal = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (method, payload) => {
    const result = await normal(method, payload);
    if (method === "assetDescriptionSettings.save")
      mocks.events.forEach((cb) => cb());
    return result;
  });
  const wrapper = open();
  await flushPromises();
  await wrapper.find("textarea").setValue("新提示");
  await button(wrapper, "保存").trigger("click");
  await flushPromises();
  expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
});
