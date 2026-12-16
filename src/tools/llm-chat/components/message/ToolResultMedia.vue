<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from "vue";
import { ImageOff } from "lucide-vue-next";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useImageViewer } from "@/composables/useImageViewer";
import { toLocalAssetUrl } from "@/platform/modules/assets";
import { resolveMediaSource } from "@/platform/modules/media";
import { join } from "@/platform/native/path";
import { vcpRuntimeClient } from "@/services/backend-vcp-runtime-client";
import { getAppConfigDir } from "@/utils/appPath";
import type { LocalMediaReference } from "@/types/local-media";
import { vcpToolMediaPath } from "@/shared/vcp/tool-media";

const props = defineProps<{
  media: LocalMediaReference[];
  compact?: boolean;
}>();
const CollectAssetDialog = defineAsyncComponent(
  () => import("@/tools/agent-manager/components/CollectAssetDialog.vue")
);
const collectingId = ref("");
const { show } = useImageViewer();
const entries = ref<
  Array<{
    image: LocalMediaReference;
    assetId?: string;
    thumbnail?: string;
    original?: string;
    unavailable?: boolean;
  }>
>([]);

watch(
  () => props.media,
  (images, _, onCleanup) => {
    let current = true;
    const releases: (() => Promise<void>)[] = [];
    onCleanup(() => {
      current = false;
      for (const release of releases) void release();
    });
    entries.value = images.map((image) => ({ image }));
    for (const [index, image] of images.entries()) {
      void (async () => {
        let original: string;
        let thumbnail: string | undefined;
        let assetId: string | undefined;
        if (image.vcpLocal) {
          const url = new URL(
            toLocalAssetUrl(
              await vcpRuntimeClient.resolveToolMedia(
                image.path,
                image.vcpLocal
              )
            )
          );
          // VCP can overwrite an output at the same path between card openings.
          url.searchParams.set("v", crypto.randomUUID());
          original = url.href;
        } else if (image.vcpToolAttachment && !image.assetPath) {
          const relative = vcpToolMediaPath(image);
          if (!relative) return { image, unavailable: true };
          original = toLocalAssetUrl(
            await join(await getAppConfigDir(), relative)
          );
        } else {
          const asset = await assetManagerEngine.getAssetById(image.id);
          if (asset?.type !== image.type) return { image, unavailable: true };
          assetId = asset.id;
          original = await assetManagerEngine.getAssetUrl(asset);
          if (image.type === "image")
            thumbnail = await assetManagerEngine.getAssetUrl(asset, true);
        }
        if (!original || !current) return { image, unavailable: true };
        if (image.type === "image")
          return { image, assetId, original, thumbnail: thumbnail || original };
        const lease = await resolveMediaSource(original);
        if (current) releases.push(lease.release);
        else await lease.release();
        return { image, original: lease.url };
      })()
        .catch(() => ({ image, unavailable: true }))
        .then((entry) => {
          if (current) entries.value[index] = entry;
        });
    }
  },
  { immediate: true }
);

function preview(index: number) {
  const available = entries.value.flatMap(
    ({ image, original, unavailable }, i) =>
      image.type === "image" && original && !unavailable
        ? [{ original, index: i }]
        : []
  );
  const selected = available.findIndex((item) => item.index === index);
  if (selected !== -1)
    show(
      available.map(({ original }) => original),
      selected
    );
}

function onImageError(index: number) {
  const entry = entries.value[index];
  if (entry.thumbnail !== entry.original) entry.thumbnail = entry.original;
  else entry.unavailable = true;
}
</script>

<template>
  <div
    class="tool-images"
    :class="{ 'is-single': entries.length === 1, 'is-compact': compact }"
    :aria-label="compact ? '工具附件' : '生成图片'"
  >
    <div
      v-for="(entry, index) in entries"
      :key="`${entry.image.id}:${index}`"
      class="tool-image-item"
    >
      <el-dropdown
        v-if="
          entry.image.type === 'image' && entry.thumbnail && !entry.unavailable
        "
        trigger="contextmenu"
        :persistent="false"
        class="tool-image-menu"
      >
        <button
          type="button"
          class="tool-image-preview"
          :aria-label="`查看原图：${entry.image.name}`"
          @click="preview(index)"
        >
          <img
            :src="entry.thumbnail"
            :alt="entry.image.name"
            loading="lazy"
            @error="onImageError(index)"
          />
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item @click="preview(index)"
              >查看原图</el-dropdown-item
            >
            <el-dropdown-item
              v-if="entry.assetId"
              @click="collectingId = entry.assetId ?? ''"
            >
              收进角色库
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <video
        v-else-if="
          entry.image.type === 'video' && entry.original && !entry.unavailable
        "
        :src="entry.original"
        :aria-label="entry.image.name"
        controls
        preload="metadata"
        @error="onImageError(index)"
      />
      <div
        v-else-if="
          entry.image.type === 'audio' && entry.original && !entry.unavailable
        "
        class="tool-audio"
      >
        <span>{{ entry.image.name }}</span>
        <audio
          :src="entry.original"
          :aria-label="entry.image.name"
          controls
          preload="metadata"
          @error="onImageError(index)"
        />
      </div>
      <div v-else class="tool-image-placeholder">
        <ImageOff v-if="entry.unavailable" :size="16" aria-hidden="true" />
        <span>{{
          entry.unavailable
            ? compact
              ? "附件已移除或无法读取"
              : "图片已移除或无法读取"
            : compact
              ? "正在加载附件"
              : "正在加载图片"
        }}</span>
      </div>
    </div>
    <CollectAssetDialog
      v-if="collectingId"
      :model-value="true"
      :asset-id="collectingId"
      @update:model-value="collectingId = ''"
    />
  </div>
</template>

<style scoped>
.tool-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 160px), 1fr));
  gap: 8px;
  margin-block: 8px;
  max-width: 720px;
}
.tool-images.is-single {
  grid-template-columns: minmax(0, 440px);
}
.tool-image-item {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-light);
}
.tool-image-menu {
  display: block;
  width: 100%;
}
.tool-image-preview {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
}
.tool-image-preview:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}
.tool-image-preview img {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: contain;
}
.tool-images.is-single img {
  aspect-ratio: auto;
  max-height: 420px;
}
.tool-images.is-compact {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  max-width: 620px;
  margin-block: 8px 0;
}
.tool-images.is-compact .tool-image-item {
  max-width: min(100%, 212px);
}
.tool-images.is-compact img {
  width: auto;
  max-width: 100%;
  height: 116px;
  aspect-ratio: auto;
}
.tool-images video {
  width: 200px;
  max-width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: contain;
  display: block;
}
.tool-audio {
  display: grid;
  width: 200px;
  max-width: 100%;
  gap: 6px;
  padding: 8px;
  color: var(--el-text-color-secondary);
}
.tool-audio audio {
  width: 100%;
}
.tool-image-placeholder {
  display: flex;
  gap: 8px;
  min-height: 104px;
  align-items: center;
  justify-content: center;
  padding: 8px;
  color: var(--el-text-color-secondary);
}
.tool-images.is-compact .tool-image-placeholder {
  width: 144px;
  max-width: 100%;
}
</style>
