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
import { writeClipboardText } from "@/platform";
import { writeImage } from "@/platform/native/clipboard";
import { save } from "@/platform/native/dialog";
import { copyFile } from "@/platform/native/fs";
import { customMessage } from "@/utils/customMessage";
import { showFileSaved } from "@/utils/fileSavedMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useMediaGenReferenceInput } from "../composables/useMediaGenReferenceInput";
import { useMediaGenRestoreInput } from "../composables/useMediaGenRestoreInput";
import { useMediaGenStore } from "../stores/mediaGenStore";
import type { MediaTask } from "../types";
import MediaResultMoreMenu from "./MediaResultMoreMenu.vue";
import WallpaperAssetMenu from "@/components/common/WallpaperAssetMenu.vue";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import {
  Search,
  Info,
  Copy,
  ImagePlus,
  RotateCcw,
  Trash2,
  Video as VideoIcon,
  Music as AudioIcon,
  RefreshCw,
} from "lucide-vue-next";
import { useAssetManager, type Asset } from "@/composables/useAssetManager";
import { galleryAssets } from "@/services/backend-assets-client";
import { invoke } from "@/platform/native/core";
import { openLocalSheet } from "@/composables/useStickerSheet";
import { useGenerationInfoViewer } from "../composables/useGenerationInfoViewer";
import { readTextFile } from "@/platform/native/fs";
import { join } from "@/platform/native/path";

import { useGalleryListing } from "../composables/useGalleryListing";
import {
  removeGallerySource,
  sourceNames,
  confirmGallery,
} from "../composables/useGalleryAsset";
import GalleryMarks from "./GalleryMarks.vue";
import GalleryFilters from "./GalleryFilters.vue";

const errorHandler = createModuleErrorHandler("media-generator/gallery");
const store = useMediaGenStore();
const restoreInput = useMediaGenRestoreInput();
const { addImageWithFeedback } = useMediaGenReferenceInput();
const WorkflowImagePicker = defineAsyncComponent(
  () => import("./WorkflowImagePicker.vue")
);
const workflowAsset = ref<Asset>();
const emit = defineEmits<{ "edit-input": []; collect: [assetId: string] }>();

const { getAssetUrl, getAssetBasePath } = useAssetManager();
const {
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
} = useGalleryListing();
const { show: showInfoViewer } = useGenerationInfoViewer();
const generationInfoCache = ref<Record<string, any>>({});
const generationVersions = new Map<string, string>();

const getInlineGenerationInfo = (asset: Asset) => {
  const metadata = asset.metadata as any;
  if (metadata?.generation) return metadata.generation;
  if (metadata?.prompt || metadata?.revisedPrompt) return metadata;
  return null;
};

const loadGenerationInfo = async (asset: Asset) => {
  const derived = asset.metadata?.derived?.generation;
  const version = `${derived?.path}:${derived?.updatedAt}`;
  if (generationVersions.get(asset.id) === version) return;
  generationVersions.set(asset.id, version);
  delete generationInfoCache.value[asset.id];
  if (!derived?.path) return;
  try {
    const basePath = await getAssetBasePath();
    const fullPath = await join(basePath, derived.path);
    const info = JSON.parse(await readTextFile(fullPath));
    if (generationVersions.get(asset.id) === version)
      generationInfoCache.value[asset.id] = info;
  } catch {
    if (generationVersions.get(asset.id) === version)
      generationVersions.delete(asset.id);
  }
};

const assetTasks = computed(() => {
  const result = new Map<string, MediaTask>();
  for (const task of store.tasks) {
    const results = task.resultAssets?.length
      ? task.resultAssets
      : task.resultAsset
        ? [task.resultAsset]
        : [];
    for (const asset of results) {
      const prev = result.get(asset.id);
      if (
        !prev ||
        (prev.completedAt ?? prev.createdAt) <
          (task.completedAt ?? task.createdAt)
      )
        result.set(asset.id, task);
    }
  }
  return result;
});

const getGenerationInfo = (asset: Asset) => {
  const task = assetTasks.value.get(asset.id);
  const info =
    generationInfoCache.value[asset.id] || getInlineGenerationInfo(asset);
  return task
    ? {
        ...task.input,
        genType: task.type,
        ...info,
      }
    : info;
};

