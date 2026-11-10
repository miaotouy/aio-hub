// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ElSwitch,
  ElSelect,
  ElOption,
  ElInput,
  ElButton,
  ElInputNumber,
  ElAlert,
  ElTag,
  ElMessageBox,
} from "element-plus";
import Dialog from "../components/DocumentConversionSettingsDialog.vue";
import { defaultDocumentConversion } from "@/shared/runtime/asset-manager-settings";
const mock = vi.hoisted(() => ({
  call: vi.fn(),
  events: new Set<() => void>(),
  invoke: vi.fn(),
}));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mock.call },
}));
vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async (_event, callback) => {
    mock.events.add(callback);
    return () => mock.events.delete(callback);
  }),
}));
vi.mock("@/platform/native/core", () => ({ invoke: mock.invoke }));
vi.mock("@/platform/native/dialog", () => ({ open: vi.fn() }));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn(), error: vi.fn() }),
}));
let saved = defaultDocumentConversion(),
  revision: string;
const wrappers: ReturnType<typeof mount>[] = [];
function open() {
  const wrapper = mount(Dialog, {
    props: { modelValue: true },
    global: {
      components: {
        ElSwitch,
        ElSelect,
        ElOption,
        ElInput,
        ElButton,
        ElInputNumber,
        ElAlert,
        ElTag,
      },
      stubs: {
        BaseDialog: { template: '<div><slot/><slot name="footer"/></div>' },
      },
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}
const button = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper.findAll("button").find((b) => b.text() === label)!;
beforeEach(() => {
  vi.clearAllMocks();
  mock.events.clear();
  revision = "a".repeat(64);
  saved = {
    ...defaultDocumentConversion(),
    preferredProvider: "libreOffice",
    libreOfficePath: "custom-office",
  };
  mock.call.mockImplementation(async (method, payload) => {
    if (method === "assetSettings.read")
      return { config: { ...saved }, revision };
    if (method === "assetSettings.save") {
      saved = { ...payload.config };
      revision = "b".repeat(64);
      return { revision };
    }
    throw Error("unexpected " + method);
  });
  mock.invoke.mockResolvedValue([
    {
      provider: "libreOffice",
      label: "LibreOffice",
      path: "detected-office",
      requiresPath: true,
      available: true,
      version: "test",
    },
  ]);
});
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.restoreAllMocks();
});
it("keeps detection read-only, preserves a configured path and waits for explicit save acceptance before closing", async () => {
  const wrapper = open();
  await flushPromises();
  expect(wrapper.findComponent(ElInput).props("modelValue")).toBe(
    "custom-office"
  );
  expect(
    mock.call.mock.calls.filter(([m]) => m === "assetSettings.save")
  ).toHaveLength(0);
  await button(wrapper, "检测").trigger("click");
  await flushPromises();
  expect(wrapper.findComponent(ElInput).props("modelValue")).toBe(
    "custom-office"
  );
  let accept!: (v: unknown) => void;
  mock.call.mockImplementationOnce(
    (_method, payload) =>
      new Promise((done) => {
        expect(payload.config.libreOfficePath).toBe("custom-office");
        accept = (value) => {
          for (const event of mock.events) event();
          done(value);
        };
      })
  );
  await button(wrapper, "保存").trigger("click");
  await flushPromises();
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  accept({ revision: "c".repeat(64) });
  await flushPromises();
  expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
});
it("retains an uncertain save identity across notification and retries without discarding its draft", async () => {
  const wrapper = open();
  await flushPromises();
  wrapper.findComponent(ElInputNumber).vm.$emit("update:modelValue", 260);
  await flushPromises();
  const normal = mock.call.getMockImplementation()!;
  mock.call.mockImplementationOnce(async (method, payload) => {
    await normal(method, payload);
    throw Error("reply lost");
  });
  await button(wrapper, "保存").trigger("click");
  await flushPromises();
  const original = mock.call.mock.calls.find(
    ([m]) => m === "assetSettings.save"
  )![1];
  for (const event of mock.events) event();
  await flushPromises();
  expect(wrapper.findComponent(ElInputNumber).props("modelValue")).toBe(260);
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  await button(wrapper, "重试保存").trigger("click");
  await flushPromises();
  const saves = mock.call.mock.calls.filter(
    ([m]) => m === "assetSettings.save"
  );
  expect(saves[1][1]).toEqual(original);
  expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
});
it("preserves a dirty version during cross-window updates until the user confirms a reload", async () => {
  const wrapper = open();
  await flushPromises();
  wrapper.findComponent(ElInputNumber).vm.$emit("update:modelValue", 270);
  await flushPromises();
  saved = { ...saved, timeoutSeconds: 400 };
  revision = "d".repeat(64);
  for (const event of mock.events) event();
  await flushPromises();
  expect(wrapper.findComponent(ElInputNumber).props("modelValue")).toBe(270);
  mock.call.mockImplementationOnce(async (_method, payload) => {
    expect(payload.expectedRevision).toBe("a".repeat(64));
    throw Object.assign(Error("settings changed"), {
      code: "ASSET_SETTINGS_CONFLICT",
    });
  });
  await button(wrapper, "保存").trigger("click");
  await flushPromises();
  const confirm = vi
    .spyOn(ElMessageBox, "confirm")
    .mockRejectedValueOnce("cancel");
  await button(wrapper, "重新加载").trigger("click");
  await flushPromises();
  expect(wrapper.findComponent(ElInputNumber).props("modelValue")).toBe(270);
  confirm.mockImplementationOnce(async () => "confirm" as never);
  await button(wrapper, "重新加载").trigger("click");
  await flushPromises();
  expect(wrapper.findComponent(ElInputNumber).props("modelValue")).toBe(400);
});
