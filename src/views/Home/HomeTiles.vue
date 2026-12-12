<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<template>
  <VueDraggableNext
    class="tile-grid"
    :model-value="tiles"
    :style="{ maxWidth: `${gridWidth}px` }"
    handle=".tile-handle"
    :force-fallback="true"
    :animation="160"
    ghost-class="tile-ghost"
    @update:model-value="reorder"
  >
    <div
      v-for="({ tool, size }, index) in tiles"
      :key="tool.path"
      class="home-tile"
      :class="{ wide: size === 'wide' }"
    >
      <HomeToolMenu
        class="tile-menu"
        :detached="isDetached(tool.path)"
        @command="(command: string) => emit('toolCommand', command, tool)"
      >
        <button
          type="button"
          class="tile-launch"
          :title="tool.name"
          @click="emit('open', tool.path)"
        >
          <span class="tile-icon"><component :is="tool.icon" /></span>
          <span class="tile-label">
            <span class="tile-name">{{ tool.name }}</span>
            <span v-if="size === 'wide'" class="tile-description">{{
              tool.description
            }}</span>
          </span>
          <ExternalLink
            v-if="isDetached(tool.path)"
            class="tile-detached"
            :size="14"
            aria-label="已分离"
          />
        </button>
        <template #actions>
          <el-dropdown-item command="size">{{
            size === "wide" ? "改为小块" : "改为宽块"
          }}</el-dropdown-item>
          <el-dropdown-item command="toggle-pin">从首页移除</el-dropdown-item>
        </template>
      </HomeToolMenu>
      <div
        v-if="editing"
        class="tile-controls"
        role="group"
        :aria-label="tool.name"
      >
        <span class="tile-handle" title="拖动排序"
          ><GripVertical :size="16"
        /></span>
        <button
          type="button"
          title="前移"
          :disabled="index === 0"
          @click="move(index, -1)"
        >
          <ArrowLeft :size="15" />
        </button>
        <button
          type="button"
          title="后移"
          :disabled="index === tiles.length - 1"
          @click="move(index, 1)"
        >
          <ArrowRight :size="15" />
        </button>
        <button
          type="button"
          :title="size === 'wide' ? '改为小块' : '改为宽块'"
          @click="store.resizeHomeTile(tool.path)"
        >
          <Minimize2 v-if="size === 'wide'" :size="15" /><Maximize2
            v-else
            :size="15"
          />
        </button>
        <button
          type="button"
          title="从首页移除"
          @click="store.toggleHomeTile(tool.path)"
        >
          <Minus :size="15" />
        </button>
      </div>
    </div>
  </VueDraggableNext>
</template>

<script setup lang="ts">
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  GripVertical,
  Maximize2,
  Minimize2,
  Minus,
} from "lucide-vue-next";
import { computed } from "vue";
import HomeToolMenu from "./HomeToolMenu.vue";
import { VueDraggableNext } from "vue-draggable-next";
import type { ToolConfig } from "@/presentation/tools";
import type { HomeTile } from "@/utils/appSettings";
import { useToolsStore } from "@/stores/tools";

type VisibleTile = HomeTile & { tool: ToolConfig };
const props = defineProps<{
  tiles: VisibleTile[];
  editing: boolean;
  isDetached: (path: string) => boolean;
}>();
const emit = defineEmits<{
  open: [path: string];
  toolCommand: [command: string, tool: ToolConfig];
}>();
const store = useToolsStore();

// 不足一行时按实际占用的格数居中。拖拽只由整理状态下的手柄触发。
const gridWidth = computed(() => {
  const cells = props.tiles.reduce(
    (sum, tile) => sum + (tile.size === "wide" ? 2 : 1),
    0
  );
  return Math.min(cells, 5) * (166 + 12) - 12;
});

function reorder(tiles: VisibleTile[]) {
  store.reorderHomeTiles(tiles.map((tile) => tile.path));
}
function move(index: number, delta: number) {
  const sorted = [...props.tiles];
  const [item] = sorted.splice(index, 1);
  sorted.splice(index + delta, 0, item);
  reorder(sorted);
}
</script>

<style scoped>
.tile-grid {
  --tile-unit: 148px;
  display: grid;
  grid-template-columns: repeat(
    auto-fill,
    minmax(min(100%, var(--tile-unit)), 1fr)
  );
  grid-auto-rows: minmax(116px, auto);
  gap: 12px;
  width: 100%;
  margin: 12px auto;
}
.home-tile {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--card-bg);
  color: var(--text-color);
  border: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 14px;
  transition:
    border-color 0.16s,
    background-color 0.16s;
}
.home-tile:hover,
.home-tile:focus-within {
  border-color: var(--primary-color);
}
.home-tile.wide {
  grid-column: span 2;
  background: color-mix(in srgb, var(--primary-color) 12%, var(--card-bg));
}
.tile-menu {
  display: flex;
  flex: 1;
  min-width: 0;
  color: inherit;
}
.tile-launch {
  display: flex;
  flex: 1;
  min-width: 0;
  position: relative;
  flex-direction: column;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  padding: 18px;
  background: none;
  border: 0;
  border-radius: inherit;
  color: inherit;
  cursor: pointer;
  font: inherit;
}
.wide .tile-launch {
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  gap: 18px;
  padding: 20px;
}
.tile-icon {
  display: flex;
  flex: none;
  color: var(--primary-color);
  font-size: 30px;
  line-height: 1;
}
.tile-icon :deep(svg),
.tile-icon :deep(img) {
  width: 1em;
  height: 1em;
}
.wide .tile-icon {
  font-size: 38px;
}
.tile-label {
  min-width: 0;
  max-width: 100%;
}
.tile-name,
.tile-description {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.tile-name {
  font-size: 0.95rem;
  font-weight: 600;
  line-height: 1.4;
}
.tile-description {
  margin-top: 5px;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-color-light);
}
.tile-detached {
  position: absolute;
  top: 10px;
  right: 10px;
  color: var(--primary-color);
}
.tile-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  padding: 0 3px 7px;
  gap: 1px;
}
.tile-controls button,
.tile-handle {
  display: grid;
  place-items: center;
  width: 27px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  padding: 0;
  color: var(--text-color-light);
  background: transparent;
  cursor: pointer;
}
.tile-controls button:disabled {
  opacity: 0.35;
  cursor: default;
}
.tile-controls button:enabled:hover,
.tile-handle:hover {
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.tile-handle {
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.tile-ghost {
  opacity: 0.35;
}
@container home (max-height:560px) {
  .tile-grid {
    margin-block: 4px;
    grid-auto-rows: minmax(94px, auto);
  }
  .tile-launch,
  .wide .tile-launch {
    padding: 13px;
    gap: 10px;
  }
  .tile-description {
    -webkit-line-clamp: 1;
  }
}
@container tiles (width < 308px) {
  .home-tile.wide {
    grid-column: span 1;
  }
  .wide .tile-launch {
    padding: 14px;
    gap: 10px;
  }
  .wide .tile-icon {
    font-size: 26px;
  }
}
</style>
