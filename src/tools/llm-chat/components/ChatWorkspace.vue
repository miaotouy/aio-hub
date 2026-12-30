<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import ChatWallpaper from "@/appearance/ChatWallpaper.vue";
import { useChatAppearance } from "@/appearance/useChatAppearance";
import { ref, computed, provide, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import { invoke } from "@/platform/native/core";
import { useDetachable } from "@/composables/useDetachable";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useChatSettings } from "../composables/settings/useChatSettings";
import { useWindowResize } from "@/composables/useWindowResize";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useChatWorkspace } from "../composables/ui/useChatWorkspace";
import { chatWorkspaceWindowLabel } from "../composables/ui/chatWorkspaceWindowLabel";
import { canSplitPane, paneWidthLimit } from "../types/workspace";
import { CHAT_WORKSPACE_CONTEXT } from "../types/workspaceContext";
import ChatArea from "./ChatArea.vue";
import ChatSidePane from "./workspace/ChatSidePane.vue";
defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ isDetached?: boolean }>(), {
  isDetached: false,
});
const appearance = props.isDetached ? useChatAppearance(true) : undefined;
const logger = createModuleLogger("ChatWorkspace");
const errorHandler = createModuleErrorHandler("ChatWorkspace");
const { settings } = useChatSettings();
const workspace = useChatWorkspace();
const bus = useWindowSyncBus();
const containerRef = ref<HTMLElement>();
const paneRef = ref<InstanceType<typeof ChatSidePane>>();
const chatAreaRef = ref<InstanceType<typeof ChatArea>>();
defineExpose({
  scrollToMessage: (
    id: string,
    externalTaskId?: string,
    isCurrent?: () => boolean
  ) => chatAreaRef.value?.scrollToMessage(id, externalTaskId, isCurrent),
});
const { width, height } = useElementSize(containerRef);
const canSplit = computed(() => canSplitPane(width.value));
const overlayOpen = ref(workspace.workspaceUi.value.revealRequest > 0);
watch(canSplit, () => {
  overlayOpen.value = false;
});
watch(
  () => workspace.workspaceUi.value.revealRequest,
  () => {
    overlayOpen.value = true;
  }
);
const paneVisible = computed(
  () =>
    workspace.workspaceUi.value.expanded &&
    (canSplit.value || overlayOpen.value)
);
const maxPaneWidth = computed(() => paneWidthLimit(width.value));
const paneWidth = computed(() =>
  Math.min(workspace.workspaceUi.value.preferredWidth, maxPaneWidth.value)
);
function revealPane() {
  overlayOpen.value = true;
}
provide(CHAT_WORKSPACE_CONTEXT, {
  paneWidth,
  paneBodyHeight: computed(
    () => paneRef.value?.bodyHeight || Math.max(0, height.value - 44)
  ),
  paneVisible,
  revealPane,
  beforeReattach: workspace.flush,
});
// ----- 拖拽与分离功能 -----
const { startDetaching } = useDetachable();
const { createResizeHandler } = useWindowResize();
const handleResizeStart = createResizeHandler("SouthEast");

function getWorkspaceDetachConfig(event?: MouseEvent) {
  const header = chatAreaRef.value?.headerRef?.headerRef;
  if (!header) return;
  const config = header.getDetachableConfig(event);
  config.metadata = {
    ...config.metadata,
    chatWorkspaceWindowLabel: chatWorkspaceWindowLabel(bus.windowType, bus.windowLabel),
  };
  return config;
}

const handleDragStart = (e: MouseEvent) => {
  if (props.isDetached || e.button !== 0) return;

  const config = getWorkspaceDetachConfig(e);
  if (config) {
    // 覆盖容器尺寸，因为 ComponentHeader 只知道自己的尺寸，不知道整体容器尺寸
    const rect = containerRef.value?.getBoundingClientRect();
    if (rect) {
      config.width = rect.width;
      config.height = rect.height;

      config.handleOffsetX = e.clientX - rect.left;
      config.handleOffsetY = e.clientY - rect.top;
    }

    // 应用开发者设置：强制允许原生缩放
    if (settings.value.developer.forceNativeResize) {
      config.disableNativeResize = false;
    }

    startDetaching(config);
  }
};