const getReferences = (asset: Asset): Asset[] => {
  const attachments = getGenerationInfo(asset)?.params?.inputAttachments;
  return Array.isArray(attachments)
    ? attachments.filter((item): item is Asset => !!item?.id && !!item?.path)
    : [];
};

const getAssetPrompt = (asset: Asset) => {
  const genInfo = getGenerationInfo(asset);
  return genInfo?.prompt || genInfo?.revisedPrompt || asset.name;
};

watch(assets, (items, previous) => {
  const old = new Set(previous);
  for (const asset of items) {
    if (!old.has(asset)) void loadGenerationInfo(asset);
  }
});

const handleViewInfo = (asset: Asset) => {
  // 从资产元数据中提取生成信息
  const genInfo = getGenerationInfo(asset);
  showInfoViewer(asset, {
    ...genInfo,
    prompt: genInfo?.prompt || genInfo?.revisedPrompt || asset.name,
    genType: genInfo?.genType || asset.type,
  });
};

const getAssetPath = async (asset: Asset) =>
  join(await getAssetBasePath(), asset.path);

const handleDownload = async (asset: Asset) => {
  try {
    const target = await save({
      title: "下载媒体文件",
      defaultPath: asset.name,
      filters: [
        { name: "媒体文件", extensions: [asset.path.split(".").pop() || "*"] },
      ],
    });
    if (!target) return;
    await copyFile(await getAssetPath(asset), target);
    showFileSaved(target, "文件已下载");
  } catch (error) {
    errorHandler.error(error, "下载失败，请重试");
  }
};

const handleCopyPrompt = async (asset: Asset) => {
  const info = getGenerationInfo(asset);
  const prompt = info?.prompt || info?.revisedPrompt;
  if (!prompt) return;
  try {
    await writeClipboardText(prompt);
    customMessage.success("提示词已复制到剪贴板");
  } catch (error) {
    errorHandler.error(error, "复制提示词失败");
  }
};

const handleCopyResult = async (asset: Asset) => {
  try {
    if (asset.type === "image") {
      await writeImage(await getAssetPath(asset));
      customMessage.success("图片已复制到剪贴板");
    } else {
      const url = assetUrls.value[asset.id] || (await getAssetUrl(asset));
      if (!url) return;
      await writeClipboardText(url);
      customMessage.success("媒体链接已复制到剪贴板");
    }
  } catch (error) {
    errorHandler.error(error, "复制失败，请重试或下载文件");
  }
};

const handleOpenDirectory = async (asset: Asset) => {
  try {
    await invoke("open_file_directory", {
      filePath: await getAssetPath(asset),
    });
  } catch (error) {
    errorHandler.error(error, "打开文件所在位置失败");
  }
};

const handleAddReference = (asset: Asset) => {
  if (addImageWithFeedback(asset) !== "full") emit("edit-input");
};

const handleRegenerate = (asset: Asset) => {
  const info = getGenerationInfo(asset);
  if (!info) return;
  const type =
    info.genType === "audio" || !info.genType
      ? asset.type === "audio"
        ? info.params?.suno_mode !== undefined ||
          String(info.modelId).toLowerCase().includes("suno")
          ? "music"
          : "speech"
        : asset.type
      : info.genType;
  restoreInput(
    {
      prompt: info.prompt || info.revisedPrompt || "",
      sheetPlan: info.sheetPlan,
      editablePrompt: info.editablePrompt,
      modelId: info.modelId || info.params?.modelId || "",
      profileId: info.profileId || info.params?.profileId || "",
      negativePrompt: info.negativePrompt,
      params: {
        ...info.params,
        ...(info.seed !== undefined ? { seed: info.seed } : {}),
      },
    },
    type
  );
  emit("edit-input");
  customMessage.success("已恢复生成参数，可编辑后生成");
};

