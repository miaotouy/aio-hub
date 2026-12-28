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
import { ref, computed, onMounted } from "vue";
import { getCurrentWebviewWindow } from "@/platform/native/webview-window";
import { closeDetachedWindow } from "@/platform";
import { platform } from "@/platform/native/os";
import { getDetachableComponentConfig } from "@/config/detachable-components";
import type { DetachableConfig } from "@/composables/useDetachable";
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  ChevronRight,
  GripVertical,
  CornerDownLeft,
  Pin,
  ExternalLink,
  Minus,
  Plus,
} from "lucide-vue-next";

const logger = createModuleLogger("ComponentHeader");
const errorHandler = createModuleErrorHandler("ComponentHeader");

interface Props {
  id?: string;
  position?: "top" | "bottom" | "left" | "right" | "inline";
  collapsible?: boolean;
  title?: string;
  dragMode?: "window" | "detach";
  showActions?: boolean;
  metadata?: Record<string, any>;
  beforeReattach?: () => Promise<void>;
}

interface Emits {
  (e: "reattach"): void;
  (e: "detach"): void;
  (e: "mousedown", event: MouseEvent): void;
}

const props = withDefaults(defineProps<Props>(), {
  position: "top",
  collapsible: true,
  dragMode: "window",
  showActions: true,
});

const emit = defineEmits<Emits>();
const headerRef = ref<HTMLElement | null>(null);
const isCollapsed = ref(false);
const showMenu = ref(false);
const isPinned = ref(false);
const isMac = ref(false);

onMounted(async () => {
  // 仅在悬浮窗模式下检查置顶状态
  if (props.dragMode === "window") {
    try {
      const win = getCurrentWebviewWindow();
      isPinned.value = await win.isAlwaysOnTop();
    } catch (error) {
      errorHandler.handle(error, {
        userMessage: "获取窗口置顶状态失败",
        showToUser: false,
      });
    }
  }

  // 检查平台以应用特定逻辑
  try {
    const plat = await platform();
    isMac.value = plat === "macos";
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "检查操作系统平台失败",
      showToUser: false,
    });
  }
});

const positionClasses = computed(() => ({
  [`position-${props.position}`]: true,
  collapsed: isCollapsed.value,
}));

const tooltipPlacement = computed(() => {
  switch (props.position) {
    case "top":
      return "bottom";
    case "inline":
    case "bottom":
      return "top";
    case "left":
      return "right";
    case "right":
      return "left";
    default:
      return "bottom";
  }
});

const menuLabel = computed(() =>
  props.position === "inline" ? "悬浮窗菜单" : "菜单"
);
const pinLabel = computed(() => (isPinned.value ? "取消置顶" : "置顶窗口"));

const dragTooltip = computed(() => {
  return props.dragMode === "window"
    ? "拖拽以移动窗口"
    : "拖拽以分离，可在悬浮窗打开";
});

const toggleCollapse = () => {
  if (props.collapsible) {
    isCollapsed.value = !isCollapsed.value;
  }
};

const handleReattach = async () => {
  try {
    await props.beforeReattach?.();
    logger.info("请求重新附着到主窗口");
    const currentWindow = getCurrentWebviewWindow();
    // 使用统一的关闭命令，它会自动处理重新附着事件
    await closeDetachedWindow(currentWindow.label);
    emit("reattach");
  } catch (error) {
    errorHandler.error(error, "重新附着失败");
  }
};

const togglePin = async () => {
  try {
    const win = getCurrentWebviewWindow();
    const newPinStatus = !isPinned.value;

    logger.info("准备切换窗口置顶状态", {
      currentStatus: isPinned.value,
      targetStatus: newPinStatus,
      windowLabel: win.label,
    });

    await win.setAlwaysOnTop(newPinStatus);
    isPinned.value = newPinStatus;

    logger.info("窗口置顶状态已更新", { newStatus: newPinStatus });
  } catch (error: any) {
    errorHandler.error(error, "切换窗口置顶失败");
  } finally {
    closeMenu();
  }
};

