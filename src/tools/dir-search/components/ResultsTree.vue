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
  <div class="results-tree">
    <!-- 状态栏 -->
    <div
      v-if="search.summary.value || search.isSearching.value"
      class="results-tree__status"
    >
      <template v-if="search.isSearching.value">
        <el-icon class="is-loading"><Loading /></el-icon>
        <span>
          搜索中... {{ search.progress.value?.filesScanned ?? 0 }} 文件已扫描
          <template
            v-if="
              search.progress.value && search.progress.value.totalMatches > 0
            "
          >
            · {{ search.progress.value.totalMatches }} 个结果 ·
            {{ search.progress.value.filesMatched }} 文件
          </template>
        </span>
        <button class="results-tree__cancel-btn" @click="search.cancelSearch">
          取消
        </button>
      </template>
      <template v-else-if="search.summary.value">
        <span class="results-tree__summary">
          {{ search.totalMatches.value }} 个结果 ·
          {{ search.totalFiles.value }} 文件 ·
          {{ search.summary.value.durationMs.toFixed(0) }}ms
        </span>
        <span
          v-if="search.summary.value.cancelled"
          class="results-tree__cancelled"
          >(已取消)</span
        >
      </template>
    </div>

    <p v-if="summaryNotice" class="results-tree__notice" role="status">
      {{ summaryNotice }}
    </p>

    <!-- 结果区域 -->
    <div class="results-tree__list">
      <template
        v-if="
          search.resultsList.value.length === 0 &&
          !search.isSearching.value &&
          search.summary.value
        "
      >
        <div class="results-tree__empty">
          <SearchX :size="32" />
          <span>{{
            summaryNotice ? "可调整搜索后重试" : "未找到匹配结果"
          }}</span>
        </div>
      </template>

      <!-- 树形目录视图 -->
      <DirectoryTreeView
        v-if="
          uiState.viewMode.value === 'tree' &&
          search.resultsList.value.length > 0
        "
        ref="treeViewRef"
      />

      <!-- 列表视图 -->
      <template v-else-if="uiState.viewMode.value === 'list'">
        <div
          v-for="fileResult in search.resultsList.value"
          :key="fileResult.filePath"
          class="results-tree__file"
        >
          <!-- 文件头 -->
          <div
            class="results-tree__file-header"
            @click="search.toggleFileExpand(fileResult.filePath)"
            @contextmenu="onFileContextMenu($event, fileResult)"
          >
            <ChevronRight
              :size="14"
              class="results-tree__chevron"
              :class="{
                expanded: search.expandedFiles.value.has(fileResult.filePath),
              }"
            />
            <FileIcon :size="14" class="results-tree__file-icon" />
            <span
              class="results-tree__file-name"
              :title="fileResult.relativePath"
            >
              {{ getFileName(fileResult.relativePath) }}
            </span>
            <span class="results-tree__file-dir">
              {{ getFileDir(fileResult.relativePath) }} </span
            ><span class="results-tree__match-count">{{
              fileResult.matches.length
            }}</span>
            <!-- 文件级悬停操作图标 -->
            <span class="results-tree__file-actions">
              <el-tooltip
                v-if="search.showReplace.value"
                content="替换该文件所有匹配"
                placement="top"
                :show-after="500"
              >
                <Replace
                  :size="16"
                  class="results-tree__file-action-icon"
                  @click.stop="actions.handleReplaceFile(fileResult.filePath)"
                />
              </el-tooltip>
              <el-tooltip
                content="从结果中移除该文件"
                placement="top"
                :show-after="500"
              >
                <X
                  :size="16"
                  class="results-tree__file-action-icon results-tree__file-action-icon--dismiss"
                  @click.stop="search.dismissFile(fileResult.filePath)"
                />
              </el-tooltip>
            </span>
          </div>

          <!-- 匹配项列表 -->
          <div
            v-if="search.expandedFiles.value.has(fileResult.filePath)"
            class="results-tree__matches"
          >
            <!-- 上下文块模式 -->
            <ContextBlockView
              v-if="contextEnabled && hasContextData(fileResult)"
              :blocks="getContextBlocks(fileResult)"
              @select-match="
                (lineNum) => onContextMatchSelect(fileResult, lineNum)
              "
              @contextmenu="
                (ev, lineNum) =>
                  onContextMatchContextMenu(ev, fileResult, lineNum)
              "
            />
            <!-- 普通单行模式 -->
            <template v-else>
              <ResultItem
                v-for="(match, idx) in fileResult.matches"
                :key="`${fileResult.filePath}-${idx}`"
                :match="match"
                :show-replace="search.showReplace.value"
                :is-selected="
                  search.selectedFilePath.value === fileResult.filePath &&
                  selectedLine === match.lineNumber
                "
                @select="onMatchSelect(fileResult.filePath, match)"
                @dismiss="search.dismissMatch(fileResult.filePath, idx)"
                @replace-match="
                  actions.handleReplaceMatch(fileResult.filePath, idx)
                "
                @contextmenu="onMatchContextMenu($event, fileResult, idx)"
              />
            </template>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, inject } from "vue";
