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

<template>
  <div
    ref="page"
    class="home-page"
    :class="{ 'catalog-open': expanded, 'tile-search': searchingTiles }"
  >
    <div class="home-toolbar">
      <button
        v-if="hasTiles && catalogVisible"
        type="button"
        class="home-action"
        @click="showTiles"
      >
        <ChevronDown :size="16" /> 显示磁贴 · {{ tiles.length }}
      </button>
      <button
        v-else-if="hasTiles"
        type="button"
        class="home-action tile-edit-action"
        :aria-pressed="editing"
        @click="editing = !editing"
      >
        <Check v-if="editing" :size="18" />
        <PencilLine v-else :size="18" />
        <span>{{ editing ? "完成" : "整理磁贴" }}</span>
      </button>
      <HomeOptions ref="options" />
    </div>
    <div ref="viewport" class="home-viewport">
      <div
        ref="main"
        class="home-main"
        :style="searchingTiles ? { marginTop: `${tileOffset}px` } : undefined"
      >
        <HomeDoodle
          v-if="settings.showHomeDoodle !== false"
          v-show="!expanded"
        />
        <HomeToolSearch v-model="searchText" />
        <HomeTiles
          v-if="!catalogVisible"
          :tiles="tiles"
          :editing="editing"
          :is-detached="isDetached"
          @open="launch"
          @tool-command="handleToolCommand"
        />
      </div>
    </div>
    <HomeToolCatalog
      v-if="catalogVisible"
      class="catalog"
      :tools="visibleTools"
      :search-text="searchText"
      :is-detached="isDetached"
      :is-tool-pinned="isToolPinned"
      @tool-click="launch($event, false)"
      @toggle-pin="toolsStore.toggleHomeTile"
      @tool-command="handleToolCommand"
      @go-settings="router.push('/settings')"
    />
    <div v-else class="catalog-footer">
      <div class="catalog-divider">
        <button class="home-action" type="button" @click="expanded = true">
          <ChevronUp :size="17" /> 全部工具
          <span>{{ visibleTools.length }}</span>
        </button>
      </div>
      <div v-if="preview.length" class="tool-preview">
        <HomeToolMenu
          v-for="tool in preview"
          :key="tool.path"
          class="preview-menu"
          :detached="isDetached(tool.path)"
          @command="handleToolCommand($event, tool)"
        >
          <button type="button" :title="tool.name" @click="launch(tool.path)">
            <component :is="tool.icon" /><span>{{ tool.name }}</span>
          </button>
        </HomeToolMenu>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { Check, ChevronDown, ChevronUp, PencilLine } from "lucide-vue-next";
import { useRouter } from "vue-router";
import { usePageActivity } from "@/composables/usePageActivity";
import { detachByClick } from "@/composables/useDetachable";
import type { ToolConfig } from "@/presentation/tools";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { useToolsStore } from "@/stores/tools";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import HomeOptions from "./Home/HomeOptions.vue";
import HomeTiles from "./Home/HomeTiles.vue";
import HomeToolMenu from "./Home/HomeToolMenu.vue";
import HomeToolCatalog from "./Home/HomeToolCatalog.vue";
import HomeToolSearch from "./Home/HomeToolSearch.vue";
import HomeDoodle from "./Home/HomeDoodle.vue";

const router = useRouter();
const toolsStore = useToolsStore();
const appSettingsStore = useAppSettingsStore();
const detachedManager = useDetachedManager();
const errorHandler = createModuleErrorHandler("HomePage");
const active = usePageActivity();
const settings = computed(() => appSettingsStore.settings);
const page = ref<HTMLElement>();
const viewport = ref<HTMLElement>();
const main = ref<HTMLElement>();
const tileOffset = ref(0);
const searchText = ref("");
const editing = ref(false);
const options = ref<InstanceType<typeof HomeOptions>>();
const getToolIdFromPath = (path: string): string =>
  path.substring(1).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const isDetached = (path: string) =>
  detachedManager.isDetached(getToolIdFromPath(path));
