// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, shallowMount, type VueWrapper } from "@vue/test-utils";
import { ref } from "vue";
import ElementPlus, { ElMessageBox } from "element-plus";
import type {
  Asset,
  GalleryAsset,
  GalleryQuery,
} from "@/types/asset-management";
import GalleryMarks from "./GalleryMarks.vue";
import MediaGallery from "./MediaGallery.vue";

const mocks = vi.hoisted(() => ({
  resize: () => {},
  list: vi.fn(),
  removeSource: vi.fn(),
  previewCleanup: vi.fn(),
  commitCleanup: vi.fn(),
  setFavorite: vi.fn(),
  setDiscarded: vi.fn(),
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
  galleryAssets: mocks,
}));
vi.mock("@/platform/native/core", () => ({ invoke: vi.fn() }));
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
    origins: [
      { sourceModule: "media-generator", type: "generated", source: "" },
    ],
    matchedSources: ["media-generator"],
  }) as GalleryAsset;
let viewportHeight = 1000;
let resultCount = 65;
const manager = {
  assets: ref<GalleryAsset[]>([]),
  getAssetUrl: async (asset: Asset, thumbnail = false) =>
    (thumbnail && asset.thumbnailPath) || `${asset.id}.png`,
  getAssetBasePath: vi.fn(),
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
  mocks.list.mockImplementation(async ({ page, pageSize }: GalleryQuery) => {
    const items = Array.from({ length: resultCount }, (_, index) =>
      makeAsset(index)
    ).slice((page - 1) * pageSize, page * pageSize);
    manager.assets.value =
      page === 1 ? items : [...manager.assets.value, ...items];
    return {
      items,
      page,
      totalItems: resultCount,
      hasMore: page * pageSize < resultCount,
      totalPages: Math.ceil(resultCount / pageSize),
    };
  });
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
    global: {
      plugins: [ElementPlus],
      renderStubDefaultSlot: true,
      stubs: {
        ElDropdown: {
          name: "ElDropdown",
          template: '<div><slot name="dropdown" /></div>',
        },
      },
    },
  });
  await flushPromises();
  return wrapper;
}