import { ChevronRight, SearchX, X, Replace } from "lucide-vue-next";
import { Loading } from "@element-plus/icons-vue";
import { FileIcon } from "lucide-vue-next";
import ResultItem from "./ResultItem.vue";
import ContextBlockView from "./ContextBlockView.vue";
import DirectoryTreeView from "./DirectoryTreeView.vue";
import type { FileSearchResult, SearchMatch, ContextBlock } from "../types";
import type { ContextMenuItem } from "../composables/useContextMenu";
import { buildContextBlocks } from "../composables/useContextBlocks";
import { useDirSearchContext } from "../composables/useDirSearchContext";
import { useDirSearchUiState } from "../composables/useDirSearchUiState";

const search = useDirSearchContext();
const uiState = useDirSearchUiState();
const summaryNotice = computed(() => {
  switch (search.summary.value?.stopReason) {
    case "busy":
      return "已有搜索正在运行，请等待结束后重试。";
    case "deadline":
      return "搜索已达到时限，可缩小目录或增加筛选后重试。";
    case "fileLimit":
      return "已达到扫描预算，可缩小目录或增加筛选后重试。";
    case "matchLimit":
      return "已达到结果上限，可调整上限或缩小搜索范围。";
    default:
      return "";
  }
});

const actions = inject("dirSearchActions") as {
  handleSelectMatch: (filePath: string, match: SearchMatch) => void;
  handleReplaceFile: (filePath: string) => void;
  handleReplaceMatch: (filePath: string, matchIndex: number) => void;
  handleContextMenu: (
    event: MouseEvent,
    items: ContextMenuItem[],
    context: Record<string, unknown>
  ) => void;
};

const treeViewRef = ref<InstanceType<typeof DirectoryTreeView> | null>(null);
const contextEnabled = computed(() => uiState.contextLinesEnabled.value);
const contextLinesCount = computed(() => uiState.contextLinesCount.value);
const selectedLine = ref<number | null>(null);

function getFileName(relativePath: string): string {
  const parts = relativePath.split("/");
  return parts[parts.length - 1] || relativePath;
}

function getFileDir(relativePath: string): string {
  const parts = relativePath.split("/");
  if (parts.length <= 1) return "";
  return parts.slice(0, -1).join("/");
}

function getFileExtension(relativePath: string): string {
  const fileName = getFileName(relativePath);
  const dotIndex = fileName.lastIndexOf(".");
  return dotIndex > 0 ? fileName.slice(dotIndex) : "";
}

/** 检查文件结果是否包含上下文数据 */
function hasContextData(fileResult: FileSearchResult): boolean {
  return fileResult.matches.some((m) => m.contextBefore || m.contextAfter);
}

/** 获取文件的上下文块（带缓存） */
const contextBlocksCache = new WeakMap<FileSearchResult, ContextBlock[]>();
function getContextBlocks(fileResult: FileSearchResult): ContextBlock[] {
  let cached = contextBlocksCache.get(fileResult);
  if (!cached) {
    cached = buildContextBlocks(fileResult.matches, contextLinesCount.value);
    contextBlocksCache.set(fileResult, cached);
  }
  return cached;
}

function onMatchSelect(filePath: string, match: SearchMatch) {
  selectedLine.value = match.lineNumber;
  search.selectFile(filePath);
  actions.handleSelectMatch(filePath, match);
}

/** 上下文块中点击匹配行 */
function onContextMatchSelect(
  fileResult: FileSearchResult,
  lineNumber: number
) {
  const match = fileResult.matches.find((m) => m.lineNumber === lineNumber);
  if (match) {
    selectedLine.value = lineNumber;
    search.selectFile(fileResult.filePath);
    actions.handleSelectMatch(fileResult.filePath, match);
  }
}

/** 上下文块中右键匹配行 */
function onContextMatchContextMenu(
  event: MouseEvent,
  fileResult: FileSearchResult,
  lineNumber: number
) {
  const matchIndex = fileResult.matches.findIndex(
    (m) => m.lineNumber === lineNumber
  );
  if (matchIndex >= 0) {
    onMatchContextMenu(event, fileResult, matchIndex);
  }
}

