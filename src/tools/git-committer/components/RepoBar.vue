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
    class="repo-bar-container"
    :class="{
      'is-pinned': isPinned,
      'is-hovered': isHovered,
      'is-managing': isManaging,
      'is-dragging': isDragging,
    }"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
  >
    <div class="repo-bar-content">
      <!-- 顶部固定按钮与标题 -->
      <div class="repo-bar-header">
        <el-tooltip
          :content="isPinned ? '取消固定仓库栏' : '固定仓库栏'"
          placement="right"
          :show-after="500"
          :hide-after="0"
          :enterable="false"
        >
          <el-button
            circle
            size="small"
            class="pin-btn"
            @click="$emit('toggle-pin')"
          >
            <component :is="isPinned ? PinOff : Pin" :size="14" />
          </el-button>
        </el-tooltip>
        <span v-if="isPinned || isHovered || isManaging" class="header-title"
          >代码仓库</span
        >
        <div v-if="isPinned || isHovered || isManaging" class="header-actions">
          <el-tooltip
            :content="isManaging ? '完成管理' : '管理仓库'"
            placement="bottom"
            :show-after="500"
            :hide-after="0"
            :enterable="false"
          >
            <el-button
              circle
              size="small"
              :type="isManaging ? 'primary' : undefined"
              @click.stop="isManaging = !isManaging"
            >
              <Check v-if="isManaging" :size="14" />
              <ListPlus v-else :size="14" />
            </el-button>
          </el-tooltip>
        </div>
      </div>

      <button
        class="repo-item add-repo-btn"
        type="button"
        aria-label="添加仓库"
        title="添加仓库"
        :disabled="isImportingRepositories"
        @click="selectRepositoryFolders"
      >
        <FolderPlus :size="18" />
        <span v-if="isPinned || isHovered || isManaging">添加仓库</span>
      </button>

      <!-- 仓库列表 -->
      <div class="repo-list">
        <!-- 全景模式虚拟项 -->
        <div
          class="repo-item panorama-item"
          :class="{
            active: !currentRepoPath || currentRepoPath === '__panorama__',
          }"
          @click="handleNavigate('__panorama__')"
        >
          <div class="repo-avatar-wrapper">
            <div class="panorama-icon-wrapper">
              <LayoutGrid :size="16" class="text-primary" />
            </div>
            <!-- 聚合状态徽章 -->
            <div class="badges-container">
              <span v-if="getAllUncommittedCount() > 0" class="badge badge-red">
                {{ getAllUncommittedCount() }}
              </span>
              <span v-if="getAllAheadCount() > 0" class="badge badge-blue">
                {{ getAllAheadCount() }}
              </span>
            </div>
          </div>

          <div
            class="repo-info"
            :class="{ 'show-info': isPinned || isHovered || isManaging }"
          >
            <div class="repo-name">全景模式</div>
            <div class="repo-branch">所有仓库看板</div>
          </div>
        </div>

        <div class="divider" v-if="repositories.length > 0" />

        <VueDraggableNext
          v-model="repositories"
          item-key="path"
          handle=".drag-handle"
          class="repo-draggable-list"
          ghost-class="ghost-item"
          chosen-class="chosen-item"
          drag-class="drag-item"
          :animation="200"
          :force-fallback="true"
          :fallback-tolerance="3"
          :fallback-on-body="true"
          @start="isDragging = true"
          @end="isDragging = false"
        >
          <div
            v-for="repo in repositories"
            :key="repo.path"
            class="repo-item"
            :class="{
              active: currentRepoPath === repo.path,
              managing: isManaging,
            }"
            @click="!isManaging && handleNavigate(repo.path)"
            @contextmenu.prevent="showRepoMenu(repo, $event)"
          >
            <div v-if="isManaging" class="drag-handle" @click.stop>
              <GripVertical :size="14" />
            </div>
            <!-- 仓库头像与状态徽章 -->
            <div
              class="repo-avatar-wrapper"
              :style="{
                '--repo-avatar-fg': getAvatarTextColor(getRepoColor(repo)),
              }"
            >
              <Avatar
                src=""
                :size="28"
                :radius="6"
                :alt="repo.alias || repo.name"
                :background-color="getRepoColor(repo)"
                class="repo-avatar"
              />
              <!-- 状态徽章 -->
              <div class="badges-container">
                <span
                  v-if="getUncommittedCount(repo.path) > 0"
                  class="badge badge-red"
                >
                  {{ getUncommittedCount(repo.path) }}
                </span>
                <span
                  v-if="getAheadCount(repo.path) > 0"
                  class="badge badge-blue"
                >
                  {{ getAheadCount(repo.path) }}
                </span>
              </div>
            </div>

            <!-- 仓库详细信息（展开时显示） -->
            <div
              class="repo-info"
              :class="{ 'show-info': isPinned || isHovered || isManaging }"
            >
              <div class="repo-name" :title="repo.alias || repo.name">
                {{ repo.alias || repo.name }}
              </div>
              <div class="repo-branch" :title="getBranchName(repo.path)">
                {{ getBranchName(repo.path) }}
              </div>
            </div>
            <RepoActionsMenu
              v-if="isManaging"
              :repo="repo"
              @action="(command) => handleRepoAction(command, repo)"
            />
          </div>
        </VueDraggableNext>
      </div>

      <!-- 底部操作区 -->
      <div class="repo-bar-footer">
        <div class="footer-item">
          <el-tooltip
            content="刷新所有仓库状态"
            placement="right"
            :show-after="500"
          >
            <el-button
              circle
              :loading="isRefreshing"
              @click="refreshAllStatuses"
            >
              <RefreshCw v-if="!isRefreshing" :size="16" />
            </el-button>
          </el-tooltip>
        </div>

        <div class="footer-item">
          <el-tooltip content="打开设置" placement="right" :show-after="500">
            <el-button circle @click="$emit('open-settings')">
              <Settings :size="16" />
            </el-button>
          </el-tooltip>
        </div>
      </div>
    </div>

    <!-- 仓库级对话框（由右键菜单与 MoreVertical 下拉共用） -->
    <RepositoryPromptDialog
      v-if="dialogRepo"
      v-model="promptDialogVisible"
      :repo="dialogRepo"
    />
    <RepositoryColorDialog
      v-if="dialogRepo"
      v-model="colorDialogVisible"
      :repo="dialogRepo"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import {
  Check,
  FolderPlus,
  GripVertical,
  LayoutGrid,
  ListPlus,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
} from "lucide-vue-next";
import { VueDraggableNext } from "vue-draggable-next";
import Avatar from "@/components/common/Avatar.vue";
import RepoActionsMenu from "./RepoActionsMenu.vue";
import RepositoryPromptDialog from "./RepositoryPromptDialog.vue";
import RepositoryColorDialog from "./RepositoryColorDialog.vue";
import {
  isImportingRepositories,
  selectRepositoryFolders,
} from "../composables/useGitRepositoryImport";
import { useGitContextMenu } from "../composables/useGitContextMenu";
import { buildRepoContextMenuItems } from "../contextMenus";
import { useGitRepositoryManagement } from "../composables/useGitRepositoryManagement";
import {
  repositories,
  currentRepoPath,
  localSyncTarget,
  repoStatuses,
  isRefreshing,
  getRepoColor,
} from "../composables/useGitCommitterState";
import {
  refreshAllStatuses,
  refreshStatus,
  pushRepo,
  pullRepo,
  switchRepoWithAutoPull,
  openRepoOverviewTab,
} from "../composables/useGitCommitterRunner";
import { openTerminal } from "../composables/useGitOverview";
import { getAvatarTextColor } from "../utils";
import type { RepositoryConfig } from "../types";

