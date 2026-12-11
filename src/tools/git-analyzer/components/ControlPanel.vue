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
  <div class="control-panel">
    <!-- 加载进度条 -->
    <div
      v-if="progress.loading && !controlsCollapsed"
      class="progress-container"
    >
      <div class="progress-wrapper">
        <el-progress
          :percentage="
            progress.total > 0
              ? Math.round((progress.loaded / progress.total) * 100)
              : 0
          "
          :status="progress.loaded === progress.total ? 'success' : undefined"
          class="flex-1"
        >
          <template #default="{ percentage }">
            <span class="progress-text">
              正在加载... {{ progress.loaded }} / {{ progress.total }} ({{
                percentage
              }}%)
            </span>
          </template>
        </el-progress>
        <el-button
          type="danger"
          size="small"
          link
          @click="$emit('cancel-loading')"
        >
          终止加载
        </el-button>
      </div>
    </div>

    <!-- 工具栏 -->
    <div v-if="!controlsCollapsed" class="toolbar">
      <div class="toolbar-row">
        <div class="repository-input-group">
          <el-select
            v-model="repositorySource"
            :disabled="loading || enriching"
            aria-label="仓库来源"
            class="source-select"
          >
            <el-option label="本地" value="local" />
            <el-option label="GitHub" value="github" />
          </el-select>
          <DropZone
            v-if="repositorySource === 'local'"
            bare
            :directory-only="true"
            :multiple="false"
            :disabled="loading || enriching"
            hide-content
            @drop="handlePathDrop"
            class="local-repo-input"
          >
            <div class="path-input-group">
              <el-input
                v-model="repoPath"
                :disabled="loading || enriching"
                placeholder="请输入或选择 Git 仓库路径（支持拖拽）"
                clearable
                @keyup.enter="$emit('load-repository')"
              />
              <el-button
                :disabled="loading || enriching"
                @click="$emit('select-directory')"
                :icon="FolderOpened"
                >选择</el-button
              >
            </div>
          </DropZone>
          <el-input
            v-else
            v-model="githubRepo"
            :disabled="loading || enriching"
            placeholder="公开仓库：owner/repo 或仓库 URL"
            clearable
            class="github-repo-input"
            @keyup.enter="$emit('load-repository')"
          />
        </div>
        <el-select
          v-if="repositorySource === 'local'"
          v-model="selectedBranch"
          placeholder="选择分支"
          @change="$emit('branch-change', $event)"
          @visible-change="handleBranchDropdownVisibleChange"
          class="branch-select"
        >
          <el-option
            v-for="branch in branches"
            :key="branch.name"
            :label="branch.current ? `${branch.name} (当前)` : branch.name"
            :value="branch.name"
          />
        </el-select>
        <el-input
          v-if="repositorySource === 'github'"
          v-model="selectedBranch"
          :disabled="loading || enriching"
          placeholder="分支（留空使用默认分支）"
          clearable
          class="branch-input"
        />
        <el-tooltip
          :content="
            repositorySource === 'github'
              ? '匿名读取最多加载最近 1000 条提交，设为 0 也受此上限约束'
              : '设置要加载的提交记录数量。设置为 0 则加载全部记录'
          "
          placement="top"
          :show-after="300"
        >
          <el-input-number
            v-model="limitCount"
            :min="0"
            :max="repositorySource === 'github' ? 1000 : 50000"
            :step="100"
            placeholder="显示条数"
            class="limit-input"
          >
            <template #prefix v-if="limitCount === 0">
              <span class="all-tag">全部</span>
            </template>
          </el-input-number>
        </el-tooltip>
        <el-tooltip
          v-if="repositorySource === 'local'"
          content="设置流式加载时的批次大小。设置为 0 则使用非流式加载（一次性加载所有记录）"
          placement="top"
          :show-after="300"
        >
          <el-input-number
            v-model="batchSize"
            :min="0"
            :max="1000"
            :step="10"
            placeholder="批次大小"
            class="batch-input"
          >
            <template #prefix v-if="batchSize === 0">
              <span class="non-stream-tag">非流式</span>
            </template>
          </el-input-number>
        </el-tooltip>
        <el-dropdown
          split-button
          type="primary"
          @click="$emit('load-repository')"
          :loading="loading"
          class="load-btn"
        >
          加载仓库
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="loadAllCommits"
                >加载全部</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
      <div
        v-if="repositorySource === 'github' && remoteRepositoryInfo"
        class="remote-repository-info"
      >
        <strong>{{ remoteRepositoryInfo.fullName }}</strong>
        <span>
          默认分支 {{ remoteRepositoryInfo.defaultBranch }} ·
          {{ remoteRepositoryInfo.stars.toLocaleString() }} stars ·
          {{ remoteRepositoryInfo.forks.toLocaleString() }} forks
        </span>
        <span v-if="remoteRepositoryInfo.description">
          {{ remoteRepositoryInfo.description }}
        </span>
      </div>
    </div>

    <!-- 筛选器 -->
    <div v-if="!controlsCollapsed" class="filters">
      <div class="filters-row">
        <el-input
          v-model="searchQuery"
          placeholder="搜索 Hash / 消息 / 文件..."
          clearable
          @input="$emit('filter-commits')"
          class="search-input"
        >
          <template #prefix>
            <el-icon>
              <Search />
            </el-icon>
          </template>
        </el-input>
        <el-input
          v-model="excludeQuery"
          placeholder="排除关键词..."
          clearable
          @input="$emit('filter-commits')"
          class="exclude-input"
        >
          <template #prefix>
            <el-icon>
              <CircleClose />
            </el-icon>
          </template>
        </el-input>
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          @change="$emit('filter-commits')"
          size="default"
          format="YYYY-MM-DD"
          class="date-picker"
        />
        <el-input
          v-model="authorFilter"
          placeholder="作者筛选"
          clearable
          @input="$emit('filter-commits')"
          class="author-input"
        />
        <el-select
          v-model="commitTypeFilter"
          multiple
          collapse-tags
          collapse-tags-tooltip
          placeholder="提交类型"
          clearable
          @change="$emit('filter-commits')"
          class="type-select"
        >
          <el-option label="feat (新功能)" value="feat" />
          <el-option label="fix (修复)" value="fix" />
          <el-option label="docs (文档)" value="docs" />
          <el-option label="style (样式)" value="style" />
          <el-option label="refactor (重构)" value="refactor" />
          <el-option label="perf (性能)" value="perf" />
          <el-option label="test (测试)" value="test" />
          <el-option label="chore (杂项)" value="chore" />
          <el-option label="build (构建)" value="build" />
          <el-option label="ci (CI)" value="ci" />
          <el-option label="revert (回退)" value="revert" />
          <el-option label="other (其他)" value="other" />
        </el-select>
        <el-checkbox
          v-model="reverseOrder"
          @change="$emit('filter-commits')"
          class="reverse-checkbox"
        >
          倒序
        </el-checkbox>
        <el-button
          @click="$emit('clear-filters')"
          :icon="Refresh"
          class="clear-btn"
        >
          清除
        </el-button>
      </div>
    </div>

    <!-- 筛选信息提示 -->
    <div v-if="hasActiveFilters && !controlsCollapsed" class="filter-summary">
      <el-icon><InfoFilled /></el-icon>
      <span>{{ filterSummary }}</span>
    </div>

    <!-- 范围选择器 -->
    <div v-if="commits.length > 0 && !controlsCollapsed" class="range-selector">
      <div class="range-row">
        <div class="range-header">
          <span class="range-label">提交范围:</span>
          <div class="tag-actions">
            <el-tooltip
              content="定位到一个标签（连续点击循环切换到更旧的标签）"
              placement="top"
              :show-after="500"
            >
              <el-button
                size="small"
                circle
                :icon="CollectionTag"
                @click="locateLatestTag"
                :disabled="commits.length === 0"
              />
            </el-tooltip>
            <el-tooltip
              content="定位到相邻两个标签之间（连续点击循环切换到更旧的区间）"
              placement="top"
              :show-after="500"
            >
              <el-button
                size="small"
                circle
                :icon="PriceTag"
                @click="locateTagInterval"
                :disabled="commits.length === 0"
              />
            </el-tooltip>
          </div>
        </div>
        <div class="range-slider">
          <el-slider
            v-model="commitRange"
            :min="1"
            :max="commits.length"
            range
            :disabled="commits.length === 0"
            @change="$emit('filter-commits')"
            :marks="{ 1: '最新', [commits.length]: '最旧' }"
          />
        </div>
        <div class="range-inputs">
          <el-input-number
            v-model="rangeStart"
            :min="1"
            :max="rangeEnd"
            :disabled="commits.length === 0"
            size="small"
            controls-position="right"
            @change="handleRangeStartChange"
            style="width: 120px"
          />
          <span class="range-separator">-</span>
          <el-input-number
            v-model="rangeEnd"
            :min="rangeStart"
            :max="commits.length"
            :disabled="commits.length === 0"
            size="small"
            controls-position="right"
            @change="handleRangeEndChange"
            style="width: 120px"
          />
          <span class="range-count"
            >(共 {{ rangeEnd - rangeStart + 1 }} 条)</span
          >
        </div>
      </div>
    </div>

    <!-- 统计信息 -->
    <div class="statistics" v-if="commits.length > 0">
      <el-row :gutter="16">
        <el-col :span="6">
          <div class="stat-item-compact">
            <span class="stat-value">{{ statistics.totalCommits }}</span>
            <span class="stat-label">总提交数</span>
          </div>
        </el-col>
        <el-col :span="6">
          <div class="stat-item-compact">
            <span class="stat-value">{{ statistics.contributors }}</span>
            <span class="stat-label">贡献者数</span>
          </div>
        </el-col>
        <el-col :span="6">
          <div class="stat-item-compact">
            <span class="stat-value">{{ statistics.timeSpan }}</span>
            <span class="stat-label">时间跨度(天)</span>
          </div>
        </el-col>
        <el-col :span="6">
          <div class="stat-item-compact">
            <span class="stat-value">{{
              statistics.averagePerDay.toFixed(1)
            }}</span>
            <span class="stat-label">平均提交/天</span>
          </div>
        </el-col>
      </el-row>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  Search,
  Refresh,
  FolderOpened,
  InfoFilled,
  PriceTag,
  CollectionTag,
  CircleClose,
} from "@element-plus/icons-vue";
import DropZone from "@/components/common/DropZone.vue";
import { customMessage } from "@/utils/customMessage";
import type { GitCommit, GitBranch } from "../types";
import type { GitHubRepositoryInfo } from "../data-sources/github";