/** 文件级右键菜单 */
function onFileContextMenu(event: MouseEvent, fileResult: FileSearchResult) {
  const ext = getFileExtension(fileResult.relativePath);
  const items: ContextMenuItem[] = [
    ...(search.showReplace.value
      ? [{ id: "replace-all", label: "全部替换" }]
      : []),
    { id: "dismiss-file", label: "消除" },
    { id: "sep-1", label: "", separator: true },
    ...(ext
      ? [
          { id: "exclude-type", label: `从搜索中排除 *${ext}` },
          { id: "include-type", label: `在搜索中仅包含 *${ext}` },
          { id: "sep-2", label: "", separator: true },
        ]
      : []),
    { id: "copy-name", label: "复制文件名" },
    { id: "copy-path", label: "复制路径" },
    { id: "copy-all-matches", label: "复制当前文件所有匹配" },
    { id: "copy-all-results", label: "复制所有搜索结果" },
    { id: "sep-3", label: "", separator: true },
    { id: "copy-to", label: "复制到..." },
    { id: "move-to", label: "移动到..." },
    { id: "sep-4", label: "", separator: true },
    { id: "reveal-in-explorer", label: "在资源管理器中显示" },
  ];

  actions.handleContextMenu(event, items, {
    type: "file",
    filePath: fileResult.filePath,
    relativePath: fileResult.relativePath,
    extension: ext,
  });
}

/** 匹配项级右键菜单 */
function onMatchContextMenu(
  event: MouseEvent,
  fileResult: FileSearchResult,
  matchIndex: number
) {
  event.preventDefault();
  event.stopPropagation();

  const match = fileResult.matches[matchIndex];
  const items: ContextMenuItem[] = [
    ...(search.showReplace.value
      ? [{ id: "replace-match", label: "替换" }]
      : []),
    { id: "dismiss-match", label: "消除" },
    { id: "sep-1", label: "", separator: true },
    { id: "copy-line", label: "复制匹配行" },
    { id: "copy-all-matches", label: "复制当前文件所有匹配" },
    { id: "copy-all-results", label: "复制所有搜索结果" },
  ];

  actions.handleContextMenu(event, items, {
    type: "match",
    filePath: fileResult.filePath,
    relativePath: fileResult.relativePath,
    matchIndex,
    lineContent: match.lineContent,
    lineNumber: match.lineNumber,
    matchStart: match.matchStart,
  });
}

/** 展开所有（含树形视图的目录节点） */
function expandAllTree() {
  treeViewRef.value?.expandAllDirs();
}

/** 折叠所有（含树形视图的目录节点） */
function collapseAllTree() {
  treeViewRef.value?.collapseAllDirs();
}

/** 展开指定的目录路径列表 */
function expandDirs(paths: string[]) {
  treeViewRef.value?.expandDirs(paths);
}

defineExpose({ expandAllTree, collapseAllTree, expandDirs });
</script>

<style scoped>
.results-tree {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.results-tree__status {
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.results-tree__cancel-btn {
  margin-left: auto;
  padding: 2px 8px;
  border: 1px solid var(--el-color-danger);
  border-radius: 3px;
  background: transparent;
  color: var(--el-color-danger);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s;
}

.results-tree__cancel-btn:hover {
  background-color: var(--el-color-danger);
  color: #fff;
}

.results-tree__summary {
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  color: var(--el-text-color-regular);
}

.results-tree__cancelled {
  color: var(--el-color-warning);
}

.results-tree__notice {
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  margin: 0;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--el-color-warning);
  border-bottom: 1px solid var(--border-color);
}

.results-tree__list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}

.results-tree__empty {
  border-radius: 8px;
  margin: 24px 12px;
  height: auto;
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 16px;
  color: var(--el-text-color-placeholder);
  font-size: 13px;
}

.results-tree__file {
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  margin-bottom: 2px;
}

.results-tree__file-header {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  cursor: pointer;
  font-size: 12px;
  border-radius: 3px;
  transition: background-color 0.1s;
  user-select: none;
}

.results-tree__file-header:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.06)
  );
}

.results-tree__chevron {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
  transition: transform 0.15s;
}

.results-tree__chevron.expanded {
  transform: rotate(90deg);
}

.results-tree__file-icon {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}

.results-tree__file-name {
  font-weight: 500;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.results-tree__file-dir {
  color: var(--el-text-color-secondary);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
}

.results-tree__match-count {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 8px;
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.12)
  );
  color: var(--el-color-primary);
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
}

/* 文件级悬停操作图标 */
.results-tree__file-actions {
  display: none;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: 4px;
  line-height: 1;
}

.results-tree__file-header:hover .results-tree__file-actions {
  display: flex;
}

.results-tree__file-action-icon {
  color: var(--el-text-color-secondary);
  cursor: pointer;
  border-radius: 3px;
}

.results-tree__file-action-icon:hover {
  color: var(--el-color-primary);
}

.results-tree__file-action-icon--dismiss:hover {
  color: var(--el-color-danger);
}

.results-tree__matches {
  padding: 2px 0;
}
</style>