const handleMenuDetach = () => {
  closeMenu();
  emit("detach");
};

const toggleMenu = () => {
  showMenu.value = !showMenu.value;
};

const closeMenu = () => {
  showMenu.value = false;
};

const handleMenuReattach = async () => {
  closeMenu();
  await handleReattach();
};

const startWindowDrag = async (event: MouseEvent) => {
  if (event.button !== 0 || event.detail > 1) return;

  try {
    const win = getCurrentWebviewWindow();
    await win.startDragging();
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "启动窗口拖拽失败",
      showToUser: false,
    });
  }
};

const handleDragInteraction = (event: MouseEvent) => {
  if (props.dragMode === "window") {
    startWindowDrag(event);
    return;
  }

  if (props.dragMode !== "detach") return;

  if (isMac.value) {
    // 在 macOS 上，禁用 rdev 拖拽，将 mousedown 视为直接分离
    logger.info("在 macOS 上检测到拖拽交互，触发直接分离。");
    emit("detach");
  } else {
    // 在其他平台上，启动 rdev 拖拽会话
    emit("mousedown", event);
  }
};
/**
 * 获取当前组件的分离配置
 * 供父组件在触发分离时使用
 * @param event 可选的鼠标事件。如果未提供，则使用组件中心点作为起始位置。
 */
const getDetachableConfig = (event?: MouseEvent): DetachableConfig => {
  // 优先使用事件目标，否则使用组件根元素
  const el = (event?.currentTarget as HTMLElement) || headerRef.value;
  const rect = el
    ? el.getBoundingClientRect()
    : { width: 0, height: 0, left: 0, top: 0 };
  const componentConfig = getDetachableComponentConfig(props.id || "");

  return {
    id: props.id || "",
    displayName: props.title || "",
    type: "component",
    width: rect.width,
    height: rect.height,
    // 如果有事件则使用事件坐标，否则使用元素中心点
    mouseX: event ? event.screenX : window.screenX + rect.left + rect.width / 2,
    mouseY: event ? event.screenY : window.screenY + rect.top + rect.height / 2,
    handleOffsetX: event ? event.clientX - rect.left : rect.width / 2,
    handleOffsetY: event ? event.clientY - rect.top : rect.height / 2,
    disableNativeResize: componentConfig?.disableNativeResize,
  };
};

defineExpose({
  getDetachableConfig,
});
</script>

