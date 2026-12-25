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
import { ref, watch, type ComponentPublicInstance } from "vue";
import { useRouter, useRoute } from "vue-router";
import { useResizeObserver } from "@vueuse/core";
import { Promotion, Close } from "@element-plus/icons-vue";
import { Puzzle } from "lucide-vue-next";
import { VueDraggableNext } from "vue-draggable-next";
import type { ToolConfig } from "@/presentation/tools";
import { useToolsStore } from "@/stores/tools";
import { useDetachable } from "../composables/useDetachable";

interface Props {
  collapsed?: boolean;
  toolsVisible: Record<string, boolean>;
  isDetached: (id: string) => boolean;
}

const props = withDefaults(defineProps<Props>(), {
  collapsed: false,
});

const emit = defineEmits<{
  (e: "select", key: string): void;
}>();

const router = useRouter();
const route = useRoute();
const toolsStore = useToolsStore();
const { startDetaching, detachByClick } = useDetachable();

// 从路径提取工具 ID
const getToolIdFromPath = (path: string): string => {
  return path
    .substring(1)
    .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
};

// 使用 ref 管理拖拽列表，参考 PipelineConfig.vue 的模式
const displayTools = ref<ToolConfig[]>([]);

// 同步 store 数据到本地 ref
watch(
  [() => toolsStore.openedToolPaths, () => props.toolsVisible],
  () => {
    displayTools.value = toolsStore.openedToolPaths
      .map((path) => toolsStore.tools.find((t) => t.path === path))
      .filter(
        (tool): tool is ToolConfig =>
          !!tool && !props.isDetached(getToolIdFromPath(tool.path))
      );
  },
  { immediate: true, deep: true }
);

// 拖拽结束处理
const onDragEnd = () => {
  isDragging.value = false;
  // 更新 store 中的顺序
  const newPaths = displayTools.value.map((t) => t.path);
  toolsStore.setOpenedToolPaths(newPaths);
};

const handleSelect = (key: string) => {
  router.push(key);
  emit("select", key);
};

const isDragging = ref(false);

const onDragStart = () => {
  isDragging.value = true;
};

const handleDragStart = (event: MouseEvent, tool: ToolConfig) => {
  // 这里保留原有的分离逻辑
  const startX = event.screenX;
  const startY = event.screenY;

  const onMouseMove = (moveEvent: MouseEvent) => {
    const deltaX = moveEvent.screenX - startX;
    const deltaY = moveEvent.screenY - startY;

    // 如果水平位移超过阈值且大于垂直位移，触发分离
    if (deltaX > 40 && Math.abs(deltaX) > Math.abs(deltaY)) {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);

      startDetaching({
        id: getToolIdFromPath(tool.path),
        displayName: tool.name,
        type: "tool",
        width: 900,
        height: 700,
        mouseX: moveEvent.screenX,
        mouseY: moveEvent.screenY,
        onClickInstead: () => {
          router.push(tool.path);
          emit("select", tool.path);
        },
      });
    }
  };

  const onMouseUp = () => {
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
  };

  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", onMouseUp);
};

const handleDetachByClick = async (tool: ToolConfig) => {
  const success = await detachByClick({
    id: getToolIdFromPath(tool.path),
    displayName: tool.name,
    type: "tool",
    width: 900,
    height: 700,
  });

  if (success) {
    // 分离后，从已打开列表中移除
    toolsStore.closeTool(tool.path);

    if (route.path === tool.path) {
      router.push("/");
      emit("select", "/");
    }
  }
};

const handleCloseTool = async (event: MouseEvent, toolPath: string) => {
  event.preventDefault();
  event.stopPropagation();

  // 如果关闭的是当前正在查看的工具，先跳转回主页，再关闭标签
  // 这样可以避免 App.vue 的路由监听器在跳转过程中又把标签加回来
  if (route.path === toolPath) {
    await router.push("/");
    emit("select", "/");
  }

  toolsStore.closeTool(toolPath);
};

// 标签区滚动遮罩：按距两端的剩余滚动距离设置边缘透明度，渐隐随滚动平滑出现
const MASK_FADE_DISTANCE = 30;
const tabsScrollRef = ref<HTMLElement | null>(null);
const tabsListRef = ref<ComponentPublicInstance | null>(null);

