// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { galleryAssets } from "@/services/backend-assets-client";
import type {
  AssetType,
  GalleryAsset,
  GalleryModule,
  GalleryView,
} from "@/types/asset-management";
import { useScrollPagination } from "@/composables/useScrollPagination";
import { useAssetManager } from "@/composables/useAssetManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { generatedSources, useGalleryChanges } from "./useGalleryAsset";
import { useGalleryPreview } from "./useGalleryPreview";

const errors = createModuleErrorHandler("media-generator/gallery");
const pageSize = 20;
export function useGalleryListing() {
  const { getAssetUrl } = useAssetManager();
  const { showImages, showMedia } = useGalleryPreview();
  const searchQuery = ref("");
  const filterType = ref<AssetType | "all">("all");
  const sourceModule = ref<GalleryModule | "all">("all");
  const view = ref<GalleryView>("active");
  const filters = computed(() => ({
    sourceModule: sourceModule.value,
    filterType: filterType.value,
    searchQuery: searchQuery.value.trim(),
  }));
  const galleryGrid = ref<HTMLElement>();
  const assets = ref<GalleryAsset[]>([]);
  const assetUrls = ref<Record<string, string>>({});
  const thumbnailUrls = ref<Record<string, string>>({});
  const totalItems = ref(0);
  const hasMore = ref(false);
  const isLoading = ref(false);
  const failed = ref(false);
  let currentPage = 0;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function rowSource(asset: GalleryAsset) {
    if (view.value === "discarded") return asset.matchedSources[0];
    return sourceModule.value === "all" ? undefined : sourceModule.value;
  }
  function rowKey(asset: GalleryAsset) {
    return `${asset.id}:${rowSource(asset) ?? "all"}`;
  }
  function handlePreview(asset: GalleryAsset) {
    if (asset.type !== "image") return showMedia(asset, rowSource(asset));
    const images = assets.value.filter(
      (item) => item.type === "image" && assetUrls.value[item.id]
    );
    showImages(
      images.map((item) => ({
        assetId: item.id,
        url: assetUrls.value[item.id],
        source: rowSource(item),
      })),
      images.findIndex((item) => rowKey(item) === rowKey(asset))
    );
  }

  async function load(append = false) {
    clearTimeout(timer);
    const request = ++revision;
    const query = { ...filters.value, view: view.value, pageSize };
    isLoading.value = true;
    failed.value = false;
    try {
      // 标记变化后按已展开的深度刷新，一次查询保留浏览位置。
      const page = await galleryAssets.list({
        ...query,
        page: append ? currentPage + 1 : 1,
        pageSize: append ? pageSize : pageSize * Math.max(1, currentPage),
      });
      if (request !== revision) return;
      const items = page.items;
      const urls: Record<string, string> = {};
      const thumbs: Record<string, string> = {};
      await Promise.all(
        [...new Map(items.map((item) => [item.id, item])).values()].map(
          async (asset) => {
            const [original, thumbnail] = await Promise.all([
              getAssetUrl(asset),
              asset.thumbnailPath && asset.type !== "audio"
                ? getAssetUrl(asset, true)
                : "",
            ]);
            urls[asset.id] = original;
            thumbs[asset.id] = thumbnail;
          }
        )
      );
      if (request !== revision) return;
      assetUrls.value = append ? { ...assetUrls.value, ...urls } : urls;
      thumbnailUrls.value = append
        ? { ...thumbnailUrls.value, ...thumbs }
        : thumbs;
      assets.value = append ? [...assets.value, ...items] : items;
      currentPage = Math.ceil(assets.value.length / pageSize);
      totalItems.value = page.totalItems;
      hasMore.value = page.hasMore;
    } catch (error) {
      if (request !== revision) return;
      failed.value = true;
      errors.error(error, "画廊加载失败，请刷新重试");
    } finally {
      if (request === revision) isLoading.value = false;
    }
  }
  function refresh() {
    return load();
  }
  function schedule(delay: number) {
    ++revision;
    clearTimeout(timer);
    isLoading.value = true;
    timer = setTimeout(refresh, delay);
  }
  watch([filters, view], ([next, mode], [prev, oldMode]) => {
    currentPage = 0;
    assets.value = [];
    totalItems.value = 0;
    hasMore.value = false;
    if (
      mode === oldMode &&
      next.searchQuery !== prev.searchQuery &&
      next.searchQuery
    )
      schedule(220);
    else void refresh();
  });
  useGalleryChanges((id, asset) => {
    if (
      asset?.favoritedAt ||
      (asset && generatedSources(asset).length) ||
      assets.value.some((item) => item.id === id)
    )
      schedule(150);
  });
  onMounted(refresh);
  onScopeDispose(() => {
    ++revision;
    clearTimeout(timer);
  });
  const handleGalleryScroll = useScrollPagination({
    canLoadMore: () => hasMore.value && !isLoading.value && !failed.value,
    loadMore: () => load(true),
    distance: 540,
    fillViewport: {
      element: galleryGrid,
      itemCount: () => assets.value.length,
      onError: (error) => errors.error(error, "加载更多作品失败"),
    },
  });
  return {
    assets,
    assetUrls,
    thumbnailUrls,
    searchQuery,
    filterType,
    sourceModule,
    view,
    filters,
    galleryGrid,
    totalItems,
    isLoading,
    failed,
    handleGalleryScroll,
    refresh,
    handlePreview,
    rowSource,
    rowKey,
  };
}