defineProps<{
  isPinned: boolean;
}>();

const emit = defineEmits<{
  (e: "toggle-pin"): void;
  (e: "open-settings"): void;
  (e: "navigate"): void;
}>();

const handleNavigate = (path: string) => {
  emit("navigate");
  switchRepoWithAutoPull(path);
};

// ===== 仓库右键菜单与统一命令处理 =====
const contextMenu = useGitContextMenu();
const { editAlias, openDirectory, remove } = useGitRepositoryManagement();
const promptDialogVisible = ref(false);
const colorDialogVisible = ref(false);
const dialogRepo = ref<RepositoryConfig | null>(null);

const showRepoMenu = (repo: RepositoryConfig, event: MouseEvent) => {
  contextMenu.show(
    event,
    buildRepoContextMenuItems(repo, {
      isCurrent: currentRepoPath.value === repo.path,
    }),
    {
      dispatch: (itemId) => handleRepoAction(itemId, repo),
    }
  );
};

const handleRepoAction = async (command: string, repo: RepositoryConfig) => {
  switch (command) {
    case "repo:open":
      handleNavigate(repo.path);
      break;
    case "repo:reveal":
      await openDirectory(repo);
      break;
    case "repo:overview":
      handleNavigate(repo.path);
      openRepoOverviewTab();
      break;
    case "repo:terminal":
      await openTerminal(repo.path);
      break;
    case "repo:refresh":
      await refreshStatus(repo.path);
      break;
    case "repo:pull":
      await pullRepo(repo.path);
      break;
    case "repo:sync-local":
      localSyncTarget.value = repo.path;
      break;
    case "repo:push":
      await pushRepo(repo.path);
      break;
    case "repo:alias":
      await editAlias(repo);
      break;
    case "repo:color":
      dialogRepo.value = repo;
      colorDialogVisible.value = true;
      break;
    case "repo:prompt":
      dialogRepo.value = repo;
      promptDialogVisible.value = true;
      break;
    case "repo:remove":
      await remove(repo);
      break;
  }
};

