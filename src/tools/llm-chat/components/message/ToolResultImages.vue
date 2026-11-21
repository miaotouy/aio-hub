<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, watch } from "vue";
import { ImageOff } from "lucide-vue-next";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useImageViewer } from "@/composables/useImageViewer";
import type { LocalMediaReference } from "@/types/local-media";

const props = defineProps<{ images: LocalMediaReference[] }>();
const { show } = useImageViewer();
const entries = ref<
  Array<{
    image: LocalMediaReference;
    thumbnail?: string;
    original?: string;
    unavailable?: boolean;
  }>
>([]);

watch(
  () => props.images,
  (images, _, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    entries.value = images.map((image) => ({ image }));
    for (const [index, image] of images.entries()) {
      void (async () => {
        const asset = await assetManagerEngine.getAssetById(image.id);
        if (asset?.type !== "image") return { image, unavailable: true };
        const [original, thumbnail] = await Promise.all([
          assetManagerEngine.getAssetUrl(asset),
          assetManagerEngine.getAssetUrl(asset, true),
        ]);
        return original
          ? { image, original, thumbnail: thumbnail || original }
          : { image, unavailable: true };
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
  const available = entries.value.flatMap(({ original, unavailable }, i) =>
    original && !unavailable ? [{ original, index: i }] : []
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
    :class="{ 'is-single': entries.length === 1 }"
    aria-label="生成图片"
  >
    <div
      v-for="(entry, index) in entries"
      :key="`${entry.image.id}:${index}`"
      class="tool-image-item"
    >
      <button
        v-if="entry.thumbnail && !entry.unavailable"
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
      <div v-else class="tool-image-placeholder">
        <ImageOff v-if="entry.unavailable" :size="16" aria-hidden="true" />
        <span>{{
          entry.unavailable ? "图片已移除或无法读取" : "正在加载图片"
        }}</span>
      </div>
    </div>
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
.tool-image-placeholder {
  display: flex;
  gap: 8px;
  min-height: 104px;
  align-items: center;
  justify-content: center;
  padding: 8px;
  color: var(--el-text-color-secondary);
}
</style>
