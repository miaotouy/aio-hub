// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, shallowMount, type VueWrapper } from "@vue/test-utils";
import { ref } from "vue";
import ElementPlus, { ElMessageBox } from "element-plus";
import type { Asset } from "@/types/asset-management";
import MediaGallery from "./MediaGallery.vue";

const mocks = vi.hoisted(() => ({
  resize: () => {},
  search: vi.fn(),
  getAsset: vi.fn(),
  showImage: vi.fn(),
  writeText: vi.fn(),
  writeImage: vi.fn(),
  save: vi.fn(),
  copyFile: vi.fn(),
  restoreInput: vi.fn(),
  addImage: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("../stores/mediaGenStore", () => ({
  useMediaGenStore: () => ({ tasks: [], maxAttachmentCount: 4 }),
}));
vi.mock("../composables/useMediaGenRestoreInput", () => ({
  useMediaGenRestoreInput: () => mocks.restoreInput,
}));
vi.mock("../composables/useMediaGenReferenceInput", () => ({
  useMediaGenReferenceInput: () => ({ addImage: mocks.addImage }),
}));
vi.mock("@/platform", () => ({ writeClipboardText: mocks.writeText }));
vi.mock("@/platform/native/clipboard", () => ({
  writeImage: mocks.writeImage,
}));
vi.mock("@/platform/native/dialog", () => ({ save: mocks.save }));
vi.mock("@/platform/native/fs", () => ({
  copyFile: mocks.copyFile,
  readTextFile: vi.fn(),
}));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    success: vi.fn(),
    info: mocks.info,
    warning: vi.fn(),
  },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));
vi.mock("./MediaResultMoreMenu.vue", () => ({
  default: { props: ["assets", "prompt", "references"], template: "<div />" },
}));
vi.mock("@vueuse/core", () => ({
  useResizeObserver: (_target: unknown, callback: () => void) => {
    mocks.resize = callback;
  },
}));
vi.mock("@/composables/useAssetManager", () => ({
  useAssetManager: () => manager,
}));
vi.mock("@/services/backend-assets-client", () => ({
  invokeAsset: mocks.getAsset,
}));
vi.mock("@/platform/native/core", () => ({ invoke: mocks.search }));
vi.mock("@/platform/native/events", () => ({ listen: async () => () => {} }));
vi.mock("@/components/common/WallpaperAssetMenu.vue", () => ({ default: {} }));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ show: mocks.showImage }),
}));
vi.mock("@/composables/useVideoViewer", () => ({
  useVideoViewer: () => ({ previewVideo: vi.fn() }),
}));
vi.mock("@/composables/useAudioViewer", () => ({
  useAudioViewer: () => ({ previewAudio: vi.fn() }),
}));
vi.mock("../composables/useGenerationInfoViewer", () => ({
  useGenerationInfoViewer: () => ({ show: mocks.info }),
}));

const makeAsset = (id: number) =>
  ({
    id: String(id),
    type: "image",
    name: `image-${id}`,
    path: `images/${id}.png`,
    thumbnailPath: id === 0 ? undefined : `thumbs/${id}.jpg`,
    metadata: {},
  }) as Asset;
let viewportHeight = 1000;
let resultCount = 65;
const manager = {
  assets: ref<Asset[]>([]),
  isLoading: ref(false),
  isAppending: ref(false),
  currentPage: ref(1),
  hasMore: ref(false),
  totalItems: ref(0),
  loadAssetsPaginated: vi.fn(),
  getAssetUrl: async (asset: Asset, thumbnail = false) =>
    (thumbnail && asset.thumbnailPath) || `${asset.id}.png`,
  getAssetBasePath: vi.fn(),
  removeSourceFromAsset: vi.fn(),
};
let wrapper: VueWrapper | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(ElMessageBox, "confirm").mockImplementation(mocks.confirm);
  manager.getAssetBasePath.mockResolvedValue("assets");
  mocks.addImage.mockReturnValue("added");
  mocks.save.mockResolvedValue(null);
  viewportHeight = 1000;
  resultCount = 65;
  manager.assets.value = [];
  manager.currentPage.value = 1;
  manager.hasMore.value = false;
  manager.totalItems.value = 0;
  manager.isLoading.value = false;
  manager.isAppending.value = false;
  manager.loadAssetsPaginated.mockImplementation(
    async ({ page, pageSize }, append) => {
      const loading = append ? manager.isAppending : manager.isLoading;
      loading.value = true;
      await Promise.resolve();
      const items = Array.from({ length: resultCount }, (_, index) =>
        makeAsset(index)
      ).slice((page - 1) * pageSize, page * pageSize);
      manager.assets.value = append
        ? [...manager.assets.value, ...items]
        : items;
      manager.currentPage.value = page;
      manager.hasMore.value = page * pageSize < resultCount;
      manager.totalItems.value = resultCount;
      loading.value = false;
    }
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("gallery-grid") ? viewportHeight : 0;
    }
  );
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("gallery-grid")
        ? Math.max(
            viewportHeight,
            Math.ceil(manager.assets.value.length / 5) * 200
          )
        : 0;
    }
  );
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.restoreAllMocks();
});

async function openGallery() {
  wrapper = shallowMount(MediaGallery, {
    global: { plugins: [ElementPlus], renderStubDefaultSlot: true },
  });
  await flushPromises();
  return wrapper;
}