const cleaning = ref(false);
async function cleanup() {
  if (cleaning.value || isLoading.value || view.value !== "discarded") return;
  cleaning.value = true;
  try {
    const scope = filters.value;
    const preview = await galleryAssets.previewCleanup(scope);
    if (filters.value !== scope || view.value !== "discarded") return;
    if (!preview.sourceCount) {
      customMessage.info("当前筛选下没有可清理的来源");
      await refresh();
      return;
    }
    const accepted = await confirmGallery(
      `将从当前筛选的所有结果中移除 ${preview.sourceCount} 个生成来源，删除 ${preview.fileCount} 个文件。已恢复或已收藏的作品会跳过。`,
      "清理弃用作品？",
      "确认清理"
    );
    if (!accepted) return;
    const result = await galleryAssets.commitCleanup(preview.targets);
    customMessage.success(
      `已移除 ${result.sourceCount} 个生成来源，删除 ${result.fileCount} 个文件`
    );
    await refresh();
  } catch (error) {
    errorHandler.error(error, "清理失败，请刷新后重试");
  } finally {
    cleaning.value = false;
  }
}
</script>

<template>
  <div class="media-gallery">
    <!-- 工具栏 -->
    <div class="gallery-toolbar">
      <GalleryFilters v-model:view="view" v-model:source="sourceModule" />
      <div class="search-box">
        <el-input
          v-model="searchQuery"
          placeholder="搜索文件名、提示词、模型"
          clearable
          :prefix-icon="Search"
          @keyup.enter="refresh"
        />
      </div>

      <div class="filter-actions">
        <el-radio-group v-model="filterType" size="default">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="image">图片</el-radio-button>
          <el-radio-button value="video">视频</el-radio-button>
          <el-radio-button value="audio">音频</el-radio-button>
        </el-radio-group>

        <el-button
          v-if="view === 'discarded'"
          :disabled="!totalItems || isLoading || failed"
          aria-label="清理弃用"
          :loading="cleaning"
          type="danger"
          plain
          @click="cleanup"
          >清理弃用</el-button
        >
        <el-button v-else @click="openLocalSheet()">切分拼图</el-button>
        <div class="stats">
          <el-tag type="info" effect="plain">
            共 {{ totalItems }} {{ view === "discarded" ? "个来源" : "个结果" }}
          </el-tag>
          <el-button
            :icon="RefreshCw"
            circle
            size="small"
            aria-label="刷新画廊"
            @click="refresh"
            :loading="isLoading"
          />
        </div>
      </div>
    </div>

    <!-- 瀑布流/网格内容 -->
    <div
      v-if="assets.length > 0"
      ref="galleryGrid"
      class="gallery-grid"
      @scroll.passive="handleGalleryScroll"
    >
      <div v-for="asset in assets" :key="rowKey(asset)" class="gallery-item">
        <!-- 预览图 -->
        <div class="item-preview">
          <button
            type="button"
            class="preview-trigger"
            :aria-label="`预览${asset.type === 'audio' ? '音频' : asset.type === 'video' ? '视频' : '图片'}：${getAssetPrompt(asset)}`"
            @click.stop="handlePreview(asset)"
          />
          <template v-if="asset.type === 'image'">
            <img
              v-if="thumbnailUrls[asset.id] || assetUrls[asset.id]"
              :src="thumbnailUrls[asset.id] || assetUrls[asset.id]"
              :alt="getAssetPrompt(asset)"
              decoding="async"
              @error="delete thumbnailUrls[asset.id]"
            />
          </template>
          <template v-else-if="asset.type === 'video'">
            <img
              v-if="thumbnailUrls[asset.id]"
              :src="thumbnailUrls[asset.id]"
              :alt="getAssetPrompt(asset)"
              decoding="async"
              @error="delete thumbnailUrls[asset.id]"
            />
            <VideoIcon v-else :size="38" class="video-placeholder" />
            <div class="media-badge">
              <VideoIcon :size="14" />
            </div>
          </template>
          <template v-else-if="asset.type === 'audio'">
            <div class="audio-placeholder">
              <AudioIcon class="audio-placeholder-icon" :size="38" />
              <div class="audio-copy">
                <span class="audio-label">音频结果</span>
                <p class="audio-prompt" :title="getAssetPrompt(asset)">
                  {{ getAssetPrompt(asset) }}
                </p>
              </div>
            </div>
            <div class="media-badge">
              <AudioIcon :size="14" />
            </div>
          </template>

          <div class="selection-bar">
            <GalleryMarks
              :asset-id="asset.id"
              :current="asset"
              :source="rowSource(asset)"
              :matched-sources="asset.matchedSources"
            />
            <span v-if="asset.matchedSources.length" class="origin-label">{{
              asset.matchedSources
                .map((source) => sourceNames[source])
                .join(" · ")
            }}</span>
          </div>
          <!-- 悬浮层 -->
          <div class="item-overlay">
            <div class="overlay-top">
              <p class="prompt-hint" :title="getAssetPrompt(asset)">
                {{ getAssetPrompt(asset) }}
              </p>
              <el-tooltip
                content="复制提示词"
                placement="top"
                :show-after="500"
              >
                <el-button
                  :icon="Copy"
                  circle
                  size="small"
                  aria-label="复制提示词"
                  :disabled="
                    !getGenerationInfo(asset)?.prompt &&
                    !getGenerationInfo(asset)?.revisedPrompt
                  "
                  @click.stop="handleCopyPrompt(asset)"
                />
              </el-tooltip>
            </div>
          </div>
        </div>
        <div class="item-actions" @click.stop>
          <div class="primary-actions">
            <el-tooltip
              v-if="asset.type === 'image'"
              content="添加到参考图"
              placement="top"
              :show-after="500"
            >
              <el-button
                :icon="ImagePlus"
                circle
                size="small"
                aria-label="添加到参考图"
                @click="handleAddReference(asset)"
              />
            </el-tooltip>
            <el-tooltip
              content="重新生成（填充提示词与参考素材到工作台）"
              placement="top"
              :show-after="500"
            >
              <el-button
                :icon="RotateCcw"
                circle
                size="small"
                aria-label="重新生成"
                :disabled="!getGenerationInfo(asset)"
                @click="handleRegenerate(asset)"
              />
            </el-tooltip>
            <el-tooltip
              :content="asset.type === 'image' ? '复制图片' : '复制媒体链接'"
              placement="top"
              :show-after="500"
            >
              <el-button
                :icon="Copy"
                circle
                size="small"
                aria-label="复制结果"
                @click="handleCopyResult(asset)"
              />
            </el-tooltip>
          </div>
          <div class="secondary-actions">
            <WallpaperAssetMenu v-if="asset.type === 'image'" :asset="asset" />
            <el-tooltip content="查看参数" placement="top" :show-after="500">
              <el-button
                :icon="Info"
                circle
                size="small"
                aria-label="查看参数"
                @click="handleViewInfo(asset)"
              />
            </el-tooltip>
            <MediaResultMoreMenu
              :assets="[asset]"
              :allow-workflow="asset.type === 'image'"
              @workflow="workflowAsset = asset"
              :allow-collect="asset.type === 'image'"
              @collect="emit('collect', asset.id)"
              :prompt="
                getGenerationInfo(asset)?.prompt ||
                getGenerationInfo(asset)?.revisedPrompt ||
                ''
              "
              :references="getReferences(asset)"
              @download="handleDownload(asset)"
              @open-directory="handleOpenDirectory(asset)"
            />
            <el-button
              v-if="asset.matchedSources.length === 1"
              :icon="Trash2"
              circle
              size="small"
              type="danger"
              plain
              aria-label="从画廊移除"
              :title="`移除 · ${sourceNames[asset.matchedSources[0]]}`"
              @click="removeGallerySource(asset.id, asset.matchedSources[0])"
            />
            <el-dropdown
              v-else-if="asset.matchedSources.length > 1"
              trigger="click"
              :persistent="false"
            >
              <el-button
                :icon="Trash2"
                circle
                size="small"
                type="danger"
                plain
                aria-label="选择要移除的生成来源"
                title="选择要移除的生成来源"
              />
              <template #dropdown
                ><el-dropdown-menu>
                  <el-dropdown-item
                    v-for="source in asset.matchedSources"
                    :key="source"
                    @click="removeGallerySource(asset.id, source)"
                    >移除 · {{ sourceNames[source] }}</el-dropdown-item
                  >
                </el-dropdown-menu></template
              >
            </el-dropdown>
          </div>
        </div>
      </div>

      <!-- 加载中状态 -->
      <div v-if="isLoading" class="loading-indicator">
        <el-icon class="is-loading"><RefreshCw /></el-icon>
        <span>加载中...</span>
      </div>
    </div>

    <div v-else class="empty-state">
      <el-empty
        :description="
          isLoading
            ? '加载中…'
            : failed
              ? '加载失败，请刷新重试'
              : searchQuery
                ? '未找到匹配的结果'
                : view === 'favorites'
                  ? '暂无收藏'
                  : view === 'discarded'
                    ? '暂无弃用作品'
                    : '暂无生成结果'
        "
      />
    </div>
    <WorkflowImagePicker
      v-if="workflowAsset"
      :asset="workflowAsset"
      @close="workflowAsset = undefined"
    />
  </div>
