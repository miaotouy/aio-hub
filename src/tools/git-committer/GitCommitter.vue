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
  <div class="git-committer-container">
    <!-- 最左侧 Edge 级可展开垂直仓库栏 -->
    <RepoBar
      :is-pinned="isRepoBarPinned"
      @toggle-pin="isRepoBarPinned = !isRepoBarPinned"
      @open-settings="showSettings = true"
      @navigate="showSettings = false"
    />

    <!-- 右侧工作区：顶部头部栏 + 下方三栏布局 -->
    <div class="workspace-wrapper">
      <!-- 顶部头部栏：仓库信息/操作 + 文件搜索 + 右侧栏开关 -->
      <GitHeaderBar
        v-if="
          currentRepoPath && currentRepoPath !== '__panorama__' && !showSettings
        "
      />

      <!-- 三栏工作区 -->
      <div class="workspace-body">
        <!-- 中部操作栏 (Sidebar) -->
        <Sidebar
          v-if="
            currentRepoPath &&
            currentRepoPath !== '__panorama__' &&
            !showSettings
          "
          :style="{ width: sidebarWidth + 'px' }"
        />
        <div
          v-if="
            currentRepoPath &&
            currentRepoPath !== '__panorama__' &&
            !showSettings
          "
          class="resize-handle"
          :class="{ active: isResizingSidebar }"
          @mousedown="handleSidebarResizeStart"
          @dblclick="resetSidebarWidth"
        />

        <!-- 中间主区域 (MainArea) -->
        <div class="main-content-wrapper">
          <SettingsPanel v-if="showSettings" @close="showSettings = false" />
          <PanoramaDashboard
            v-else-if="!currentRepoPath || currentRepoPath === '__panorama__'"
          />
          <MainArea
            v-else
            :repo-path="currentRepoPath"
            :sidebar-width="sidebarWidth"
            :right-sidebar-width="rightSidebarWidth"
            :is-right-sidebar-expanded="isRightSidebarExpanded"
          />
        </div>

        <!-- 右侧图表侧边栏 (RightSidebar) -->
        <template
          v-if="
            currentRepoPath &&
            currentRepoPath !== '__panorama__' &&
            !showSettings
          "
        >
          <div
            v-if="isRightSidebarExpanded"
            class="resize-handle right"
            :class="{ active: isResizingRightSidebar }"
            @mousedown="handleRightSidebarResizeStart"
            @dblclick="resetRightSidebarWidth"
          />
          <RightSidebar
            v-if="isRightSidebarExpanded"
            :style="{ width: rightSidebarWidth + 'px' }"
          />
        </template>
      </div>
    </div>

    <!-- 拖拽遮罩层，防止拖拽时鼠标滑入 iframe 或 Monaco 导致事件丢失 -->
    <div
      v-if="isResizingSidebar || isResizingRightSidebar"
      class="drag-overlay"
    />

    <DropZone
      overlay
      hide-content
      show-overlay-on-drag
      drag-overlay-text="松开以扫描并添加 Git 仓库"
      directory-only
      multiple
      :disabled="isImportingRepositories"
      @drop="importRepositories"
    />
    <div v-if="isImportingRepositories" class="repository-scan-overlay">
      <LoaderCircle :size="22" class="spin" />
      <span>正在扫描 Git 仓库...</span>
    </div>

    <LocalSyncDialog v-if="localSyncTarget" />

    <!-- 工具级右键菜单（各区域通过 provide 的 controller 打开） -->
    <GitContextMenu
      :state="contextMenu.state"
      @select="handleContextMenuSelect"
      @hide="contextMenu.hide"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { LoaderCircle } from "lucide-vue-next";
import DropZone from "@/components/common/DropZone.vue";
import LocalSyncDialog from "./components/LocalSyncDialog.vue";
import RepoBar from "./components/RepoBar.vue";
import GitHeaderBar from "./components/GitHeaderBar.vue";
import Sidebar from "./components/Sidebar.vue";
import MainArea from "./components/MainArea.vue";
import PanoramaDashboard from "./components/PanoramaDashboard.vue";
import RightSidebar from "./components/RightSidebar.vue";
import SettingsPanel from "./components/SettingsPanel.vue";
import GitContextMenu from "./components/GitContextMenu.vue";
import {
  provideGitContextMenu,
  type GitContextMenuContext,
} from "./composables/useGitContextMenu";
import {
  currentRepoPath,
  localSyncTarget,
  sidebarWidth,
  rightSidebarWidth,
  isRightSidebarExpanded,
  isRepoBarPinned,
} from "./composables/useGitCommitterState";
import { useGitStatusPolling } from "./composables/useGitStatusPolling";
import { useResizable } from "@/composables/useResizable";
import {
  importRepositories,
  isImportingRepositories,
} from "./composables/useGitRepositoryImport";