const isToolPinned = (path: string) => toolsStore.pinnedPaths.has(path);
const visibleTools = computed(() =>
  toolsStore.orderedTools.filter(
    (tool) =>
      settings.value.toolsVisible?.[getToolIdFromPath(tool.path)] !== false
  )
);
const tiles = computed(() => {
  const tools = new Map(visibleTools.value.map((tool) => [tool.path, tool]));
  return toolsStore.homeTiles.flatMap((tile) => {
    const tool = tools.get(tile.path);
    return tool ? [{ ...tile, tool }] : [];
  });
});
const hasTiles = computed(() => tiles.value.length > 0);
const preview = computed(() =>
  settings.value.homeCatalogMode === "preview"
    ? visibleTools.value.filter((tool) => !isToolPinned(tool.path)).slice(0, 5)
    : []
);

// 主窗口在设置、旧记录和工具注册完成后挂载。只在进入首页或改变偏好时应用默认值。
const expanded = ref(false);
const searching = computed(() => !!searchText.value.trim());
const searchingTiles = computed(() => searching.value && !expanded.value);
const catalogVisible = computed(() => expanded.value || searching.value);
let tileScroll = 0;
watch(
  [active, () => settings.value.homeCatalogMode],
  ([current, mode]) => {
    if (!current) return;
    searchText.value = "";
    editing.value = false;
    expanded.value = mode === "expanded" || !hasTiles.value;
    tileScroll = 0;
    if (viewport.value) viewport.value.scrollTop = 0;
  },
  { immediate: true }
);
watch([hasTiles, searching], ([has, query]) => {
  if (!has && !query) expanded.value = true;
});
watch(catalogVisible, async (open) => {
  if (open) {
    editing.value = false;
    tileScroll = viewport.value?.scrollTop ?? 0;
    // 磁贴卸载后居中留白会改变，先记下标题和搜索框在视口中的位置。
    if (searchingTiles.value && main.value && viewport.value) {
      tileOffset.value =
        main.value.getBoundingClientRect().top -
        viewport.value.getBoundingClientRect().top;
    }
  }
  await nextTick();
  if (viewport.value) viewport.value.scrollTop = open ? 0 : tileScroll;
});
function showTiles() {
  searchText.value = "";
  expanded.value = false;
}

useEventListener(window, "keydown", (event) => {
  if (
    !active.value ||
    event.key !== "Escape" ||
    event.isComposing ||
    event.defaultPrevented ||
    event.repeat
  )
    return;
  if (options.value?.dismiss?.()) {
    event.preventDefault();
    return;
  }
  if (
    event.target instanceof Element &&
    event.target !== document.body &&
    !page.value?.contains(event.target)
  )
    return;
  if (searchText.value) searchText.value = "";
  else if (editing.value) editing.value = false;
  else if (expanded.value && hasTiles.value) showTiles();
  else return;
  event.preventDefault();
});

// 目录卡片由 RouterLink 导航，磁贴和预览按钮走相同的窗口与标签处理。
async function launch(path: string, navigate = true) {
  if (isDetached(path)) {
    await detachedManager.focusWindow(getToolIdFromPath(path));
    return;
  }
  toolsStore.addRecentTool(path);
  toolsStore.openTool(path);
  if (navigate) await router.push(path);
}

async function handleToolCommand(command: string, tool: ToolConfig) {
  if (command === "toggle-pin") return toolsStore.toggleHomeTile(tool.path);
  if (command === "size") return toolsStore.resizeHomeTile(tool.path);

  const toolId = getToolIdFromPath(tool.path);
  if (command === "detach") {
    const opened = await detachByClick({
      id: toolId,
      displayName: tool.name,
      type: "tool",
      width: 900,
      height: 700,
    });
    if (opened) {
      toolsStore.closeTool(tool.path);
      toolsStore.addRecentTool(tool.path);
    } else {
      customMessage.error(`无法在新窗口中打开${tool.name}`);
    }
    return;
  }
  if (command !== "cancel") return;
  try {
    const success = await detachedManager.closeWindow(toolId);
    if (success) {
      customMessage.success("已取消分离");
    } else {
      customMessage.error("取消分离失败");
    }
  } catch (error) {
    errorHandler.error(error, "取消分离时出错");
  }
}