interface Props {
  hasActiveFilters: boolean;
  filterSummary: string;
  loading: boolean;
  repoPath: string;
  selectedBranch: string;
  branches: GitBranch[];
  commits: GitCommit[];
  limitCount: number;
  batchSize: number;
  commitRange: [number, number];
  searchQuery: string;
  excludeQuery: string;
  dateRange: Date[] | null;
  authorFilter: string;
  reverseOrder: boolean;
  commitTypeFilter: string[];
  progress: {
    loading: boolean;
    loaded: number;
    total: number;
  };
  controlsCollapsed?: boolean;
  enriching?: boolean;
  remoteRepositoryInfo?: GitHubRepositoryInfo | null;
  statistics: {
    totalCommits: number;
    contributors: number;
    timeSpan: number;
    averagePerDay: number;
  };
}

const props = defineProps<Props>();

const emit = defineEmits<{
  "update:repoPath": [value: string];
  "update:githubRepo": [value: string];
  "update:repositorySource": [value: "local" | "github"];
  "update:selectedBranch": [value: string];
  "update:limitCount": [value: number];
  "update:batchSize": [value: number];
  "update:commitRange": [value: [number, number]];
  "update:searchQuery": [value: string];
  "update:excludeQuery": [value: string];
  "update:dateRange": [value: Date[] | null];
  "update:authorFilter": [value: string];
  "update:reverseOrder": [value: boolean];
  "update:commitTypeFilter": [value: string[]];
  "select-directory": [];
  "load-branches": [];
  "load-repository": [];
  "branch-change": [branch: string];
  "filter-commits": [];
  "clear-filters": [];
  "cancel-loading": [];
}>();