<template>
  <div ref="headerRef" class="component-header" :class="positionClasses">
    <!-- Drag and Title Area -->
    <el-tooltip
      :content="dragTooltip"
      :placement="tooltipPlacement"
      :show-arrow="false"
      :offset="10"
      :enterable="false"
      :show-after="500"
    >
      <div
        class="drag-area"
        :class="{ 'window-drag-mode': dragMode === 'window' }"
        :data-tauri-drag-region="dragMode === 'window' ? '' : null"
        @mousedown="handleDragInteraction"
      >
        <slot name="drag-region">
          <div class="drag-handle">
            <slot>
              <span v-if="title" class="title">{{ title }}</span>
              <GripVertical v-else-if="position === 'inline'" :size="16" />
              <i-ep-rank v-else class="drag-icon" />
            </slot>
          </div>
        </slot>
      </div>
    </el-tooltip>

    <!-- Actions -->
    <div v-if="showActions" class="actions">
      <!-- Collapse Button -->
      <template v-if="collapsible">
        <el-tooltip
          :content="isCollapsed ? '展开' : '收起'"
          :placement="tooltipPlacement"
          :show-arrow="false"
          :offset="10"
          :enterable="false"
          :show-after="500"
        >
          <button @click="toggleCollapse" class="action-btn">
            <Minus v-if="!isCollapsed" :size="16" :stroke-width="2.5" />
            <Plus v-else :size="16" :stroke-width="2.5" />
          </button>
        </el-tooltip>
      </template>

      <!-- Menu Button -->
      <div class="menu-container" @keydown.esc="closeMenu">
        <el-tooltip
          :content="menuLabel"
          :placement="tooltipPlacement"
          :show-arrow="false"
          :offset="10"
          :enterable="false"
          :show-after="500"
        >
          <button
            type="button"
            :aria-label="menuLabel"
            :aria-expanded="showMenu"
            @click="toggleMenu"
            class="action-btn"
            :class="{ active: showMenu }"
          >
            <ChevronRight v-if="position === 'inline'" />
            <i-ep-menu v-else />
          </button>
        </el-tooltip>

        <!-- Expanded Icon Buttons -->
        <transition name="menu-expand">
          <div v-if="showMenu" class="expanded-menu" @click.stop>
            <!-- 分离模式下的按钮 -->
            <template v-if="dragMode === 'window'">
              <el-tooltip
                content="回归主窗口"
                :placement="tooltipPlacement"
                :show-arrow="false"
                :offset="10"
                :enterable="false"
                :show-after="500"
              >
                <button
                  aria-label="回归主窗口"
                  @click="handleMenuReattach"
                  class="action-btn menu-action-btn"
                >
                  <CornerDownLeft :size="16" />
                  <span v-if="position === 'inline'">回归主窗口</span>
                </button>
              </el-tooltip>
              <el-tooltip
                :content="pinLabel"
                :placement="tooltipPlacement"
                :show-arrow="false"
                :offset="10"
                :enterable="false"
                :show-after="500"
              >
                <button
                  :aria-label="pinLabel"
                  @click="togglePin"
                  class="action-btn menu-action-btn"
                  :class="{ pinned: isPinned }"
                >
                  <Pin :size="16" :fill="isPinned ? 'currentColor' : 'none'" />
                  <span v-if="position === 'inline'">{{ pinLabel }}</span>
                </button>
              </el-tooltip>
            </template>
            <!-- 内嵌模式下的按钮 -->
            <template v-else>
              <el-tooltip
                content="悬浮窗化"
                :placement="tooltipPlacement"
                :show-arrow="false"
                :offset="10"
                :enterable="false"
                :show-after="500"
              >
                <button
                  aria-label="悬浮窗化"
                  @click="handleMenuDetach"
                  class="action-btn menu-action-btn"
                >
                  <ExternalLink :size="16" />
                  <span v-if="position === 'inline'">悬浮窗化</span>
                </button>
              </el-tooltip>
            </template>
          </div>
        </transition>
        <div v-if="showMenu" class="menu-backdrop" @click="closeMenu"></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.component-header {
  display: flex;
  /* 移除固定背景和毛玻璃，交给父容器控制 */
  background: transparent;
  color: var(--text-color);
  user-select: none;
  transition: background 0.2s ease;
  z-index: 1000;
  -webkit-app-region: no-drag;
}

/* --- Layout Variants --- */
.position-top,
.position-bottom {
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
  padding: 2px 8px;
  gap: 4px;
}

/* .position-top { */
/* 移除默认边框和圆角，由使用方决定是否需要 */
/* } */
/* .position-bottom { */
/* 移除默认边框和圆角 */
/* } */

.position-left,
.position-right {
  flex-direction: column;
  justify-content: flex-start;
  align-items: center;
  padding: 8px 4px;
}

/* .position-left { */
/* 移除默认边框和圆角 */
/* } */
/* .position-right { */
/* 移除默认边框和圆角 */
/* } */

/* --- Drag Area --- */
.drag-area {
  flex-shrink: 0;
  cursor: move;
}

/* 只在窗口拖动模式下启用 webkit-app-region */
.drag-area.window-drag-mode {
  -webkit-app-region: drag;
}
.position-top .drag-area,
.position-bottom .drag-area {
  flex-grow: 1;
  min-width: 0;
}
.position-left .drag-area,
.position-right .drag-area {
  width: 100%;
}

.drag-handle {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: 4px;
  transition: background 0.2s;
}
.drag-area:hover .drag-handle {
  background: rgba(var(--primary-color-rgb), 0.05);
}
.position-left .drag-handle,
.position-right .drag-handle {
  justify-content: center;
}