// 处理从菜单打开悬浮窗
const handleDetach = async () => {
  const headerRef = chatAreaRef.value?.headerRef?.headerRef;
  const config = getWorkspaceDetachConfig();
  if (!headerRef || !config) return;

  // 应用开发者设置：强制允许原生缩放
  if (settings.value.developer.forceNativeResize) {
    config.disableNativeResize = false;
  }

  // 覆盖容器尺寸
  const rect = containerRef.value?.getBoundingClientRect();
  if (rect) {
    config.width = rect.width;
    config.height = rect.height;

    // 重新计算手柄偏移量
    const headerEl = headerRef.$el as HTMLElement;
    const headerRect = headerEl.getBoundingClientRect();
    config.handleOffsetX = headerRect.left - rect.left + headerRect.width / 2;
    config.handleOffsetY = headerRect.top - rect.top + headerRect.height / 2;

    // 更新坐标为中心点
    config.mouseX = window.screenX + rect.left + rect.width / 2;
    config.mouseY = window.screenY + rect.top + rect.height / 2;
  }

  logger.info("通过菜单请求分离窗口", { config });

  try {
    const sessionId = await invoke<string>("begin_detach_session", { config });
    if (sessionId) {
      await invoke("finalize_detach_session", {
        sessionId,
        shouldDetach: true,
      });
      logger.info("通过菜单分离窗口成功", { sessionId });
    } else {
      errorHandler.error(
        new Error("Session ID is null"),
        "开始分离会话失败，未返回会话 ID"
      );
    }
  } catch (error) {
    errorHandler.error(error, "通过菜单分离窗口失败");
  }
};
</script>
<template>
  <div
    ref="containerRef"
    class="chat-workspace"
    v-bind="appearance ?? {}"
    :data-detached="isDetached"
    :data-pane="paneVisible ? (canSplit ? 'split' : 'overlay') : 'closed'"
    :class="{ 'detached-mode': isDetached }"
  >
    <ChatWallpaper
      v-if="isDetached && settings.uiPreferences.showWallpaperInDetachedMode"
      host="workspace"
    />
    <ChatArea
      ref="chatAreaRef"
      class="workspace-chat"
      v-bind="$attrs"
      :is-detached="isDetached"
      @drag-start="handleDragStart"
      @detach="handleDetach"
    />
    <div
      v-if="paneVisible && !canSplit"
      class="pane-scrim chat-pane-scrim"
      @click="workspace.setExpanded(false)"
    />
    <ChatSidePane
      ref="paneRef"
      :visible="paneVisible"
      :overlay="!canSplit"
      :width="paneWidth"
      :max-width="maxPaneWidth"
    />
    <div
      v-if="isDetached"
      class="window-resize-indicator"
      title="拖拽调整窗口大小"
      @mousedown="handleResizeStart"
    >
      <div class="indicator-border" />
      <div class="indicator-handle" />
    </div>
  </div>
</template>
<style scoped>
.chat-workspace {
  position: relative;
  display: flex;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: var(
    --chat-workspace-border,
    var(--border-width) solid var(--border-color)
  );
}
.workspace-chat {
  flex: 1;
  min-width: 0;
  z-index: 1;
}
.pane-scrim {
  position: absolute;
  inset: 0;
  background: var(--overlay-bg, #0005);
  z-index: 19;
}
/* 分离模式下添加更强的阴影和圆角 */
.chat-workspace.detached-mode {
  position: absolute;
  inset: 32px;
  height: auto;
  border-radius: 16px;
  box-shadow:
    0 8px 16px rgba(0, 0, 0, 0.25),
    0 4px 16px rgba(0, 0, 0, 0.15);
  /* 分离模式下使用专用的底层背景，提供遮罩能力 */
  background-color: var(--detached-base-bg, var(--container-bg));
}

/* 右下角调整大小手柄 - 仅在分离模式下显示 */
.window-resize-indicator {
  position: absolute;
  bottom: 0;
  right: 0;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 100;
}

.indicator-border {
  position: absolute;
  top: 6px;
  right: 6px;
  bottom: 6px;
  left: 6px;
  border: 1px solid var(--primary-color);
  border-radius: 10px;
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: none;
}

.indicator-handle {
  position: absolute;
  bottom: 6px;
  right: 6px;
  width: 16px;
  height: 16px;
  pointer-events: auto;
  cursor: se-resize;
  border-radius: 0 0 10px 0;
  overflow: hidden;
}

.indicator-handle::before {
  content: "";
  position: absolute;
  bottom: 0;
  right: 0;
  width: 100%;
  height: 100%;
  border: 2px solid var(--primary-color);
  border-radius: 0 0 10px 0;
  border-top: none;
  border-left: none;
  opacity: 0.4;
  transition: opacity 0.2s;
}

.indicator-handle:hover::before {
  opacity: 0.8;
  border-color: var(--primary-hover-color, var(--primary-color));
}

.indicator-handle:hover ~ .indicator-border {
  opacity: 0.3;
}

.indicator-handle:active::before {
  opacity: 1;
}

.indicator-handle:active ~ .indicator-border {
  opacity: 0.5;
}
</style>
