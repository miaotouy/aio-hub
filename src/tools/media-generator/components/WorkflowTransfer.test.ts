// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { h, reactive, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import ElementPlus from "element-plus";
import type { Asset } from "@/types/asset-management";
import ComfyWorkspace from "../../comfyui/ComfyWorkspace.vue";
import MediaGeneratorView from "../views/MediaGeneratorView.vue";
import WorkflowImagePicker from "./WorkflowImagePicker.vue";
import { openWorkflowApps } from "../composables/workflowImages";
import { useAttachmentManager } from "../composables/useAttachmentManager";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  warning: vi.fn(),
  init: vi.fn(),
}));
const prompt = { label: "提示词", kind: "text", initial: "original" };
const photo = { label: "原图", kind: "image", initial: "" };
const library = [
  { appId: "none", name: "文生图", inputs: [prompt] },
  { appId: "one", name: "抠图", inputs: [prompt, { ...photo, label: "人像" }] },
  {
    appId: "two",
    name: "合成",
    inputs: [photo, prompt, { ...photo, label: "背景" }],
  },
];
const image = (id: string) =>
  ({ id, type: "image", path: `${id}.png` }) as Asset;
const store = reactive({
  ...useAttachmentManager(),
  isInitialized: false,
  init: mocks.init,
});
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: {
    query: async (_: string, method: string) =>
      method === "library"
        ? library
        : [{ connectionId: "local", kind: "local", name: "本机" }],
    execute: mocks.execute,
  },
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    getAssetById: async (id: string) => image(id),
    getAssetUrl: async (asset: Asset) => asset.path,
  },
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), info: vi.fn(), warning: mocks.warning },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/platform/native/core", () => ({ invoke: vi.fn() }));
vi.mock("../composables/useGalleryPreview", () => ({
  useGalleryPreview: () => ({}),
}));
vi.mock("../composables/useAgentMediaTasks", () => ({
  useMediaTaskOverview: () => ({ allTasks: ref([]) }),
}));
vi.mock("../stores/mediaGenStore", () => ({ useMediaGenStore: () => store }));
vi.mock("@/components/common/BaseDialog.vue", () => ({
  default: {
    props: ["modelValue"],
    template: '<div v-if="modelValue"><slot /></div>',
  },
}));
vi.mock("@/components/common/DropZone.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/WallpaperAssetPicker.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../../comfyui/ComfyConnectionDialog.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("./GalleryMarks.vue", () => ({ default: { template: "<div />" } }));
vi.mock("./MediaWorkbench.vue", () => ({ default: { template: "<div />" } }));
vi.mock("./MediaTaskList.vue", () => ({ default: { template: "<div />" } }));
vi.mock("./AgentIntegrationSettings.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("./MediaSettings.vue", () => ({ default: { template: "<div />" } }));
const galleryImage = ref<Asset>();
vi.mock("./MediaGallery.vue", () => ({
  default: {
    setup: () => () =>
      galleryImage.value &&
      h(WorkflowImagePicker, {
        asset: galleryImage.value,
        onClose: () => (galleryImage.value = undefined),
      }),
  },
}));

let wrapper: VueWrapper;
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/comfyui", component: { template: "<div />" } },
    { path: "/media-generator", component: MediaGeneratorView },
  ],
});
const tab = (name: string) => wrapper.get(`[role="tab"]#tab-${name}`);
async function switchTab(name: string) {
  await tab(name).trigger("click");
  await flushPromises();
}
async function pick(id: string) {
  await switchTab("gallery");
  galleryImage.value = image(id);
  await flushPromises();
}
async function click(label: string) {
  const picker = wrapper.findComponent(WorkflowImagePicker);
  const button = (picker.exists() ? picker : wrapper)
    .findAll("button")
    .find((b) => b.text().includes(label));
  if (!button) throw Error(`找不到操作：${label}`);
  await button.trigger("click");
  await flushPromises();
}
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.execute.mockResolvedValue(["result-a", "result-b"]);
  galleryImage.value = undefined;
  store.isInitialized = false;
  store.attachments = [];
  await router.push("/comfyui");
});
async function render() {
  wrapper = mount(
    {
      template:
        '<router-view v-slot="{ Component }"><KeepAlive><component :is="Component" :key="$route.path" /></KeepAlive></router-view>',
    },
    { global: { plugins: [router, ElementPlus] } }
  );
  await flushPromises();
}
afterEach(() => wrapper.unmount());