onMounted(() => detachedManager.initialize());
</script>

<style scoped>
.home-page {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  text-align: center;
  overflow: hidden;
  container: home / size;
  box-sizing: border-box;
}
.home-toolbar {
  align-self: flex-end;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px 0;
  z-index: 2;
}
.home-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 13px;
  height: 38px;
  font: inherit;
  font-size: 0.87rem;
  cursor: pointer;
  border-radius: 12px;
  color: var(--text-color);
  border: var(--border-width) solid var(--border-color);
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  transition:
    border-color 0.15s,
    color 0.15s;
}
.home-action:hover,
.home-action[aria-pressed="true"],
.home-action:focus-visible,
.tool-preview button:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
}
.tile-edit-action {
  display: inline-grid;
  grid-template-columns: 18px 0fr;
  gap: 0;
  min-width: 38px;
  padding-inline: 9px;
}
.tile-edit-action span {
  overflow: hidden;
  white-space: nowrap;
  text-indent: 7px;
}
.tile-edit-action:is(:hover, :focus-visible) {
  grid-template-columns: 18px 1fr;
}
.home-viewport {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  padding: 0 24px;
  scrollbar-gutter: stable both-edges;
}
.home-main {
  display: flex;
  flex-direction: column;
  flex: none;
  gap: 18px;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  margin: auto;
  padding: 14px 0 24px;
  container: tiles / inline-size;
}
.tile-search .home-viewport {
  flex: 0 1 auto;
  justify-content: flex-end;
  overflow: hidden;
}
.tile-search .home-main {
  margin-bottom: 0;
}
.tile-search .catalog {
  min-height: min(40cqh, 240px);
  animation: none;
}
.catalog-open .home-viewport {
  flex: none;
  overflow: visible;
}
.catalog-open .home-main {
  padding: 6px 0 22px;
}
.catalog {
  flex: 1;
  min-height: 0;
}
.catalog-footer {
  flex: none;
  box-sizing: border-box;
  width: min(100%, 928px);
  padding: 12px 24px 22px;
  margin: 0 auto;
}
.catalog-divider {
  display: flex;
  align-items: center;
  gap: 16px;
}
.catalog-divider::before,
.catalog-divider::after {
  content: "";
  height: 1px;
  background: var(--border-color);
  flex: 1;
}
.catalog-divider span {
  font-size: 0.78rem;
  color: var(--text-color-light);
}
.tool-preview {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin-top: 14px;
}
.preview-menu {
  min-width: 0;
}
.tool-preview button {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 9px;
  cursor: pointer;
  padding: 12px;
  min-width: 0;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 10px;
  color: var(--text-color);
  font: inherit;
  font-size: 0.83rem;
}
.tool-preview button :deep(svg),
.tool-preview button :deep(img) {
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--primary-color);
}
.tool-preview span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@container home (min-width:1020px) {
  .catalog-open .home-viewport {
    margin-top: -41px;
    padding-inline: 205px;
  }
  .catalog-open .home-main {
    padding-top: 0;
  }
}
@container home (max-width:850px) {
  .tool-preview {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .preview-menu:nth-child(n + 5) {
    display: none;
  }
}
@container home (max-width:680px) {
  .tool-preview {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .preview-menu:nth-child(n + 4) {
    display: none;
  }
}
@container home (max-width:510px) {
  .tool-preview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .preview-menu:nth-child(n + 3) {
    display: none;
  }
}
@container home (max-height:560px) {
  .home-main {
    gap: 10px;
    padding-block: 4px 12px;
  }
  .home-main :deep(.home-doodle-container) {
    min-height: 0;
    padding: 0;
  }
  .home-main :deep(.doodle-text) {
    font-size: 2.2rem;
  }
  .tool-preview {
    display: none;
  }
  .catalog-footer {
    padding-block: 6px 10px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .tile-edit-action {
    transition-property: border-color, color, grid-template-columns;
  }
  .catalog,
  .catalog-footer {
    animation: reveal 0.2s ease-out;
  }
  @keyframes reveal {
    from {
      opacity: 0.4;
      transform: translateY(30px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
}
</style>