</template>

<style scoped>
.media-gallery {
  height: 100%;
  min-width: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: 16px;
  gap: 16px;
  overflow: hidden;
}

.gallery-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.search-box {
  flex: 1 1 240px;
  max-width: 360px;
  min-width: 160px;
}

.filter-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.stats {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gallery-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
  grid-auto-rows: 250px;
  align-content: start;
  gap: 16px;
  overflow-y: auto;
  padding-right: 8px;
}

.gallery-item {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  background-color: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.gallery-item:hover,
.gallery-item:focus-within {
  border-color: var(--el-color-primary);
}

.item-preview {
  width: 100%;
  flex: 1;
  min-height: 0;
  cursor: pointer;
  position: relative;
  display: flex;
  justify-content: center;
  align-items: center;
  background-color: var(--el-fill-color-dark);
}

.item-preview img,
.item-preview video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.audio-placeholder {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 24px 18px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--el-text-color-secondary);
  text-align: center;
  background-color: var(--input-bg);
}

.audio-placeholder-icon {
  flex-shrink: 0;
  color: var(--el-color-primary);
  opacity: 0.85;
}

.audio-copy {
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
}

.audio-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.audio-prompt {
  max-width: 100%;
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: var(--el-text-color-primary);
  display: -webkit-box;
  line-clamp: 3;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.media-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  background-color: var(--el-overlay-color-light);
  color: var(--el-color-white);
  padding: 4px;
  border-radius: 4px;
  display: flex;
  backdrop-filter: blur(var(--ui-blur));
}

