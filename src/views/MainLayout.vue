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
import { computed, ref, onMounted, watch, onUnmounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { listen } from "@/platform/native/events";
import { invoke } from "@/platform/native/core";
import { ElMessageBox } from "element-plus";
import { Loading } from "@element-plus/icons-vue";
import { createModuleLogger } from "@/utils/logger";
import { railWidths } from "@/shared/windowShell";
import {
  provideWindowRail,
  provideWindowShell,
  provideWindowWallpaper,
} from "@/composables/useWindowShell";
import { provideTitleBarSlot } from "@/composables/useTitleBarSlot";
import TitleBar from "@/components/TitleBar.vue";
import MainSidebar from "@/components/MainSidebar.vue";
import WorkspaceRouteCache from "@/components/WorkspaceRouteCache.vue";
import LlmDeepLinkConfirmDialog from "./Settings/llm-service/components/LlmDeepLinkConfirmDialog.vue";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { useToolsStore } from "@/stores/tools";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import { useGuidedFlowStore } from "@/stores/guidedFlowStore";
import { useThemeAppearance } from "@/composables/useThemeAppearance";
import ComfyEditorImageDialog from "@/tools/comfyui/ComfyEditorImageDialog.vue";
import ComfyEditorOutputsDialog from "@/tools/comfyui/ComfyEditorOutputsDialog.vue";
import ComfyPublishDialog from "@/tools/comfyui/ComfyPublishDialog.vue";
import CompanionSessionHost from "@/tools/sub-agent/components/CompanionSessionHost.vue";

provideTitleBarSlot();
const shellClass = provideWindowShell();
const wallpaperTarget = provideWindowWallpaper();
const logger = createModuleLogger("MainLayout");
const route = useRoute();
const router = useRouter();
const detachedManager = useDetachedManager();
const toolsStore = useToolsStore();
const appSettingsStore = useAppSettingsStore();
const guidedFlowStore = useGuidedFlowStore();

const { appearanceSettings } = useThemeAppearance();
const isCollapsed = ref(appSettingsStore.settings.sidebarCollapsed);
provideWindowRail(isCollapsed);
const hasSidebar = computed(
  () =>
    !appSettingsStore.sidebarMode || appSettingsStore.sidebarMode === "sidebar"
);
const shellStyle = computed(() => ({
  "--shell-sidebar-width": `${railWidths[!hasSidebar.value ? "hidden" : isCollapsed.value ? "icons" : "expanded"]}px`,
}));

// 监听 isCollapsed 变化并保存
watch(isCollapsed, (newVal) => {
  if (
    appSettingsStore.isLoaded &&
    appSettingsStore.settings.sidebarCollapsed !== newVal
  ) {
    appSettingsStore.update({ sidebarCollapsed: newVal });
  }
});

// 将驼峰命名转换为短横线路径
const camelToKebab = (str: string): string => {
  return str
    .replace(/([A-Z])/g, "-$1")
    .toLowerCase()
    .replace(/^-/, "");
};

// 从路径提取工具ID（短横线转驼峰）
const getToolIdFromPath = (path: string): string => {
  return path
    .substring(1)
    .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
};

// 存储事件处理函数的引用，用于清理
let unlisten: (() => void) | null = null;
let unlistenChatSource: (() => void) | null = null;
let unlistenDetached: (() => void) | null = null;
let unlistenAttached: (() => void) | null = null;
let unlistenCloseConfirmation: (() => void) | null = null;

onMounted(async () => {
  // 监听来分窗口的导航请求
  unlisten = await listen<{ sectionId: string }>(
    "navigate-to-settings",
    (event) => {
      const { sectionId } = event.payload;
      logger.info("收到来自分离窗口的导航请求", { sectionId });
      router.push({ path: "/settings", query: { section: sectionId } });
    }
  );

  unlistenChatSource = await listen<{ sessionId: string; nodeId?: string }>(
    "open-chat-call-source",
    ({ payload }) => {
      if (typeof payload?.sessionId !== "string") return;
      toolsStore.openTool("/llm-chat");
      void router.push({
        path: "/llm-chat",
        query: {
          sessionId: payload.sessionId,
          nodeId:
            typeof payload.nodeId === "string" ? payload.nodeId : undefined,
        },
      });
    }
  );

  // 监听窗口分离事件，自动导航回主页
  unlistenDetached = await listen<{ label: string; id: string; type: string }>(
    "window-detached",
    (event) => {
      const { id, type } = event.payload;
      if (type === "tool") {
        const toolPath = "/" + camelToKebab(id);
        if (route.path === toolPath) {
          logger.info("当前页面已分离，导航回主页", { from: toolPath });
          router.push("/");
        }
      }
    }
  );

  // 监听窗口重新附着事件，自动恢复工具标签
  unlistenAttached = await listen<{ label: string; id: string; type: string }>(
    "window-attached",
    (event) => {
      const { id, type } = event.payload;
      if (type === "tool") {
        const toolPath = "/" + camelToKebab(id);
        logger.info("工具已重新附着，恢复标签页", { toolId: id, toolPath });
        toolsStore.openTool(toolPath);
      }
    }
  );

  // 监听关闭确认请求
  unlistenCloseConfirmation = await listen(
    "request-close-confirmation",
    async () => {
      try {
        await ElMessageBox.confirm("确定要退出程序吗？", "退出确认", {
          confirmButtonText: "确定",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false,
        });
        await invoke("exit_app");
      } catch {
        logger.info("用户取消退出操作");
      }
    }
  );
});

// 监听路由变化，自动打开工具标签
watch(
  () => route.path,
  (newPath, oldPath) => {
    if (newPath === oldPath && oldPath !== undefined) return;
    if (
      newPath.startsWith("/") &&
      newPath !== "/" &&
      newPath !== "/settings" &&
      newPath !== "/extensions"
    ) {
      if (toolsStore.openedToolPaths.includes(newPath)) return;
      const toolId = getToolIdFromPath(newPath);
      if (!detachedManager.isDetached(toolId)) {
        toolsStore.openTool(newPath);
      }
    }
  },
  { immediate: true }
);

onUnmounted(() => {
  if (unlisten) unlisten();
  unlistenChatSource?.();
  if (unlistenDetached) unlistenDetached();
  if (unlistenAttached) unlistenAttached();
  if (unlistenCloseConfirmation) unlistenCloseConfirmation();
});
</script>

<template>
  <div class="main-layout-wrapper" :style="shellStyle">
    <div
      ref="wallpaperTarget"
      class="window-wallpaper"
      aria-hidden="true"
    ></div>
    <!-- 标题栏和侧栏共用背景，主区域通过蒙版露出左上圆角。 -->
    <div
      class="shell-background"
      :class="[
        shellClass,
        {
          'has-glass-effect':
            appearanceSettings.enableUiEffects &&
            appearanceSettings.enableUiBlur,
        },
      ]"
      aria-hidden="true"
    />
    <!-- 自定义标题栏 -->
    <TitleBar :shell-class="shellClass" shared-background />

    <!-- Deep Link 确认弹窗 -->
    <LlmDeepLinkConfirmDialog />

    <ComfyPublishDialog />
    <ComfyEditorImageDialog />
    <ComfyEditorOutputsDialog />
    <CompanionSessionHost />

    <!-- 主布局容器 -->
    <el-container
      class="common-layout"
      :class="{
        'guided-flow-background-hidden': guidedFlowStore.hasActiveFlow,
      }"
      :aria-hidden="guidedFlowStore.hasActiveFlow || undefined"
      :inert="guidedFlowStore.hasActiveFlow"
    >
      <!-- 侧边栏 -->
      <MainSidebar
        v-if="hasSidebar"
        :class="shellClass"
        v-model:collapsed="isCollapsed"
        :tools-visible="appSettingsStore.toolsVisible || {}"
        :is-detached="detachedManager.isDetached"
      />

      <el-container class="workspace-container">
        <main class="main-content">
          <router-view v-slot="{ Component, route: pageRoute }">
            <WorkspaceRouteCache
              :component="Component"
              :cache-key="pageRoute.path"
              :cached-keys="['/', '/extensions', ...toolsStore.openedToolPaths]"
            >
              <template #fallback>
                <div class="loading-container">
                  <el-icon class="is-loading" :size="32">
                    <Loading />
                  </el-icon>
                  <p>加载中...</p>
                </div>
              </template>
            </WorkspaceRouteCache>
          </router-view>
        </main>
      </el-container>
    </el-container>
  </div>
