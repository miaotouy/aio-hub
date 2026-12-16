// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { reactive, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import ElementPlus from "element-plus";
import type { Asset } from "@/types/asset-management";
import ComfyWorkspace from "../../comfyui/ComfyWorkspace.vue";
import MediaGeneratorView from "../views/MediaGeneratorView.vue";
import WorkflowImagePicker from "./WorkflowImagePicker.vue";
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
vi.mock("@/platform/native/opener", () => ({ openUrl: vi.fn() }));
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
vi.mock("./MediaGallery.vue", () => ({ default: { template: "<div />" } }));

let wrapper: VueWrapper;
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    {
      path: "/pick/:id",
      component: WorkflowImagePicker,
      props: (route) => ({ asset: image(String(route.params.id)) }),
    },
    { path: "/comfyui", component: ComfyWorkspace },
    { path: "/media-generator", component: MediaGeneratorView },
  ],
});
async function click(label: string) {
  const button = wrapper
    .findAll("button")
    .find((b) => b.text().includes(label));
  if (!button) throw Error(`找不到操作：${label}`);
  await button.trigger("click");
  await flushPromises();
}
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.execute.mockResolvedValue(["result-a", "result-b"]);
  store.isInitialized = false;
  store.attachments = [];
  await router.push("/pick/first");
  wrapper = mount(
    {
      template:
        '<router-view v-slot="{ Component }"><KeepAlive><component :is="Component" :key="$route.path" /></KeepAlive></router-view>',
    },
    { global: { plugins: [router, ElementPlus] } }
  );
  await flushPromises();
});
afterEach(() => wrapper.unmount());

it("按公开图片字段的原始位置填图，返回缓存应用时保留已编辑参数，等手动运行", async () => {
  expect(wrapper.findAll("button")).toHaveLength(2);
  await click("合成");
  expect(router.currentRoute.value.path).toBe("/pick/first");
  await click("背景");
  expect(wrapper.get('img[alt="输入图片"]').attributes("src")).toBe(
    "first.png"
  );
  await wrapper.get('input[aria-label="提示词"]').setValue("edited");
  await router.push("/pick/second");
  await flushPromises();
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

it("单字段直达；当前产物在会话恢复后加入参考图，缓存返回时去重并遵守上限", async () => {
  await click("抠图");
  expect(router.currentRoute.value.path).toBe("/comfyui");
  expect(mocks.execute).not.toHaveBeenCalled();
  await click("运行应用");
  await wrapper.get('img[alt="结果 2"]').trigger("click");
  let finish!: () => void;
  mocks.init.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  await click("用作参考图");
  expect(router.currentRoute.value.path).toBe("/media-generator");
  store.attachments = [image("draft")];
  store.isInitialized = true;
  finish();
  await flushPromises();
  expect(store.attachments.map((a) => a.id)).toEqual(["draft", "result-b"]);

  const tabs = wrapper.findAll('[role="tab"]');
  await tabs[1].trigger("click");
  await router.push("/comfyui");
  await click("用作参考图");
  expect(wrapper.get('[role="tab"][aria-selected="true"]').element).toBe(
    tabs[0].element
  );
  expect(store.attachments).toHaveLength(2);
  const full = Array.from({ length: store.maxAttachmentCount }, (_, i) =>
    image(String(i))
  );
  store.attachments = full;
  await router.push("/comfyui");
  await click("用作参考图");
  expect(mocks.warning).toHaveBeenCalledOnce();
  expect(store.attachments.map((a) => a.id)).toEqual(
    Array.from({ length: store.maxAttachmentCount }, (_, i) => String(i))
  );
});