const isHovered = ref(false);
const isManaging = ref(false);
const isDragging = ref(false);
let hoverTimeout: number | null = null;

const handleMouseEnter = () => {
  if (hoverTimeout) clearTimeout(hoverTimeout);
  hoverTimeout = window.setTimeout(() => {
    isHovered.value = true;
  }, 200); // 悬停展开加 200ms 延迟
};

const handleMouseLeave = () => {
  if (hoverTimeout) clearTimeout(hoverTimeout);
  isHovered.value = false;
};

// ===== 状态获取辅助函数 =====
const getUncommittedCount = (path: string) => {
  const status = repoStatuses.value[path];
  if (!status) return 0;
  return status.staged.length + status.unstaged.length;
};

const getAheadCount = (path: string) => {
  const status = repoStatuses.value[path];
  if (!status) return 0;
  return status.ahead;
};

const getBranchName = (path: string) => {
  const status = repoStatuses.value[path];
  if (!status) return "未加载";
  return status.branch || "HEAD";
};

// ===== 聚合状态获取 =====
const getAllUncommittedCount = () => {
  return repositories.value.reduce(
    (acc, repo) => acc + getUncommittedCount(repo.path),
    0
  );
};

const getAllAheadCount = () => {
  return repositories.value.reduce(
    (acc, repo) => acc + getAheadCount(repo.path),
    0
  );
};
</script>

<style scoped>
.repo-bar-container {
  width: 56px;
  height: 100%;
  flex-shrink: 0;
  position: relative;
  transition: width 0.2s ease;
  border-right: var(--border-width) solid var(--border-color);
  background-color: var(--sidebar-bg);
  z-index: 100;
}

.repo-bar-container.is-pinned {
  width: 240px;
}

.repo-bar-container.is-managing {
  width: 280px;
}

.repo-bar-container.is-dragging {
  user-select: none;
  -webkit-user-select: none;
  cursor: grabbing;
}

.repo-bar-content {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 56px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: width 0.2s ease;
}

.repo-bar-container.is-pinned .repo-bar-content,
.repo-bar-container.is-hovered .repo-bar-content,
.repo-bar-container.is-managing .repo-bar-content {
  width: 240px;
}

.repo-bar-container.is-managing .repo-bar-content {
  width: 280px;
}

