<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import WallpaperAssetMenu from "@/components/common/WallpaperAssetMenu.vue";
import { History, RefreshCw, Search } from "lucide-vue-next";
import AssetIcon from "../../asset-manager/components/AssetIcon.vue";
import GalleryMarks from "./GalleryMarks.vue";
import GalleryFilters from "./GalleryFilters.vue";
import { useGalleryListing } from "../composables/useGalleryListing";
import { sourceNames } from "../composables/useGalleryAsset";
const {
  assets,
  assetUrls,
  thumbnailUrls,
  searchQuery,
  filterType,
  sourceModule,
  view,
  galleryGrid,
  totalItems,
  isLoading,
  failed,
  handleGalleryScroll,
  refresh,
  handlePreview,
  rowSource,
  rowKey,
} = useGalleryListing();
</script>

<template>
  <div class="asset-gallery">
    <div class="gallery-header">
      <div class="header-top">
        <el-icon><History /></el-icon>
        <span class="title">生成历史 · {{ totalItems }}</span>
        <el-button
          link
          :loading="isLoading"
          aria-label="刷新画廊"
          @click="refresh"
        >
          <el-icon><RefreshCw /></el-icon>
        </el-button>
      </div>

      <div class="filter-bar">
        <el-input
          v-model="searchQuery"
          clearable
          :prefix-icon="Search"
          size="small"
          placeholder="搜索文件名、提示词、模型"
          @keyup.enter="refresh"
        />
        <GalleryFilters
          v-model:view="view"
          v-model:source="sourceModule"
          compact
        />
        <el-radio-group v-model="filterType" size="small">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="image">图片</el-radio-button>
          <el-radio-button value="video">视频</el-radio-button>
          <el-radio-button value="audio">音频</el-radio-button>
        </el-radio-group>
      </div>
    </div>

    <div
      ref="galleryGrid"
      class="gallery-body"
      @scroll.passive="handleGalleryScroll"
    >
      <div v-if="assets.length === 0 && !isLoading" class="empty-state">
        <el-empty
          :image-size="80"
          :description="failed ? '加载失败，请刷新重试' : '暂无匹配的作品'"
        />
      </div>

      <div class="asset-grid">
        <div
          v-for="asset in assets"
          :key="rowKey(asset)"
          class="asset-item"
          @click="handlePreview(asset)"
        >
          <div class="asset-preview">
            <AssetIcon
              :asset="asset"
              :asset-url="thumbnailUrls[asset.id] || assetUrls[asset.id]"
              :icon-size="32"
              :show-loading="true"
            />
            <GalleryMarks
              class="sidebar-marks"
              :asset-id="asset.id"
              :current="asset"
              :source="rowSource(asset)"
              :matched-sources="asset.matchedSources"
            />
          </div>
          <div class="asset-info">
            <span class="asset-name text-ellipsis">{{
              view === "discarded"
                ? sourceNames[asset.matchedSources[0]]
                : asset.name
            }}</span>
            <WallpaperAssetMenu v-if="asset.type === 'image'" :asset="asset" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.asset-gallery {
  box-sizing: border-box;
  height: 100%;
  display: flex;
  flex-direction: column;
  background-color: var(--sidebar-bg);
}

.asset-gallery * {
  box-sizing: border-box;
}

.gallery-header {
  padding: 12px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.header-top {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--el-text-color-primary);
  font-weight: 600;
}

.header-top .title {
  flex: 1;
}

.filter-bar :deep(.el-radio-group) {
  width: 100%;
}

.filter-bar :deep(.el-radio-button) {
  flex: 1;
}

.filter-bar :deep(.el-radio-button__inner) {
  width: 100%;
}

.filter-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
}
.sidebar-marks {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 1;
}
.gallery-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.empty-state {
  padding-top: 60px;
}

.asset-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 12px;
}

.asset-item {
  aspect-ratio: 1;
  background-color: var(--card-bg);
  border-radius: 8px;
  overflow: hidden;
  border: var(--border-width) solid var(--border-color);
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  display: flex;
  flex-direction: column;
}

.asset-item:hover {
  border-color: var(--el-color-primary);
}

.asset-preview {
  flex: 1;
  position: relative;
  overflow: hidden;
  background-color: var(--el-fill-color-darker);
  display: flex;
  align-items: center;
  justify-content: center;
}

.asset-preview :deep(.el-image) {
  width: 100%;
  height: 100%;
}

.image-placeholder,
.video-placeholder,
.other-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--el-text-color-placeholder);
}

.play-overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(0, 0, 0, 0.3);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.2s;
  color: white;
  font-size: 24px;
}

.asset-item:hover .play-overlay {
  opacity: 1;
}

.asset-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 8px;
  background-color: rgba(0, 0, 0, 0.02);
}

.asset-name {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  display: block;
}

.text-ellipsis {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
