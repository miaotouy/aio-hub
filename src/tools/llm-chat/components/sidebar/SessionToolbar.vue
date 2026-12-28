<!-- Copyright 2025-2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import {
  Plus,
  Search,
  Operation,
  Loading,
  Position,
  Delete,
  Refresh,
  Star,
  Files,
} from "@element-plus/icons-vue";
import type { SearchMatchMode } from "../../composables/chat/useLlmSearch";
const props = defineProps<{
  preview?: boolean;
  matchMode: SearchMatchMode;
  currentSessionId: string | null;
  matchingRoots: number;
  totalRoots: number;
  emptySessionsCount: number;
  showLoadingIndicator?: boolean;
  hasActiveFilters?: boolean;
  isRefreshingSessionIndex?: boolean;
  isClearingEmptySessions?: boolean;
}>();
const searchQuery = defineModel<string>({ default: "" });
const emit = defineEmits<{
  match: [mode: SearchMatchMode];
  create: [];
  favorites: [];
  batch: [];
  refresh: [];
  clear: [];
  locate: [];
}>();
// 搜索模式配置
const matchModeOptions: {
  value: SearchMatchMode;
  label: string;
  desc: string;
}[] = [
  { value: "exact", label: "精确", desc: "完整短语匹配" },
  { value: "and", label: "全部", desc: "所有关键词都须出现" },
  { value: "or", label: "任一", desc: "任一关键词出现即可" },
];

const currentModeLabel = computed(
  () =>
    matchModeOptions.find((o) => o.value === props.matchMode)?.label ?? "精确"
);
</script>
<template>
  <div class="sessions-sidebar-header chat-nav-toolbar">
    <div class="header-top">
      <el-input
        v-model="searchQuery"
        placeholder="搜索会话..."
        :prefix-icon="Search"
        clearable
        size="default"
        class="search-input chat-nav-search"
      >
        <template #suffix v-if="showLoadingIndicator">
          <el-icon class="is-loading"><Loading /></el-icon>
        </template>
      </el-input>

      <el-dropdown
        trigger="click"
        popper-class="chat-nav-popper chat-nav-search-menu"
        @command="emit('match', $event)"
        placement="bottom-end"
      >
        <div>
          <el-tooltip
            :content="`搜索模式: ${matchModeOptions.find((o) => o.value === matchMode)?.desc}`"
            placement="bottom"
            :show-after="400"
          >
            <el-button
              size="default"
              :type="matchMode !== 'exact' ? 'primary' : ''"
              plain
              class="match-mode-btn"
            >
              {{ currentModeLabel }}
            </el-button>
          </el-tooltip>
        </div>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item
              v-for="opt in matchModeOptions"
              :key="opt.value"
              :command="opt.value"
              :class="{ 'is-active': matchMode === opt.value }"
            >
              <span>{{ opt.label }}</span>
              <span class="mode-desc">{{ opt.desc }}</span>
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <el-tooltip content="新建对话" placement="bottom" :show-after="500">
        <el-button
          type="primary"
          :icon="Plus"
          :data-testid="preview ? undefined : 'chat-new-session'"
          @click="emit('create')"
          circle
        />
      </el-tooltip>
    </div>

    <div class="header-actions chat-nav-actions">
      <div class="action-left">
        <el-popover
          :persistent="false"
          trigger="click"
          width="320"
          popper-class="filter-popover chat-nav-popper chat-nav-filter-menu"
        >
          <template #reference>
            <div>
              <el-tooltip
                content="排序与筛选"
                placement="bottom"
                :show-after="500"
              >
                <el-button
                  :icon="Operation"
                  circle
                  size="small"
                  :type="hasActiveFilters ? 'primary' : undefined"
                />
              </el-tooltip>
            </div>
          </template>

          <slot />
        </el-popover>

        <el-tooltip content="我的收藏夹" placement="bottom" :show-after="500">
          <el-button
            :icon="Star"
            @click="emit('favorites')"
            circle
            size="small"
          />
        </el-tooltip>

        <el-tooltip content="批量管理会话" placement="bottom" :show-after="500">
          <el-button
            :icon="Files"
            aria-label="批量管理会话"
            @click="emit('batch')"
            circle
            size="small"
          />
        </el-tooltip>

        <el-tooltip
          :content="
            isRefreshingSessionIndex
              ? '正在刷新会话列表索引...'
              : '刷新会话列表索引'
          "
          placement="bottom"
          :show-after="500"
        >
          <el-button
            :icon="Refresh"
            @click="emit('refresh')"
            circle
            size="small"
            :loading="isRefreshingSessionIndex"
            :disabled="isRefreshingSessionIndex || isClearingEmptySessions"
          />
        </el-tooltip>

        <el-tooltip
          :content="
            isClearingEmptySessions
              ? '正在清理空会话...'
              : `清理空会话${emptySessionsCount > 0 ? ` (${emptySessionsCount})` : ''}`
          "
          placement="bottom"
          :show-after="500"
        >
          <el-button
            :icon="Delete"
            aria-label="清理空会话"
            @click="emit('clear')"
            circle
            size="small"
            :loading="isClearingEmptySessions"
            :disabled="
              emptySessionsCount === 0 ||
              isClearingEmptySessions ||
              isRefreshingSessionIndex
            "
          />
        </el-tooltip>

        <el-tooltip content="定位当前会话" placement="bottom" :show-after="500">
          <el-button
            :icon="Position"
            aria-label="定位当前会话"
            @click="emit('locate')"
            circle
            size="small"
            :disabled="!currentSessionId"
          />
        </el-tooltip>
      </div>

      <div class="session-count">{{ matchingRoots }} / {{ totalRoots }}</div>
    </div>
  </div>
</template>
<style scoped>
.sessions-sidebar-header {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  backdrop-filter: blur(var(--ui-blur));
}

.header-top {
  display: flex;
  gap: 8px;
  align-items: center;
}

.match-mode-btn {
  min-width: 40px;
  padding: 0 8px;
  font-size: 12px;
}

.mode-desc {
  margin-left: 8px;
  font-size: 11px;
  color: var(--text-color-light);
}

.header-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 4px;
}

.action-left {
  display: flex;
  gap: 8px;
  align-items: center;
}

.session-count {
  font-size: 11px;
  color: var(--text-color-light);
  opacity: 0.8;
}

.el-button + .el-button {
  margin-left: 0;
}
</style>
