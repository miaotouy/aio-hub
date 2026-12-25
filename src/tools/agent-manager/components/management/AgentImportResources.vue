<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { Folder, LayoutGrid } from "lucide-vue-next";
import FileIcon from "@/components/common/FileIcon.vue";
import { formatBytes } from "@/utils/fileUtils";
import type { buildImportResources } from "./importResources";

const props = defineProps<{
  resources: ReturnType<typeof buildImportResources>;
  files: Record<string, ArrayBuffer>;
}>();

const selected = ref(-1);
const section = computed(() => props.resources.sections[selected.value]);
function selectGroup(index: number, event: MouseEvent) {
  selected.value = index;
  (event.currentTarget as HTMLElement).scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}

// Only package bytes can supply images, including group icons and covers.
const urls = new Map<string, string>();
function imageUrl(path?: string) {
  if (!path || !/\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(path)) return;
  const data = props.files[path];
  if (!(data instanceof ArrayBuffer)) return;
  if (!urls.has(path)) urls.set(path, URL.createObjectURL(new Blob([data])));
  return urls.get(path);
}
onBeforeUnmount(() => urls.forEach((url) => URL.revokeObjectURL(url)));

const preview = computed(() => {
  const images: string[] = [];
  const rows = (section.value?.rows ?? props.resources.rows).map((row) => {
    const data = props.files[row.path];
    const original = imageUrl(row.path);
    const cover = imageUrl(row.thumbnail) ?? original;
    const index = cover ? images.push(original ?? cover) - 1 : -1;
    const title = [
      row.description,
      row.filename !== row.path && row.filename,
      row.path,
      row.thumbnail,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      ...row,
      cover,
      title,
      index,
      size: data instanceof ArrayBuffer ? formatBytes(data.byteLength, 1) : "",
    };
  });
  return { rows, images };
});
</script>

<template>
  <div class="resources">
    <nav v-if="resources.showGroups" aria-label="资产分组">
      <button
        type="button"
        :aria-pressed="selected === -1"
        @click="selectGroup(-1, $event)"
      >
        <LayoutGrid :size="16" />
        <span>全部资源</span>
        <small>{{ resources.rows.length }}</small>
      </button>
      <button
        v-for="(group, i) in resources.sections"
        :key="i"
        type="button"
        :aria-pressed="selected === i"
        :title="[group.name, group.description].filter(Boolean).join('\n')"
        @click="selectGroup(i, $event)"
      >
        <img v-if="imageUrl(group.icon)" :src="imageUrl(group.icon)" alt="" />
        <span v-else-if="group.emoji" aria-hidden="true">{{
          group.emoji
        }}</span>
        <Folder v-else :size="16" />
        <span>{{ group.name }}</span>
        <small>{{ group.rows.length }}</small>
      </button>
    </nav>
    <div :key="selected" class="list">
      <p v-if="section?.description">{{ section.description }}</p>
      <p v-if="!preview.rows.length">暂无资产</p>
      <ul aria-label="资源清单">
        <li v-for="(row, i) in preview.rows" :key="i" :title="row.title">
          <el-image
            v-if="row.cover"
            :src="row.cover"
            :alt="row.name"
            :preview-src-list="preview.images"
            :initial-index="row.index"
            preview-teleported
            fit="contain"
            loading="lazy"
          >
            <template #error><FileIcon :file-name="row.filename" /></template>
          </el-image>
          <FileIcon v-else :file-name="row.filename" :size="28" />
          <div class="info">
            <div class="heading">
              <strong>{{ row.name }}</strong>
              <small v-if="!section && resources.showGroups">{{
                row.group
              }}</small>
            </div>
            <small v-if="row.description || row.filename !== row.name">
              {{ row.description || row.filename }}
            </small>
          </div>
          <small v-if="row.size">{{ row.size }}</small>
          <small v-else class="missing">未随包附带</small>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.resources {
  display: flex;
  height: 100%;
  gap: 14px;
  font-size: 13px;
}
nav,
.list {
  overflow: auto;
  scrollbar-color: var(--scrollbar-thumb-color) transparent;
}
nav {
  flex: 0 0 176px;
  border-right: 1px solid var(--border-color);
  padding-right: 8px;
}
button {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
button:hover {
  background: color-mix(in srgb, var(--primary-color) 7%, transparent);
}
button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--primary-color) 13%, transparent);
  color: var(--primary-color);
}
img {
  width: 18px;
  height: 18px;
  object-fit: contain;
}
.list {
  flex: 1;
  min-width: 0;
}
p {
  margin: 6px 0;
  color: var(--text-color-secondary);
}
ul {
  margin: 0;
  padding: 0;
}
li {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 6px 4px;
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
.heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
strong,
.info > small,
button span,
.heading small {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.info > small {
  margin-top: 4px;
}
small {
  font-size: 12px;
  color: var(--text-color-secondary);
}
.missing {
  color: var(--el-color-warning);
}
@container (max-width: 510px) {
  .resources {
    flex-direction: column;
    gap: 6px;
  }
  nav {
    display: flex;
    flex: none;
    border: 0;
    padding: 0;
  }
  button {
    width: max-content;
    flex: none;
  }
}
</style>