</template>

<style scoped>
.main-layout-wrapper {
  --workspace-corner-radius: 16px;
  position: relative;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* 三块蒙版取并集：顶部、左侧，以及主区域左上角圆弧外侧。 */
.shell-background {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: var(--shell-background, var(--sidebar-bg));
  mask-image:
    linear-gradient(#000, #000), linear-gradient(#000, #000),
    radial-gradient(
      circle at bottom right,
      transparent calc(var(--workspace-corner-radius) - 0.5px),
      #000 var(--workspace-corner-radius)
    );
  mask-size:
    100% var(--titlebar-height),
    var(--shell-sidebar-width) 100%,
    var(--workspace-corner-radius) var(--workspace-corner-radius);
  mask-position:
    left top,
    left top,
    left var(--shell-sidebar-width) top var(--titlebar-height);
  mask-repeat: no-repeat;
  transition:
    mask-size 0.3s ease,
    mask-position 0.3s ease;
}

.shell-background.has-glass-effect {
  backdrop-filter: blur(var(--ui-blur));
}

.common-layout {
  position: relative;
  flex: 1;
  width: 100vw;
  overflow: hidden;
  min-height: 0;
}

.common-layout.guided-flow-background-hidden {
  visibility: hidden;
  pointer-events: none;
  user-select: none;
}

.workspace-container {
  min-width: 0;
  overflow: hidden;
  border-top-left-radius: var(--workspace-corner-radius);
}

.main-content {
  min-width: 0;
  border-top: var(--border-width) solid var(--border-color);
  border-left: var(--border-width) solid var(--border-color);
  border-top-left-radius: inherit;
  background-color: var(--bg-color);
  /* 改为 hidden，防止成为任何内部 scrollIntoView 的滚动目标 */
  overflow: hidden;
  overscroll-behavior: none;
  flex-grow: 1;
  height: 100%;
  box-sizing: border-box;
  /* 开启布局隔离 */
  contain: size layout paint;
}

.main-layout-wrapper:has(> .window-wallpaper:not(:empty))
  .workspace-container
  > .main-content {
  background-color: transparent;
}

.loading-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: 16px;
  color: var(--text-color);
}

.loading-container p {
  margin: 0;
  font-size: 14px;
  color: var(--text-color-secondary);
}
</style>