// 由于使用了 v-model，需要定义对应的计算属性
const repoPath = defineModel<string>("repoPath", { required: true });
const githubRepo = defineModel<string>("githubRepo", { required: true });
const repositorySource = defineModel<"local" | "github">("repositorySource", {
  required: true,
});
const selectedBranch = defineModel<string>("selectedBranch", {
  required: true,
});
const limitCount = defineModel<number>("limitCount", { required: true });

function loadAllCommits() {
  limitCount.value = 0;
  emit("load-repository");
}
const batchSize = defineModel<number>("batchSize", { required: true });
const commitRange = defineModel<[number, number]>("commitRange", {
  required: true,
});
const searchQuery = defineModel<string>("searchQuery", { required: true });
const excludeQuery = defineModel<string>("excludeQuery", { required: true });
const dateRange = defineModel<Date[] | null>("dateRange", { required: true });
const authorFilter = defineModel<string>("authorFilter", { required: true });
const reverseOrder = defineModel<boolean>("reverseOrder", { required: true });
const commitTypeFilter = defineModel<string[]>("commitTypeFilter", {
  required: true,
});

// 范围输入框的计算属性
const rangeStart = computed({
  get: () => commitRange.value[0],
  set: (val) => {
    commitRange.value = [val, commitRange.value[1]];
  },
});