const showSettings = ref(false);

// ===== 工具级右键菜单：各区域组件经 inject 获取 controller 并 show() =====
const contextMenu = provideGitContextMenu();
const handleContextMenuSelect = (
  itemId: string,
  context: GitContextMenuContext
) => {
  context.dispatch?.(itemId);
  contextMenu.hide();
};

// 监听当前仓库路径变化，自动关闭设置面板
watch(currentRepoPath, () => {
  showSettings.value = false;
});

// ===== 侧边栏拖拽调整宽度 =====
const {
  isResizing: isResizingSidebar,
  startResize: startResizeSidebar,
  resetSize: resetSidebarWidthRef,
} = useResizable({
  size: sidebarWidth,
  minSize: 200,
  maxSize: 480,
  direction: "left",
});

const resetSidebarWidth = () => {
  resetSidebarWidthRef(260);
};

// 拖拽遮罩层会在 mousedown 后立即挂载，导致浏览器把随后的 dblclick
// 派发到容器而非手柄，这里在第二次 mousedown 时直接触发复位。
const handleSidebarResizeStart = (e: MouseEvent) => {
  if (e.detail === 2) {
    resetSidebarWidth();
    return;
  }
  startResizeSidebar(e);
};

// ===== 右侧栏拖拽调整宽度 =====
const {
  isResizing: isResizingRightSidebar,
  startResize: startResizeRightSidebar,
  resetSize: resetRightSidebarWidthRef,
} = useResizable({
  size: rightSidebarWidth,
  minSize: 220,
  maxSize: 500,
  direction: "right",
});

const resetRightSidebarWidth = () => {
  resetRightSidebarWidthRef(280);
};

const handleRightSidebarResizeStart = (e: MouseEvent) => {
  // 同左侧：遮罩层使 dblclick 失效，改由第二次 mousedown 复位
  if (e.detail === 2) {
    resetRightSidebarWidth();
    return;
  }
  startResizeRightSidebar(e);
};

useGitStatusPolling();
</script>

<style scoped>
.git-committer-container {
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  position: relative;
}

/* 右侧工作区：头部栏 + 三栏主体 */
.workspace-wrapper {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  overflow: hidden;
}

.workspace-body {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
}

.main-content-wrapper {
  flex: 1;
  height: 100%;
  position: relative;
  overflow: hidden;
  background-color: transparent;
}

/* 拖拽手柄 */
.resize-handle {
  width: 4px;
  height: 100%;
  cursor: col-resize;
  background-color: transparent;
  transition: background-color 0.2s ease;
  z-index: 10;
  position: relative;
  flex-shrink: 0;
}

.resize-handle::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 1px;
  width: 1px;
  background-color: var(--border-color);
}

.resize-handle:hover::after,
.resize-handle.active::after {
  background-color: var(--el-color-primary);
  width: 2px;
  left: 1px;
}

.resize-handle.right::after {
  left: auto;
  right: 1px;
}

.resize-handle.right:hover::after,
.resize-handle.right.active::after {
  right: 1px;
}

/* 拖拽遮罩层 */
.drag-overlay {
  position: absolute;
  inset: 0;
  z-index: 9999;
  cursor: col-resize;
  background-color: transparent;
}

.repository-scan-overlay {
  position: absolute;
  inset: 0;
  z-index: 9998;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--el-color-primary);
  background-color: color-mix(in srgb, var(--container-bg) 88%, transparent);
  backdrop-filter: blur(var(--ui-blur));
}

.spin {
  animation: repository-scan-spin 0.9s linear infinite;
}

@keyframes repository-scan-spin {
  to {
    transform: rotate(360deg);
  }
}
.git-committer-container :deep(.git-header-bar),
.git-committer-container :deep(.repo-bar-container),
.git-committer-container :deep(.tabs-header),
.git-committer-container :deep(.diff-toolbar),
.git-committer-container :deep(.dashboard-toolbar),
.git-committer-container :deep(.repo-detail-header) {
  backdrop-filter: blur(var(--ui-blur));
}
.git-committer-container :deep(.commit-panel),
.git-committer-container :deep(.changes-list-wrapper),
.git-committer-container :deep(.section-wrapper) {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.git-committer-container :deep(.overview-header-card),
.git-committer-container :deep(.panel-card),
.git-committer-container :deep(.repo-card) {
  backdrop-filter: blur(var(--ui-blur));
}
.git-committer-container :deep(.empty-guide),
.git-committer-container :deep(.panorama-dashboard .empty-state) {
  height: auto;
  max-width: 560px;
  margin: 32px auto;
  box-sizing: border-box;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
}
.git-committer-container :deep(.git-committer-main-area > .main-content),
.git-committer-container :deep(.dashboard-content) {
  background: transparent;
}
</style>