const getEdgeMaskAlpha = (distance: number) =>
  1 - Math.min(Math.max(distance, 0) / MASK_FADE_DISTANCE, 1);

const updateScrollMasks = () => {
  const el = tabsScrollRef.value;
  if (!el) return;
  const { scrollTop, scrollHeight, clientHeight } = el;
  const topAlpha = getEdgeMaskAlpha(scrollTop);
  const bottomAlpha = getEdgeMaskAlpha(scrollHeight - scrollTop - clientHeight);

  el.style.setProperty("--top-mask-alpha", String(topAlpha));
  el.style.setProperty("--bottom-mask-alpha", String(bottomAlpha));
  // 无需渐隐时不挂 mask，避免拖拽排序的跟随元素被裁切
  el.toggleAttribute("data-scroll-fade", topAlpha < 1 || bottomAlpha < 1);
};

// 视口尺寸与标签数量变化都会改变可滚动范围；折叠切换时 el-menu 会重建节点，ref 变化后自动重新监听
useResizeObserver([tabsScrollRef, tabsListRef], updateScrollMasks);
</script>

<template>
  <el-menu
    :default-active="route.path"
    class="sidebar-menu-component"
    :collapse="collapsed"
    @select="handleSelect"
  >
    <el-menu-item index="/">
      <span class="icon-wrapper">
        <i-ep-home-filled />
      </span>
      <template #title>
        <span class="menu-item-title-text">主页</span>
      </template>
    </el-menu-item>
    <el-menu-item index="/extensions">
      <span class="icon-wrapper">
        <Puzzle />
      </span>
      <template #title>
        <span class="menu-item-title-text">扩展</span>
      </template>
    </el-menu-item>

    <!-- 已打开的工具标签：在独立区域内滚动，主页与扩展保持固定 -->
    <div
      ref="tabsScrollRef"
      class="menu-tabs-scroll"
      @scroll="updateScrollMasks"
    >
      <VueDraggableNext
        ref="tabsListRef"
        v-model="displayTools"
        :animation="200"
        :force-fallback="true"
        :delay="120"
        :delay-on-touch-only="false"
        :touch-start-threshold="5"
        ghost-class="ghost-item"
        chosen-class="chosen-item"
        drag-class="drag-item"
        item-key="path"
        @start="onDragStart"
        @end="onDragEnd"
        class="draggable-container"
      >
        <div v-for="tool in displayTools" :key="tool.path">
          <el-tooltip
            :key="tool.path"
            effect="dark"
            :content="
              tool.name + '【长按可上下拖动调整顺序，右键可分离或关闭】'
            "
            placement="right"
            :disabled="!collapsed"
            :hide-after="0"
            :show-after="500"
          >
            <el-menu-item
              :index="tool.path"
              class="draggable-menu-item"
              style="padding: 0"
              @mousedown.left="handleDragStart($event, tool)"
            >
              <el-dropdown
                :persistent="false"
                trigger="contextmenu"
                placement="bottom-start"
                style="width: 100%; height: 100%"
              >
                <span class="menu-item-trigger">
                  <span class="icon-wrapper">
                    <component :is="tool.icon" />
                  </span>
                  <template v-if="!collapsed">
                    <span class="menu-item-title-text">{{ tool.name }}</span>
                    <el-icon
                      class="close-tab-btn"
                      @click.stop="handleCloseTool($event, tool.path)"
                      @mousedown.stop
                    >
                      <Close />
                    </el-icon>
                  </template>
                </span>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item @click="handleDetachByClick(tool)">
                      <el-icon><Promotion /></el-icon>
                      <span>在新窗口中打开</span>
                    </el-dropdown-item>
                    <el-dropdown-item
                      divided
                      @click="handleCloseTool($event, tool.path)"
                    >
                      <el-icon><Close /></el-icon>
                      <span>关闭标签页</span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </el-menu-item>
          </el-tooltip>
        </div>
      </VueDraggableNext>
    </div>
  </el-menu>
</template>

<style scoped>
.sidebar-menu-component {
  display: flex;
  flex-direction: column;
  height: 100%;
  border-right: none;
  background-color: transparent;
}

/* 主页、扩展固定在顶部，不随标签区压缩 */
.sidebar-menu-component > .el-menu-item {
  flex-shrink: 0;
}

