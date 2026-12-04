// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, shallowMount, type VueWrapper } from "@vue/test-utils";
import { ref } from "vue";
import ElementPlus from "element-plus";
import type { Asset } from "@/types/asset-management";
import MediaGallery from "./MediaGallery.vue";

const mocks = vi.hoisted(() => ({
  resize: () => {},
  search: vi.fn(),
  getAsset: vi.fn(),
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
  useImageViewer: () => ({ show: vi.fn() }),
}));
vi.mock("@/composables/useVideoViewer", () => ({
  useVideoViewer: () => ({ previewVideo: vi.fn() }),
}));
vi.mock("@/composables/useAudioViewer", () => ({
  useAudioViewer: () => ({ previewAudio: vi.fn() }),
}));
vi.mock("../composables/useGenerationInfoViewer", () => ({
  useGenerationInfoViewer: () => ({ show: vi.fn() }),
}));

const makeAsset = (id: number) =>
  ({
    id: String(id),
    type: "image",
    name: `image-${id}`,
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
  getAssetUrl: async (asset: Asset) => `${asset.id}.png`,
  getAssetBasePath: vi.fn(),
  removeSourceFromAsset: vi.fn(),
};
let wrapper: VueWrapper | undefined;

beforeEach(() => {
  vi.clearAllMocks();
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
    grid.element.scrollTop = 600;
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