.selection-bar {
  position: absolute;
  left: 8px;
  bottom: 8px;
  right: 8px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}
.selection-bar > :first-child {
  pointer-events: auto;
}
.origin-label {
  font-size: 11px;
  color: var(--text-color);
  background: var(--floating-card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 5px;
  padding: 4px 7px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.item-overlay {
  position: absolute;
  z-index: 2;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  pointer-events: none;
  background: linear-gradient(
    to bottom,
    var(--el-overlay-color) 0%,
    transparent 60%
  );
  opacity: 0;
  transition: opacity 0.3s;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px;
}

.gallery-item:hover .item-overlay,
.gallery-item:focus-within .selection-bar {
  position: absolute;
  left: 8px;
  bottom: 8px;
  right: 8px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}
.selection-bar > :first-child {
  pointer-events: auto;
}
.origin-label {
  font-size: 11px;
  color: var(--text-color);
  background: var(--floating-card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 5px;
  padding: 4px 7px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.item-overlay {
  opacity: 1;
}

.prompt-hint {
  color: var(--el-color-white);
  font-size: 12px;
  margin: 0;
  display: -webkit-box;
  line-clamp: 2;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  flex: 1;
  min-width: 0;
}

.preview-trigger {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.preview-trigger:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -3px;
}

.overlay-top {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.overlay-top .el-button {
  pointer-events: auto;
}

.item-actions,
.primary-actions,
.secondary-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.item-actions {
  flex: 0 0 44px;
  justify-content: space-between;
  padding: 0 8px;
  background-color: var(--card-bg);
  border-top: var(--border-width) solid var(--border-color);
}

.item-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.video-placeholder {
  color: var(--el-text-color-secondary);
}

.empty-state {
  flex: 1;
  display: flex;
  justify-content: center;
  align-items: center;
}

.loading-indicator {
  grid-column: 1 / -1;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  padding: 20px;
  color: var(--el-text-color-secondary);
  font-size: 14px;
}

/* 滚动条美化 */
.gallery-grid::-webkit-scrollbar {
  width: 6px;
}

.gallery-grid::-webkit-scrollbar-thumb {
  background-color: var(--border-color);
  border-radius: 3px;
}
</style>