const rangeEnd = computed({
  get: () => commitRange.value[1],
  set: (val) => {
    commitRange.value = [commitRange.value[0], val];
  },
});

// 处理范围输入变化
function handleRangeStartChange() {
  emit("filter-commits");
}

function handleRangeEndChange() {
  emit("filter-commits");
}

function handlePathDrop(paths: string[]) {
  emit("update:repoPath", paths[0]);
  emit("load-repository");
}

// 处理分支下拉框展开事件
function handleBranchDropdownVisibleChange(visible: boolean) {
  // 当下拉框展开且分支列表为空时，触发加载分支
  if (visible && props.branches.length === 0) {
    emit("load-branches");
  }
}

// 收集所有带标签的提交索引（从新到旧）
const tagIndices = computed(() => {
  const indices: number[] = [];
  for (let i = 0; i < props.commits.length; i++) {
    const commit = props.commits[i];
    if (commit.tags && commit.tags.length > 0) {
      indices.push(i);
    }
  }
  return indices;
});

// 滚动游标：分别记录单标签 / 区间标签的当前位置
const latestTagCursor = ref(0);
const tagIntervalCursor = ref(0);

// 当提交列表变化时重置游标
watch(
  () => props.commits,
  () => {
    latestTagCursor.value = 0;
    tagIntervalCursor.value = 0;
  }
);

// 定位到下一个标签（循环滚动）
function locateLatestTag() {
  if (props.commits.length === 0) return;

  const indices = tagIndices.value;
  if (indices.length === 0) {
    customMessage.warning("未找到版本标签");
    return;
  }

  // 取当前游标对应的标签
  const cursor = latestTagCursor.value % indices.length;
  const tagIndex = indices[cursor];
  const isLooped = latestTagCursor.value >= indices.length;

  commitRange.value = [1, tagIndex + 1];
  emit("filter-commits");

  const tagName = props.commits[tagIndex].tags?.[0];
  const positionInfo = `(${cursor + 1}/${indices.length})`;
  if (isLooped && cursor === 0) {
    customMessage.success(
      `已循环到最新标签 ${positionInfo}: 最新 到 ${tagName}`
    );
  } else {
    customMessage.success(`已定位范围 ${positionInfo}: 最新 到 ${tagName}`);
  }

  // 推进游标
  latestTagCursor.value = (latestTagCursor.value + 1) % indices.length;
}

// 定位到下一对相邻标签之间（循环滚动）
function locateTagInterval() {
  if (props.commits.length === 0) return;

  const indices = tagIndices.value;
  if (indices.length < 2) {
    customMessage.warning(
      indices.length === 1
        ? "仅找到一个标签，无法确定区间范围"
        : "未找到版本标签"
    );
    return;
  }

  // 可用区间数：相邻标签对的数量
  const intervalCount = indices.length - 1;
  const cursor = tagIntervalCursor.value % intervalCount;
  const isLooped = tagIntervalCursor.value >= intervalCount;

  const startIdx = indices[cursor];
  const endIdx = indices[cursor + 1];

  commitRange.value = [startIdx + 1, endIdx + 1];
  emit("filter-commits");

  const startTag = props.commits[startIdx].tags?.[0];
  const endTag = props.commits[endIdx].tags?.[0];
  const positionInfo = `(${cursor + 1}/${intervalCount})`;
  if (isLooped && cursor === 0) {
    customMessage.success(
      `已循环到最新区间 ${positionInfo}: ${startTag} 到 ${endTag}`
    );
  } else {
    customMessage.success(
      `已定位区间 ${positionInfo}: ${startTag} 到 ${endTag}`
    );
  }

  // 推进游标
  tagIntervalCursor.value = (tagIntervalCursor.value + 1) % intervalCount;
}
</script>