.drag-icon {
  font-size: 16px;
  line-height: 1;
  color: var(--text-color-light);
  opacity: 0.6;
}
.drag-area:hover .drag-icon {
  opacity: 0.9;
}

.title {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* --- Actions --- */
.actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}
.position-top .actions,
.position-bottom .actions {
  flex-direction: row;
  gap: 2px;
}
.position-left .actions,
.position-right .actions {
  flex-direction: column;
  gap: 4px;
  width: 100%;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  color: var(--text-color-light);
  cursor: pointer;
  border-radius: 4px;
  transition: all 0.2s;
}

.action-btn:hover {
  background: rgba(var(--primary-color-rgb), 0.1);
  color: var(--text-color);
}
.action-btn.active {
  background: rgba(var(--primary-color-rgb), 0.15);
  color: var(--primary-color);
}

.close-btn:hover {
  background: color-mix(in srgb, var(--error-color) 10%, transparent);
  color: var(--error-color);
}

/* 置顶按钮的激活状态 */
.action-btn.pinned {
  background: rgba(var(--primary-color-rgb), 0.15);
  color: var(--primary-color);
}

.action-btn.pinned:hover {
  background: rgba(var(--primary-color-rgb), 0.2);
}

.action-btn svg {
  width: 16px;
  height: 16px;
}

/* --- Menu --- */
.menu-container {
  position: relative;
  display: flex;
  align-items: center;
}

.expanded-menu {
  display: flex;
  align-items: center;
  z-index: 1001;
}

.position-top .expanded-menu,
.position-bottom .expanded-menu {
  flex-direction: row;
  gap: 2px;
}

.position-left .expanded-menu,
.position-right .expanded-menu {
  flex-direction: column;
  gap: 4px;
}

.position-left .menu-container,
.position-right .menu-container {
  flex-direction: column;
  gap: 4px;
  width: 100%;
}

.menu-action-btn {
  animation: menu-btn-fade-in 0.2s ease-out backwards;
}

.menu-action-btn:nth-child(1) {
  animation-delay: 0.05s;
}

.menu-action-btn:nth-child(2) {
  animation-delay: 0.1s;
}

@keyframes menu-btn-fade-in {
  from {
    opacity: 0;
    transform: scale(0.8);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.menu-expand-enter-active,
.menu-expand-leave-active {
  transition: all 0.2s ease;
}

.menu-expand-enter-from,
.menu-expand-leave-to {
  opacity: 0;
  transform: scale(0.8);
}

.menu-backdrop {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1000;
  background: transparent;
}

/* 内嵌在工具行，展开菜单时避免挤走相邻的常用操作。 */
.position-inline {
  align-items: center;
  justify-self: start;
  color: var(--text-color-secondary);
  border-radius: 7px;
}
.position-inline:is(:hover, :focus-within) {
  background: color-mix(in srgb, var(--primary-color) 6%, transparent);
}
.position-inline .drag-handle,
.position-inline .menu-container > .action-btn {
  justify-content: center;
  width: 20px;
  height: 28px;
  padding: 0;
}
.position-inline .drag-handle:hover {
  color: var(--primary-color);
}
.position-inline .expanded-menu {
  position: absolute;
  inset-inline-start: calc(100% + 4px);
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
  background: var(--floating-container-bg);
  backdrop-filter: blur(var(--ui-blur));
  box-shadow: var(--el-box-shadow-light);
}

.position-inline .menu-action-btn {
  width: auto;
  gap: 4px;
  padding-inline: 6px;
  white-space: nowrap;
  font-size: 12px;
}
@container (max-width: 250px) {
  .position-inline .menu-action-btn span {
    display: none;
  }
}

/* --- Collapsed State --- */
.collapsed .drag-handle {
  justify-content: center;
}
.position-left.collapsed,
.position-right.collapsed {
  gap: 4px;
}
.position-left.collapsed .drag-area,
.position-right.collapsed .drag-area {
  padding-bottom: 4px;
}
.collapsed .title {
  display: none;
}
</style>