describe("media gallery pagination", () => {
  it("fills a tall viewport, shows the full count, then continues on downward scroll", async () => {
    const gallery = await openGallery();
    expect(gallery.findAll(".gallery-item")).toHaveLength(40);
    expect(gallery.get(".stats").text()).toContain("65");
    expect(manager.loadAssetsPaginated).toHaveBeenCalledTimes(2);
    const grid = gallery.get(".gallery-grid");
    // There is still more than a row left before the bottom.
    grid.element.scrollTop = 250;
    await grid.trigger("scroll");
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(60);
    expect(manager.loadAssetsPaginated).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 3 }),
      true
    );
  });

  it("waits for a visible grid, refills after resizing, and stops at the last page", async () => {
    viewportHeight = 0;
    const gallery = await openGallery();
    expect(gallery.findAll(".gallery-item")).toHaveLength(20);
    expect(manager.loadAssetsPaginated).toHaveBeenCalledTimes(1);
    viewportHeight = 1000;
    mocks.resize();
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(40);
    viewportHeight = 4000;
    mocks.resize();
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(65);
    expect(manager.loadAssetsPaginated).toHaveBeenCalledTimes(4);
  });

  it("updates the count when switching between search and the paginated gallery", async () => {
    const gallery = await openGallery();
    mocks.search.mockResolvedValue([{ asset_id: "100" }]);
    mocks.getAsset.mockResolvedValue(makeAsset(100));
    gallery
      .getComponent({ name: "ElInput" })
      .vm.$emit("update:modelValue", "example");
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(1);
    expect(manager.totalItems.value).toBe(1);
    gallery.getComponent({ name: "ElInput" }).vm.$emit("update:modelValue", "");
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(40);
    expect(manager.totalItems.value).toBe(65);
  });
});

describe("media gallery operations", () => {
  it("opens the clicked image in the loaded image collection and isolates copy actions", async () => {
    resultCount = 3;
    const gallery = await openGallery();
    const cards = gallery.findAll(".gallery-item");
    expect(cards[0].get("img").attributes("src")).toBe("0.png");
    expect(cards[1].get("img").attributes("src")).toBe("thumbs/1.jpg");
    await cards[2].get("img").trigger("error");
    expect(cards[2].get("img").attributes("src")).toBe("2.png");
    await cards[1].get(".preview-trigger").trigger("click");
    expect(mocks.showImage).toHaveBeenCalledWith(
      ["0.png", "1.png", "2.png"],
      1
    );
    mocks.showImage.mockClear();
    await cards[1].getComponent('[aria-label="复制结果"]').trigger("click");
    await flushPromises();
    expect(mocks.writeImage).toHaveBeenCalledWith("assets/images/1.png");
    expect(mocks.showImage).not.toHaveBeenCalled();
  });

  it("uses saved generation data for prompt, parameters and Chat references after task removal", async () => {
    resultCount = 1;
    const gallery = await openGallery();
    const reference = { ...makeAsset(99), path: "ref.png" };
    const data = {
      prompt: "原始提示词",
      revisedPrompt: "优化提示词",
      genType: "music",
      modelId: "music-model",
      seed: 42,
      params: { profileId: "profile", inputAttachments: [reference] },
    };
    manager.assets.value[0].metadata = {
      generation: data,
    } as Asset["metadata"];
    await flushPromises();
    const card = gallery.get(".gallery-item");
    await card.getComponent('[aria-label="复制提示词"]').trigger("click");
    expect(mocks.writeText).toHaveBeenCalledWith("原始提示词");
    await card.getComponent('[aria-label="重新生成"]').trigger("click");
    expect(mocks.restoreInput).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "原始提示词",
        modelId: "music-model",
        profileId: "profile",
        params: expect.objectContaining({
          seed: 42,
          inputAttachments: [reference],
        }),
      }),
      "music"
    );
    expect(gallery.emitted("edit-input")).toHaveLength(1);
    const menu = card.getComponent({ name: "MediaResultMoreMenu" });
    expect(menu.props("references")).toEqual([reference]);
    expect(menu.props("assets")).toEqual([manager.assets.value[0]]);
  });

  it("returns to the workbench only when reference input accepts the image", async () => {
    resultCount = 1;
    const gallery = await openGallery();
    const button = gallery.getComponent('[aria-label="添加到参考图"]');
    mocks.addImage.mockReturnValue("full");
    await button.trigger("click");
    expect(gallery.emitted("edit-input")).toBeUndefined();
    mocks.addImage.mockReturnValue("added");
    await button.trigger("click");
    expect(mocks.addImage).toHaveBeenCalledWith(manager.assets.value[0]);
    expect(gallery.emitted("edit-input")).toHaveLength(1);
  });

  it("copies a saved file only after a target is selected", async () => {
    resultCount = 1;
    const gallery = await openGallery();
    const menu = gallery.getComponent({ name: "MediaResultMoreMenu" });
    menu.vm.$emit("download");
    await flushPromises();
    expect(mocks.copyFile).not.toHaveBeenCalled();
    mocks.save.mockResolvedValue("export/image.png");
    menu.vm.$emit("download");
    await flushPromises();
    expect(mocks.copyFile).toHaveBeenCalledWith(
      "assets/images/0.png",
      "export/image.png"
    );
  });
  it("removes the gallery source only after confirmation and refreshes shared assets", async () => {
    resultCount = 1;
    const gallery = await openGallery();
    const remove = gallery.getComponent('[aria-label="从画廊移除"]');
    mocks.confirm.mockRejectedValueOnce("cancel");
    await remove.trigger("click");
    await flushPromises();
    expect(manager.removeSourceFromAsset).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce("confirm");
    const loads = manager.loadAssetsPaginated.mock.calls.length;
    await remove.trigger("click");
    await flushPromises();
    expect(manager.removeSourceFromAsset).toHaveBeenCalledExactlyOnceWith(
      "0",
      "media-generator"
    );
    expect(manager.loadAssetsPaginated.mock.calls.length).toBe(loads + 1);
  });
});