.menu-tabs-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  -ms-overflow-style: none;
  scrollbar-width: none;
}

.menu-tabs-scroll::-webkit-scrollbar {
  display: none;
}

/* mask 直接控制内容透明度，半透明与毛玻璃背景下同样能正确渐隐 */
.menu-tabs-scroll[data-scroll-fade] {
  --mask-height: 30px;
  -webkit-mask-image: linear-gradient(
    to bottom,
    rgba(0, 0, 0, var(--top-mask-alpha, 1)) 0%,
    black var(--mask-height),
    black calc(100% - var(--mask-height)),
    rgba(0, 0, 0, var(--bottom-mask-alpha, 1)) 100%
  );
  mask-image: linear-gradient(
    to bottom,
    rgba(0, 0, 0, var(--top-mask-alpha, 1)) 0%,
    black var(--mask-height),
    black calc(100% - var(--mask-height)),
    rgba(0, 0, 0, var(--bottom-mask-alpha, 1)) 100%
  );
}

.draggable-menu-item {
  cursor: move;
  user-select: none;
}

.draggable-menu-item:active {
  opacity: 0.7;
}

.draggable-menu-item :deep(.el-dropdown) {
  color: inherit;
  min-width: 0;
}
.menu-item-trigger {
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  padding: 0 20px;
  box-sizing: border-box;
}

.el-menu--collapse .menu-item-trigger {
  justify-content: center;
  padding: 0;
}

.menu-item-title-text {
  flex: 1;
  margin-left: 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: inherit;
  line-height: 1.5;
  padding-bottom: 2px;
}

.close-tab-btn {
  opacity: 0;
  width: 16px;
  height: 16px;
  margin-left: 4px;
  transition: all 0.2s;
  color: var(--text-color-light);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.draggable-menu-item:hover .close-tab-btn {
  opacity: 1;
}

.close-tab-btn:hover {
  color: var(--el-color-danger);
}

.icon-wrapper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  font-size: 18px;
  line-height: 1;
  color: inherit;
  flex-shrink: 0;
  vertical-align: middle;
}

.icon-wrapper :deep(svg),
.icon-wrapper :deep(img) {
  display: block;
  width: 1em;
  height: 1em;
  flex-shrink: 0;
}

/* 拖拽排序样式 */
.ghost-item {
  opacity: 0.5;
  background-color: var(--primary-color-light);
}

.chosen-item {
  box-shadow: 0 0 8px rgba(0, 0, 0, 0.15);
}

.drag-item {
  opacity: 0.8;
  cursor: grabbing;
}
</style>

<style>
/* 继承 MainSidebar 的全局菜单样式 */
.sidebar-menu-component.el-menu {
  background-color: transparent !important;
}

.sidebar-menu-component .el-menu-item {
  color: var(--sidebar-text) !important;
}

.sidebar-menu-component .el-menu-item:hover {
  background-color: var(--primary-color-light) !important;
}

.sidebar-menu-component .el-menu-item.is-active {
  background-color: var(
    --shell-selected,
    rgba(var(--primary-color-rgb), 0.08)
  ) !important;
  color: var(--primary-color) !important;
  font-weight: 500;
}

.sidebar-menu-component .el-menu-item {
  position: relative;
}

.sidebar-menu-component .el-menu-item::before {
  content: "";
  position: absolute;

  top: 50%;
  transform: translateY(-50%) scaleY(0);
  transform-origin: center;
  height: 60%;
  width: 3px;
  background-color: var(--primary-color);

  transition:
    transform 0.2s ease,
    opacity 0.2s ease;
  opacity: 0;

  inset-inline-start: 4px;
  border-radius: 99px;
  pointer-events: none;
}

.sidebar-menu-component .el-menu-item:hover::before {
  transform: translateY(-50%) scaleY(0.4);
  opacity: 0.5;
}

.sidebar-menu-component .el-menu-item.is-active::before {
  transform: translateY(-50%) scaleY(1);
  opacity: 1;
  box-shadow: 0 0 8px color-mix(in srgb, var(--primary-color) 40%, transparent);
}

/* 修复收起时菜单图标不居中的问题 */
.el-menu--collapse.sidebar-menu-component .el-menu-item > div {
  justify-content: center;
}
</style>