<style scoped>
.control-panel {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.filter-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background-color: color-mix(
    in srgb,
    var(--el-color-primary-light-5) 10%,
    transparent
  );
  border: 1px solid
    color-mix(in srgb, var(--el-color-primary-light-7) 50%, transparent);
  border-radius: 6px;
  color: var(--el-color-primary);
  font-size: 13px;
  animation: fadeIn 0.3s ease-in;
}

.progress-container {
  padding: 12px 16px;
  background: var(--card-bg);
  animation: fadeIn 0.3s ease-in;
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.progress-wrapper {
  display: flex;
  align-items: center;
  gap: 16px;
}

.progress-wrapper :deep(.el-button) {
  /* 视觉对齐微调：进度条容器通常比按钮高，且进度中心偏下，按钮需下移一点 */
  transform: translateY(2px);
}

.flex-1 {
  flex: 1;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.progress-text {
  font-size: 13px;
  color: var(--text-color);
  font-weight: 500;
}

.toolbar {
  padding: 12px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.toolbar-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.repository-input-group {
  display: flex;
  flex: 1 1 280px;
  min-width: 280px;
  align-items: center;
}

.source-select {
  width: 94px;
  flex: 0 0 94px;
}

.source-select :deep(.el-select__wrapper) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.local-repo-input,
.github-repo-input {
  flex: 1;
  min-width: 0;
}

.path-input-group {
  display: flex;
  align-items: center;
  min-width: 0;
}

.path-input-group > .el-input {
  min-width: 0;
}

.path-input-group > .el-button {
  margin-left: 8px;
}

.path-input-group :deep(.el-input__wrapper),
.github-repo-input :deep(.el-input__wrapper) {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.remote-repository-info {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
  padding: 8px 4px 0;
  color: var(--text-color-light);
  font-size: 12px;
}

.remote-repository-info strong {
  color: var(--text-color);
}

.branch-input {
  width: 200px;
}

.branch-select {
  width: 120px;
  flex-shrink: 0;
}

.limit-input,
.batch-input {
  width: 140px;
  flex-shrink: 0;
}

.load-btn {
  width: 130px;
  flex-shrink: 0;
}

.filters {
  padding: 12px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.filters-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.search-input {
  flex: 1;
  min-width: 160px;
}

.date-picker {
  min-width: 180px;
  flex-shrink: 0;
}

.author-input {
  width: 140px;
  flex-shrink: 0;
}

.exclude-input {
  width: 160px;
  flex-shrink: 0;
}

.type-select {
  width: 140px;
  flex-shrink: 0;
}

.reverse-checkbox {
  flex-shrink: 0;
  white-space: nowrap;
}

.clear-btn {
  flex-shrink: 0;
}

.range-selector {
  padding: 12px 16px 20px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.range-row {
  display: flex;
  align-items: center;
  gap: 16px;
}

.range-header {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-shrink: 0;
}

.range-slider {
  flex: 1;
  min-width: 200px;
}

.tag-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.range-label {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  white-space: nowrap;
}

.range-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.range-separator {
  font-size: 14px;
  color: var(--text-color-light);
  font-weight: 500;
}

.range-count {
  font-size: 13px;
  color: var(--text-color-light);
  white-space: nowrap;
}

.statistics {
  padding: 8px 16px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.stat-item-compact {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 4px 0;
}

.stat-value {
  font-size: 20px;
  font-weight: 600;
  color: var(--el-color-primary);
  line-height: 1.2;
}

.stat-label {
  font-size: 12px;
  color: var(--text-color-light);
  margin-top: 2px;
  line-height: 1;
}

.non-stream-tag,
.all-tag {
  font-size: 11px;
  color: var(--el-color-warning);
  margin-left: 4px;
  font-weight: bold;
}

.load-btn :deep(.el-button-group) {
  display: flex;
  width: 100%;
  white-space: nowrap;
}

.load-btn :deep(.el-button:first-child) {
  flex: 1;
}

:deep(.el-date-editor.el-range-editor) {
  width: 100% !important;
  box-sizing: border-box;
  max-width: 320px;
}

:deep(.el-date-editor .el-range-separator) {
  padding: 0 4px;
  line-height: 32px;
}

:deep(.el-date-editor .el-range-input) {
  font-size: 13px;
  flex: 1;
}
</style>