it("从独立入口首次打开、同页切换和激活缓存都能定位工作流，普通返回保留用户选择", async () => {
  await openWorkflowApps(router);
  await render();
  expect(router.currentRoute.value.path).toBe("/media-generator");
  expect(tab("workflows").attributes("aria-selected")).toBe("true");
  await wrapper.get('input[aria-label="提示词"]').setValue("edited");
  await switchTab("gallery");
  await router.push("/comfyui");
  await router.push("/media-generator");
  await flushPromises();
  expect(tab("gallery").attributes("aria-selected")).toBe("true");
  await openWorkflowApps(router);
  await flushPromises();
  expect(tab("workflows").attributes("aria-selected")).toBe("true");
  await switchTab("workbench");
  await router.push("/comfyui");
  await openWorkflowApps(router);
  await flushPromises();
  expect(tab("workflows").attributes("aria-selected")).toBe("true");
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="提示词"]').element.value
  ).toBe("edited");
});

it("画廊按公开图片字段填图，切换标签保留同一应用的其他输入，等手动运行", async () => {
  await router.push("/media-generator");
  await render();
  await pick("first");
  expect(wrapper.findComponent(ComfyWorkspace).exists()).toBe(false);
  expect(
    wrapper.getComponent(WorkflowImagePicker).findAll("button")
  ).toHaveLength(2);
  await click("合成");
  expect(tab("gallery").attributes("aria-selected")).toBe("true");
  await click("背景");
  expect(tab("workflows").attributes("aria-selected")).toBe("true");
  expect(router.currentRoute.value.path).toBe("/media-generator");
  expect(wrapper.get('img[alt="输入图片"]').attributes("src")).toBe(
    "first.png"
  );
  await wrapper.get('input[aria-label="提示词"]').setValue("edited");
  await pick("second");
  await click("合成");
  await click("原图");
  expect(mocks.execute).not.toHaveBeenCalled();
  await click("运行应用");
  expect(mocks.execute).toHaveBeenCalledWith(
    "comfyui",
    "run",
    expect.objectContaining({
      appId: "two",
      values: ["second", "edited", "first"],
    }),
    expect.anything()
  );
});

it("单字段直达，选中结果在工作台恢复后只接收一次，再次发送去重并遵守上限", async () => {
  let finish!: () => void;
  mocks.init.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  await router.push("/media-generator");
  await render();
  await pick("first");
  await click("抠图");
  expect(tab("workflows").attributes("aria-selected")).toBe("true");
  expect(mocks.execute).not.toHaveBeenCalled();
  await click("运行应用");
  await wrapper.get('img[alt="结果 2"]').trigger("click");
  await click("用作参考图");
  expect(tab("workbench").attributes("aria-selected")).toBe("true");
  expect(store.attachments).toHaveLength(0);
  store.attachments = [image("draft")];
  store.isInitialized = true;
  finish();
  await flushPromises();
  expect(store.attachments.map((a) => a.id)).toEqual(["draft", "result-b"]);

  store.attachments = [];
  await router.push("/comfyui");
  await openWorkflowApps(router);
  await flushPromises();
  expect(store.attachments).toHaveLength(0);
  await click("用作参考图");
  expect(tab("workbench").attributes("aria-selected")).toBe("true");
  expect(store.attachments.map((a) => a.id)).toEqual(["result-b"]);
  await switchTab("workflows");
  await click("用作参考图");
  expect(store.attachments.map((a) => a.id)).toEqual(["result-b"]);
  const full = Array.from({ length: store.maxAttachmentCount }, (_, i) =>
    image(String(i))
  );
  store.attachments = full;
  await switchTab("workflows");
  await click("用作参考图");
  expect(mocks.warning).toHaveBeenCalledOnce();
  expect(store.attachments.map((a) => a.id)).toEqual(
    Array.from({ length: store.maxAttachmentCount }, (_, i) => String(i))
  );
});