describe("media gallery pagination", () => {
  it("fills a tall viewport, shows the full count, then continues on downward scroll", async () => {
    const gallery = await openGallery();
    expect(gallery.findAll(".gallery-item")).toHaveLength(40);
    expect(gallery.get(".stats").text()).toContain("65");
    expect(mocks.list).toHaveBeenCalledTimes(2);
    const grid = gallery.get(".gallery-grid");
    // There is still more than a row left before the bottom.
    grid.element.scrollTop = 250;
    await grid.trigger("scroll");
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(60);
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 3 })
    );
  });

  it("waits for a visible grid, refills after resizing, and stops at the last page", async () => {
    viewportHeight = 0;
    const gallery = await openGallery();
    expect(gallery.findAll(".gallery-item")).toHaveLength(20);
    expect(mocks.list).toHaveBeenCalledTimes(1);
    viewportHeight = 1000;
    mocks.resize();
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(40);
    viewportHeight = 4000;
    mocks.resize();
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(65);
    expect(mocks.list).toHaveBeenCalledTimes(4);
  });

  it("keeps source, view and keyword on subsequent search pages and resets when cleared", async () => {
    resultCount = 1;
    const gallery = await openGallery();
    const filters = gallery.getComponent({ name: "GalleryFilters" });
    filters.vm.$emit("update:view", "favorites");
    filters.vm.$emit("update:source", "comfyui");
    gallery
      .getComponent({ name: "ElInput" })
      .vm.$emit("update:modelValue", "rain");
    resultCount = 26;
    viewportHeight = 1200;
    await flushPromises();
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "favorites",
        sourceModule: "comfyui",
        searchQuery: "rain",
        page: 2,
      })
    );
    expect(gallery.findAll(".gallery-item")).toHaveLength(26);
    expect(gallery.get(".stats").text()).toContain("26");
    viewportHeight = 1000;
    resultCount = 2;
    gallery.getComponent({ name: "ElInput" }).vm.$emit("update:modelValue", "");
    await flushPromises();
    expect(gallery.findAll(".gallery-item")).toHaveLength(2);
    expect(gallery.get(".stats").text()).toContain("2");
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
    cards[1].getComponent({ name: "MediaResultMoreMenu" }).vm.$emit("collect");
    expect(gallery.emitted("collect")).toEqual([["1"]]);
    expect(mocks.showImage).toHaveBeenCalledWith(
      ["0.png", "1.png", "2.png"],
      1,
      { galleryItems: [{ assetId: "0" }, { assetId: "1" }, { assetId: "2" }] }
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
  it("shares favorites across views and requires confirmation before releasing the last copy", async () => {
    const asset = makeAsset(14);
    wrapper = shallowMount(GalleryMarks, {
      props: { assetId: asset.id, current: asset },
    });
    const viewer = shallowMount(GalleryMarks, {
      props: { assetId: asset.id, source: "media-generator" },
    });
    const favorite = { ...asset, origins: [], favoritedAt: "2026-12-16" };
    try {
      mocks.setFavorite.mockResolvedValueOnce({
        asset: favorite,
        requiresConfirmation: false,
      });
      await wrapper.get("button[aria-pressed]").trigger("click");
      await flushPromises();
      expect(mocks.setFavorite).toHaveBeenCalledWith(asset.id, true, undefined);
      expect(
        viewer.get("button[aria-pressed]").attributes("aria-pressed")
      ).toBe("true");
      mocks.setFavorite.mockResolvedValue({
        asset: favorite,
        requiresConfirmation: true,
      });
      mocks.confirm.mockRejectedValueOnce("cancel");
      await viewer.get("button[aria-pressed]").trigger("click");
      await flushPromises();
      expect(mocks.setFavorite).toHaveBeenCalledTimes(2);
      mocks.confirm.mockResolvedValueOnce("confirm");
      mocks.setFavorite
        .mockResolvedValueOnce({ asset: favorite, requiresConfirmation: true })
        .mockResolvedValueOnce({ asset: null, requiresConfirmation: false });
      await viewer.get("button[aria-pressed]").trigger("click");
      await flushPromises();
      expect(mocks.setFavorite).toHaveBeenLastCalledWith(
        asset.id,
        false,
        undefined,
        true
      );
      expect(wrapper.find("button").exists()).toBe(false);
    } finally {
      viewer.unmount();
    }
  });
  it("removes only the chosen generated source after confirmation", async () => {
    const asset = {
      ...makeAsset(7),
      matchedSources: ["media-generator", "comfyui"],
    };
    mocks.list.mockResolvedValueOnce({
      items: [asset],
      totalItems: 1,
      hasMore: false,
      page: 1,
    });
    const gallery = await openGallery();
    const remove = gallery.findAllComponents({ name: "ElDropdownItem" })[1];
    mocks.confirm.mockRejectedValueOnce("cancel");
    await remove.trigger("click");
    await flushPromises();
    expect(mocks.removeSource).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce("confirm");
    mocks.removeSource.mockResolvedValueOnce(makeAsset(7));
    await remove.trigger("click");
    await flushPromises();
    expect(mocks.removeSource).toHaveBeenCalledExactlyOnceWith("7", "comfyui");
  });
  it("previews the entire filtered discard list and only commits the confirmed targets", async () => {
    resultCount = 1;
    const gallery = await openGallery();
    const filters = gallery.getComponent({ name: "GalleryFilters" });
    filters.vm.$emit("update:view", "discarded");
    filters.vm.$emit("update:source", "comfyui");
    await flushPromises();
    const targets = [
      { assetId: "55", sourceModule: "comfyui", discardedAt: "2026-12-15" },
    ];
    mocks.previewCleanup.mockResolvedValue({
      sourceCount: 1,
      fileCount: 0,
      targets,
    });
    mocks.commitCleanup.mockResolvedValueOnce({ sourceCount: 1, fileCount: 0 });
    const cleanup = gallery.getComponent('[aria-label="清理弃用"]');
    mocks.confirm.mockRejectedValueOnce("cancel");
    await cleanup.trigger("click");
    await flushPromises();
    expect(mocks.commitCleanup).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce("confirm");
    await cleanup.trigger("click");
    await flushPromises();
    expect(mocks.previewCleanup).toHaveBeenCalledWith({
      sourceModule: "comfyui",
      filterType: "all",
      searchQuery: "",
    });
    expect(mocks.commitCleanup).toHaveBeenCalledExactlyOnceWith(targets);
  });
});
