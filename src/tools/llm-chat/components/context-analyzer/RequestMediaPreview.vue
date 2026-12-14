<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import type { ProcessableMessage } from "@/shared/chat/context";
import { useImageViewer } from "@/composables/useImageViewer";
import { formatBytes } from "@/utils/fileUtils";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import BaseDialog from "@/components/common/BaseDialog.vue";
import {
  decodePreviewMedia,
  requestMediaPreviews,
  type RequestMediaPreview,
} from "./request-media-preview";

const props = defineProps<{
  content: ProcessableMessage["content"];
  sources?: ProcessableMessage["_attachmentPreviews"];
}>();
const DocumentViewer = defineAsyncComponent(
  () => import("@/components/common/DocumentViewer.vue")
);
const media = computed(() =>
  requestMediaPreviews(props.content, props.sources)
);
const groups = computed(() => {
  const result: Array<{
    key: string;
    sourceId?: string;
    name: string;
    items: RequestMediaPreview[];
  }> = [];
  for (const item of media.value) {
    const source = props.sources?.find((source) =>
      source.contentIndices.includes(item.index)
    );
    const key = source?.id ?? "unassigned";
    let group = result.find((group) => group.key === key);
    if (!group) {
      group = {
        key,
        sourceId: source?.id,
        name: source?.name ?? "发送内容",
        items: [],
      };
      result.push(group);
    }
    group.items.push(item);
  }
  return result;
});
const { show: showImages } = useImageViewer();
const errorHandler = createModuleErrorHandler("RequestMediaPreview");
const dimensions = ref<Record<number, string>>({});
const failed = ref<Record<number, boolean>>({});
const document = ref<{ title: string; mimeType: string; bytes: Uint8Array }>();
const documentVisible = ref(false);
const documentError = ref("");
watch(
  () => props.content,
  () => {
    dimensions.value = {};
    failed.value = {};
    document.value = undefined;
    documentVisible.value = false;
    documentError.value = "";
  }
);

function imageLoaded(index: number, event: Event) {
  const image = event.target as HTMLImageElement;
  dimensions.value[index] = `${image.naturalWidth} × ${image.naturalHeight} px`;
}
function openImage(item: RequestMediaPreview) {
  const images = media.value.filter((entry) => entry.type === "image");
  showImages(
    images.map((entry) => entry.url),
    images.indexOf(item)
  );
}
function openDocument(item: RequestMediaPreview) {
  if (item.data === undefined) return;
  try {
    document.value = {
      title: item.title,
      mimeType: item.mimeType,
      bytes: decodePreviewMedia(item.data),
    };
    documentError.value = "";
    documentVisible.value = true;
  } catch (error) {
    documentError.value = "文档预览失败，请重新分析上下文后重试。";
    errorHandler.handle(error as Error, {
      userMessage: documentError.value,
      showToUser: false,
    });
  }
}
</script>

<template>
  <section v-if="media.length" class="request-media-preview">
    <div
      v-for="group in groups"
      :key="group.key"
      class="media-group"
      :class="{
        'single-image':
          group.items.length === 1 && group.items[0].type === 'image',
      }"
    >
      <div class="preview-heading">
        <span class="source-name" :title="group.name">{{ group.name }}</span>
        <span v-if="group.items.length > 1" class="preview-hint"
          >{{ group.items.length }} 项</span
        >
        <slot name="original" :source-id="group.sourceId" />
      </div>
      <div class="media-grid">
        <figure
          v-for="(item, position) in group.items"
          :key="item.index"
          class="media-item"
          :class="{
            'is-playable': item.type === 'audio' || item.type === 'video',
          }"
        >
          <button
            v-if="item.type === 'image'"
            type="button"
            class="image-preview"
            :aria-label="`放大 ${item.title}`"
            @click="openImage(item)"
          >
            <span v-if="failed[item.index]">图片加载失败，点击重新查看</span>
            <img
              v-else
              :src="item.url"
              :alt="item.title"
              loading="lazy"
              @load="imageLoaded(item.index, $event)"
              @error="failed[item.index] = true"
            />
          </button>
          <audio
            v-else-if="item.type === 'audio' && item.data !== undefined"
            :src="item.url"
            controls
            preload="none"
          />
          <video
            v-else-if="item.type === 'video' && item.data !== undefined"
            :src="item.url"
            controls
            preload="none"
          />
          <button
            v-else-if="item.type === 'document' && item.data !== undefined"
            class="document-preview"
            type="button"
            @click="openDocument(item)"
          >
            查看携带的文档
          </button>
          <div v-else class="file-reference">以文件引用携带</div>
          <figcaption>
            <span class="media-title"
              >{{
                group.items.length > 1
                  ? `${position + 1}/${group.items.length} · `
                  : ""
              }}{{ item.mimeType.split("/").pop()?.toUpperCase() }}</span
            >
            <span class="media-details">
              <span v-if="dimensions[item.index]">{{
                dimensions[item.index]
              }}</span>
              <span v-if="item.size !== undefined">{{
                formatBytes(item.size)
              }}</span>
            </span>
          </figcaption>
        </figure>
      </div>
    </div>
    <p v-if="documentError" role="alert">{{ documentError }}</p>
    <BaseDialog
      v-if="documentVisible"
      v-model="documentVisible"
      :title="document?.title"
      width="85%"
      height="75vh"
      @close="document = undefined"
    >
      <DocumentViewer
        v-if="document"
        :content="document.bytes"
        :file-name="document.title"
        :file-type-hint="document.mimeType"
        class="document-viewer"
      />
    </BaseDialog>
  </section>
</template>

<style scoped>
.request-media-preview {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 246px), 1fr));
  gap: 10px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.preview-heading {
  display: flex;
  align-items: center;
  gap: 4px 8px;
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--el-text-color-primary);
}
.preview-hint,
.media-details {
  color: var(--el-text-color-secondary);
}
.media-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.media-group {
  min-width: 0;
}
.media-group:not(.single-image) {
  grid-column: 1 / -1;
}
.single-image .media-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.single-image .image-preview {
  flex: 0 0 40%;
  height: 72px;
}
.single-image figcaption {
  min-width: 0;
  margin-top: 0;
}
.single-image .media-details {
  flex-direction: column;
}
.source-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: min(100%, 360px);
}
.media-item {
  margin: 0;
  width: 132px;
  max-width: 100%;
  box-sizing: border-box;
  min-width: 0;
  padding: 5px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-blank);
}
.media-item.is-playable {
  width: 260px;
}
.image-preview,
.document-preview {
  width: 100%;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-small);
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  cursor: pointer;
}
.image-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 84px;
  padding: 0;
  overflow: hidden;
}
.image-preview:hover,
.document-preview:hover {
  border-color: var(--el-color-primary);
}
.image-preview:focus-visible,
.document-preview:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}
.image-preview img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.document-preview,
.file-reference {
  padding: 16px 8px;
  font-size: 12px;
}
audio,
video {
  display: block;
  width: 100%;
  max-height: 180px;
}
figcaption {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 5px;
  font-size: 11px;
}
.media-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--el-text-color-primary);
}
.media-details {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-variant-numeric: tabular-nums;
}
.document-viewer {
  height: 100%;
}
</style>