/* 悬停展开时的毛玻璃与微弱阴影 */
.repo-bar-container.is-hovered:not(.is-pinned) .repo-bar-content {
  background-color: var(--sidebar-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-right: var(--border-width) solid var(--border-color);
  box-shadow: 4px 0 16px rgba(0, 0, 0, 0.15);
}

/* 头部 */
.repo-bar-header {
  height: 48px;
  display: flex;
  align-items: center;
  padding: 0 16px;
  flex-shrink: 0;
  gap: 12px;
}

.header-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.repo-bar-container.is-pinned .header-title,
.repo-bar-container.is-hovered .header-title,
.repo-bar-container.is-managing .header-title {
  opacity: 1;
  /* 延迟显示文字，等宽度展开得差不多了再淡入，避免竖排抖动 */
  transition-delay: 0.1s;
}

.pin-btn {
  flex-shrink: 0;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

/* 仓库列表 */
.repo-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  -ms-overflow-style: none;
  scrollbar-width: none;
}

.repo-list::-webkit-scrollbar {
  display: none;
}

.repo-draggable-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.divider {
  height: 1px;
  background-color: var(--border-color);
  margin: 4px 12px;
  flex-shrink: 0;
}

.panorama-icon-wrapper {
  width: 32px;
  height: 32px;
  border-radius: 6px;
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  display: flex;
  align-items: center;
  justify-content: center;
}

.repo-item {
  height: 48px;
  display: flex;
  align-items: center;
  padding: 0 12px;
  cursor: pointer;
  transition: background-color 0.2s ease;
  position: relative;
  gap: 12px;
  user-select: none;
}

.add-repo-btn {
  flex-shrink: 0;
  height: 40px;
  margin: 0 8px;
  padding: 0 11px;
  gap: 19px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
}

.add-repo-btn svg {
  flex-shrink: 0;
}

.ghost-item {
  opacity: 0.4;
}

.chosen-item {
  background-color: rgba(var(--el-color-primary-rgb), 0.15);
}

.drag-item {
  opacity: 0.9;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
}

.repo-item.managing {
  padding-left: 8px;
  padding-right: 8px;
  gap: 6px;
}

.drag-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--el-text-color-placeholder);
  cursor: grab;
  flex-shrink: 0;
  touch-action: none;
}

.drag-handle:active {
  cursor: grabbing;
}

.repo-item:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.05)
  );
}

.repo-item.active {
  background-color: color-mix(in srgb, var(--primary-color) 10%, transparent);
}

.repo-item.active::before {
  content: "";
  position: absolute;
  inset-inline-start: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 24px;
  max-height: 50%;
  border-radius: 99px;
  background: var(--primary-color);
  pointer-events: none;
}

/* 头像与徽章 */
.repo-avatar-wrapper {
  position: relative;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.repo-avatar {
  position: relative;
  overflow: hidden;
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.06),
    inset 0 0 0 1px rgba(255, 255, 255, 0.12),
    inset 0 0 0 1px rgba(0, 0, 0, 0.06);
  transition: filter 0.15s ease;
}

.repo-item:hover .repo-avatar {
  filter: brightness(1.08);
}

.repo-item.active .repo-avatar {
  box-shadow:
    0 2px 6px rgba(0, 0, 0, 0.12),
    0 0 0 2px rgba(var(--el-color-primary-rgb), 0.35),
    inset 0 0 0 1px rgba(255, 255, 255, 0.2);
}

.repo-avatar :deep(.avatar-fallback) {
  color: var(--repo-avatar-fg, #ffffff);
  font-weight: 600;
  letter-spacing: normal;
  z-index: 1;
}

.badges-container {
  position: absolute;
  top: 0;
  right: -6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 2;
}

.badge {
  font-size: 10px;
  font-weight: bold;
  padding: 1px 4px;
  border-radius: 10px;
  line-height: 1;
  min-width: 12px;
  text-align: center;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}

.badge-red {
  background-color: var(--el-color-danger);
  color: white;
}

.badge-blue {
  background-color: var(--el-color-primary);
  color: white;
}

/* 仓库信息 */
.repo-info {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  flex: 1;
  opacity: 0;
  width: 0;
  pointer-events: none;
  transition:
    opacity 0.15s ease,
    width 0.15s ease;
}

.repo-info.show-info {
  opacity: 1;
  width: auto;
  pointer-events: auto;
  /* 延迟显示文字，等宽度展开得差不多了再淡入，避免竖排抖动 */
  transition-delay: 0.1s;
}

.repo-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.repo-branch {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 底部操作区 */
.repo-bar-footer {
  padding: 12px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 12px;
  border-top: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

.footer-item {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.footer-item :deep(.el-button) {
  margin: 0;
}
</style>
