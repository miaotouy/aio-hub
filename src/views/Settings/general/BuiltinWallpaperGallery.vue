<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { useThemeAppearance } from "@/composables/useThemeAppearance";
import { useImageViewer } from "@/composables/useImageViewer";
import {
  BUILTIN_WALLPAPER_GROUPS,
  BUILTIN_WALLPAPERS,
  builtinByUrl,
  type BuiltinWallpaper,
} from "@/utils/builtinWallpapers";

const {
  appearanceSettings,
  currentWallpaper,
  selectBuiltinWallpaper,
  updateAppearanceSetting,
} = useThemeAppearance();
const viewer = useImageViewer();
const slideshow = computed(
  () => appearanceSettings.value.wallpaperMode === "slideshow"
);
const active = computed(() => builtinByUrl.get(currentWallpaper.value));
const autoSelect = computed({
  get: () => appearanceSettings.value.builtinWallpaperAutoSelectNew ?? true,
  set: (value: boolean) =>
    updateAppearanceSetting({ builtinWallpaperAutoSelectNew: value }),
});
const onlySelected = ref(false);
const expanded = ref(new Set([BUILTIN_WALLPAPER_GROUPS[0].id]));
function toggleGroup(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
}
function selected(item: BuiltinWallpaper) {
  return appearanceSettings.value.builtinWallpaperSelection?.[item.id] ?? true;
}
const count = computed(() => BUILTIN_WALLPAPERS.filter(selected).length);
const groups = computed(() =>
  BUILTIN_WALLPAPER_GROUPS.map((group) => {
    const checked = group.items.filter(selected);
    return {
      ...group,
      current: group.items.find((item) => item.id === active.value?.id),
      count: checked.length,
      visible: slideshow.value && onlySelected.value ? checked : group.items,
    };
  }).filter((group) => group.visible.length)
);
function setSelected(items: BuiltinWallpaper[], value: boolean | "invert") {
  const selection = { ...appearanceSettings.value.builtinWallpaperSelection };
  for (const item of items)
    selection[item.id] = value === "invert" ? !selected(item) : value;
  updateAppearanceSetting({ builtinWallpaperSelection: selection });
  if (!count.value) onlySelected.value = false;
}
function choose(item: BuiltinWallpaper) {
  if (slideshow.value && !selected(item)) viewer.show(item.url);
  else selectBuiltinWallpaper(item.filename);
}
</script>
<template>
  <div class="builtin-gallery">
    <template v-if="slideshow">
      <div class="gallery-row">
        <span>自动选择新增壁纸</span
        ><el-switch v-model="autoSelect" aria-label="自动选择新增壁纸" />
      </div>
      <div class="hint">更新时只影响新增图片，已取消的选择会保留。</div>
      <div class="gallery-row tools">
        <span aria-live="polite"
          >已选 {{ count }} / {{ BUILTIN_WALLPAPERS.length }}</span
        >
        <div class="actions">
          <button type="button" @click="setSelected(BUILTIN_WALLPAPERS, true)">
            全选
          </button>
          <button
            type="button"
            @click="setSelected(BUILTIN_WALLPAPERS, 'invert')"
          >
            反选
          </button>
          <button type="button" @click="setSelected(BUILTIN_WALLPAPERS, false)">
            清空
          </button>
          <button
            type="button"
            :disabled="!count"
            :aria-pressed="onlySelected"
            @click="onlySelected = !onlySelected"
          >
            只看已选
          </button>
        </div>
      </div>
      <div class="hint">
        {{
          count
            ? "勾选加入轮播，点击图片可跳转或预览。"
            : "轮播已停止，请至少选择一张壁纸。"
        }}
      </div>
    </template>
    <section v-for="group in groups" :key="group.id">
      <div class="gallery-row">
        <button
          type="button"
          class="fold"
          :aria-expanded="expanded.has(group.id)"
          @click="toggleGroup(group.id)"
        >
          <ChevronRight :size="15" />{{ group.name
          }}<span class="hint"
            >{{ slideshow ? group.count + " / " : ""
            }}{{ group.items.length }} 张</span
          ><span class="current" v-if="group.current && !expanded.has(group.id)"
            >· {{ group.current.name }}</span
          >
        </button>
        <button
          type="button"
          v-if="slideshow"
          @click="setSelected(group.items, group.count !== group.items.length)"
        >
          {{ group.count === group.items.length ? "取消本组" : "全选本组" }}
        </button>
      </div>
      <div class="grid" v-if="expanded.has(group.id)">
        <div class="tile" v-for="item in group.visible" :key="item.id">
          <button
            type="button"
            class="picture"
            :class="{ muted: slideshow && !selected(item) }"
            :aria-current="active?.id === item.id"
            @click="choose(item)"
          >
            <img :src="item.previewUrl" loading="lazy" alt="" />
            <span>{{ item.name }}</span>
          </button>
          <label v-if="slideshow" class="check"
            ><input
              type="checkbox"
              :checked="selected(item)"
              :aria-label="'轮播：' + item.name"
              @change="setSelected([item], !selected(item))"
          /></label>
        </div>
      </div>
    </section>
  </div>
</template>
<style scoped>
.builtin-gallery {
  margin-bottom: 22px;
  font-size: 14px;
  color: var(--text-color);
}
.gallery-row,
.actions,
.fold {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.gallery-row {
  justify-content: space-between;
}
.tools {
  margin-top: 10px;
  font-size: 13px;
}
.hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
section {
  border-top: 1px solid var(--border-color);
  padding-top: 6px;
  margin-top: 10px;
}
button {
  font: inherit;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  border-radius: 6px;
  padding: 5px 6px;
  font-size: 13px;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:not(:disabled):hover,
button[aria-pressed="true"],
.picture[aria-current="true"] {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--primary-color);
}
button[aria-pressed="true"],
.current,
.picture[aria-current="true"] {
  color: var(--primary-color);
}
.fold {
  font-size: 14px;
  font-weight: 500;
  padding-left: 0;
}
.fold[aria-expanded="true"] svg {
  transform: rotate(90deg);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(116px, 100%), 1fr));
  gap: 8px;
  margin-top: 6px;
}
.tile {
  position: relative;
  min-width: 0;
}
.picture {
  display: block;
  width: 100%;
  padding: 0;
  font-size: 12px;
  line-height: 24px;
  overflow: hidden;
}
.picture img {
  width: 100%;
  aspect-ratio: 16/9;
  object-fit: cover;
  display: block;
  border-radius: 6px;
}
.picture:is(:hover, [aria-current="true"]) img {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
.muted:not(:hover) img {
  opacity: 0.55;
}
.check {
  position: absolute;
  right: 3px;
  top: 3px;
  display: flex;
  padding: 5px;
  cursor: pointer;
  border-radius: 6px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.check input {
  margin: 0;
  width: 16px;
  height: 16px;
  accent-color: var(--primary-color);
  cursor: pointer;
}
</style>
