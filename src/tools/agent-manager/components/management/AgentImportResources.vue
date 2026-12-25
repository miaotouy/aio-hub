<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount } from "vue";
import FileIcon from "@/components/common/FileIcon.vue";
import { formatBytes } from "@/utils/fileUtils";

const props = defineProps<{ files: Record<string, ArrayBuffer> }>();

// Mounted only for the current agent's resource tab. Use package bytes, never a path as a URL.
const images: string[] = [];
const rows = Object.entries(props.files).map(([path, data]) => {
  const index = /\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(path)
    ? images.push(URL.createObjectURL(new Blob([data]))) - 1
    : -1;
  return { path, index, size: formatBytes(data.byteLength, 1) };
});
onBeforeUnmount(() => images.forEach((url) => URL.revokeObjectURL(url)));
</script>

<template>
  <ul aria-label="资源清单">
    <li v-for="{ path, index, size } in rows" :key="path">
      <el-image
        v-if="index >= 0"
        :src="images[index]"
        :alt="path"
        :title="path"
        :preview-src-list="images"
        :initial-index="index"
        preview-teleported
        fit="contain"
        loading="lazy"
      >
        <template #error><FileIcon :file-name="path" /></template>
      </el-image>
      <FileIcon v-else :file-name="path" :size="28" />
      <span>{{ path }}</span>
      <small>{{ size }}</small>
    </li>
  </ul>
</template>

<style scoped>
ul {
  margin: 0;
  padding: 0;
}
li {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 6px 4px;
  font-size: 13px;
}
li > :first-child {
  justify-self: center;
}
.el-image {
  width: 52px;
  height: 52px;
  border-radius: 6px;
  background: var(--input-bg);
}
small {
  font-size: 12px;
  color: var(--text-color-secondary);
}
</style>
