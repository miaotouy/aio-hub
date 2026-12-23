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
    class="git-committer-right-sidebar"
    :style="{ '--git-graph-remote': GIT_GRAPH_REMOTE_COLOR }"
  >
    <!-- 上半部分：简易 Commit 历史树 -->
    <div class="section-wrapper history-section">
      <div class="section-header">
        <History :size="16" class="history-icon" />
        <span class="section-title">最近提交历史</span>
        <el-icon
          v-if="isLoadingHistory && commits.length > 0"
          class="is-loading refresh-spinner"
          :size="14"
        >
          <Loading />
        </el-icon>
      </div>
      <div
        v-if="upstreamOutsideHistory"
        class="upstream-notice"
        :title="upstreamTitle"
      >
        <Cloud :size="12" />
        <span>{{ upstream?.name }} · {{ upstreamOutsideHistory }}</span>
      </div>
      <div
        class="section-content history-content"
        @scroll="handleHistoryScroll"
      >
        <div
          v-if="isLoadingHistory && commits.length === 0"
          class="loading-wrapper"
        >
          <el-icon class="is-loading" :size="18"><Loading /></el-icon>
          <span class="loading-text text-secondary">正在加载历史...</span>
        </div>
        <div v-else-if="commits.length === 0" class="empty-tip">
          暂无提交记录
        </div>
        <div v-else class="commit-tree">
          <CommitDetailPopover
            v-for="commit in commits"
            :key="commit.hash"
            :commit="commit"
          >
            <div
              class="commit-node"
              :class="{
                expanded: isExpanded(commit.hash),
                selected: selectedHash === commit.hash,
                'is-upstream': upstream?.hash === commit.hash,
                'is-head': currentStatus?.headCommitHash === commit.hash,
              }"
              @contextmenu.prevent="showCommitMenu(commit, $event)"
            >
              <!-- Git 时间线分支连线与节点 -->
              <CommitGraphTrack
                :graph-item="timelineGraph.items.get(commit.hash)"
                :max-lanes="timelineGraph.maxLanes"
                :lane-width="16"
                :node-y="11"
                :is-upstream="upstream?.hash === commit.hash"
                :is-head="currentStatus?.headCommitHash === commit.hash"
              />
              <!-- 提交内容 -->
              <div class="commit-info">
                <div class="commit-msg-row">
                  <button
                    type="button"
                    class="commit-chevron"
                    :class="{ open: isExpanded(commit.hash) }"
                    :aria-expanded="isExpanded(commit.hash)"
                    :aria-label="
                      isExpanded(commit.hash) ? '收起提交文件' : '展开提交文件'
                    "
                    @click="toggleExpand(commit)"
                  >
                    <ChevronRight :size="12" />
                  </button>
                  <span
                    class="commit-msg"
                    :title="commit.message"
                    @click="toggleExpand(commit)"
                  >
                    {{ commit.message }}
                  </span>
                  <div
                    v-if="
                      currentStatus?.headCommitHash === commit.hash ||
                      upstream?.hash === commit.hash ||
                      tagLabelsByCommit.has(commit.hash)
                    "
                    class="commit-refs"
                  >
                    <span
                      v-if="currentStatus?.headCommitHash === commit.hash"
                      class="commit-ref commit-local"
                      :title="`当前本地分支：${currentStatus.branch}`"
                    >
                      <GitBranch :size="11" />
                      <span>{{ currentStatus.branch }}</span>
                    </span>
                    <span
                      v-if="upstream?.hash === commit.hash"
                      class="commit-ref commit-upstream"
                      :title="upstreamTitle"
                    >
                      <Cloud :size="11" />
                      <span>{{ upstream.name }}</span>
                    </span>
                    <span
                      v-if="tagLabelsByCommit.has(commit.hash)"
                      class="commit-ref commit-tag"
                      :title="tagLabelsByCommit.get(commit.hash)"
                    >
                      <Tag :size="11" />
                      <span>{{ tagLabelsByCommit.get(commit.hash) }}</span>
                    </span>
                  </div>
                  <el-tooltip
                    content="打开更改"
                    placement="top"
                    :show-after="200"
                  >
                    <button
                      class="open-changes-btn"
                      type="button"
                      aria-label="打开更改"
                      @click.stop="openCommitChanges(commit)"
                    >
                      <FileDiff :size="13" />
                    </button>
                  </el-tooltip>
                </div>
                <div class="commit-meta-row" @click="toggleExpand(commit)">
                  <span class="commit-hash">{{
                    commit.hash.substring(0, 7)
                  }}</span>
                  <span class="commit-author">{{ commit.author }}</span>
                  <span class="commit-date">{{ formatTime(commit.date) }}</span>
                </div>

                <!-- 展开的更改文件列表 -->
                <div v-if="isExpanded(commit.hash)" class="commit-files">
                  <div
                    v-if="isLoadingFiles(commit.hash)"
                    class="commit-files-tip"
                  >
                    <el-icon class="is-loading" :size="12"><Loading /></el-icon>
                    <span>正在加载变更...</span>
                  </div>
                  <div
                    v-else-if="filesFor(commit.hash).length === 0"
                    class="commit-files-tip"
                  >
                    无文件变更
                  </div>
                  <div
                    v-else
                    v-for="file in filesFor(commit.hash)"
                    :key="file.path"
                    class="commit-file"
                    :title="file.path"
                    @click.stop="
                      openCommitFile(
                        commit.hash,
                        file.path,
                        shouldPreviewFile(singleClickOpensPermanentTab, $event)
                      )
                    "
                    @dblclick.stop="
                      openCommitFile(commit.hash, file.path, false)
                    "
                    @contextmenu.prevent.stop="
                      showCommitFileMenu(commit, file, $event)
                    "
                  >
                    <FileIcon
                      :file-name="file.path"
                      :size="14"
                      class="commit-file-icon"
                    />
                    <span class="commit-file-name">{{
                      getFileName(file.path)
                    }}</span>
                    <span class="commit-file-dir">{{
                      getFileDir(file.path)
                    }}</span>
                    <span class="commit-file-stats">
                      <span v-if="file.additions" class="cf-add"
                        >+{{ file.additions }}</span
                      >
                      <span v-if="file.deletions" class="cf-del"
                        >-{{ file.deletions }}</span
                      >
                    </span>
                    <span
                      class="commit-file-status"
                      :class="file.status.toLowerCase()"
                      >{{ file.status }}</span
                    >
                  </div>
                </div>
              </div>
            </div>
          </CommitDetailPopover>
          <div v-if="isLoadingMoreHistory" class="load-more-tip">
            正在加载更多...
          </div>
          <div v-else-if="hasMoreHistory" class="load-more-tip">
            向下滚动加载更多
          </div>
        </div>
      </div>
    </div>

    <!-- 下半部分：提交统计图表 -->
    <div class="section-wrapper chart-section">
      <div class="section-header">
        <BarChart3 :size="16" class="chart-icon" />
        <span class="section-title">近 14 天提交频次</span>
      </div>
      <div class="section-content chart-content">
        <CommitChart :commits="chartCommits" />
      </div>
    </div>
    <CreateTagDialog
      v-if="showCreateTagDialog"
      v-model="showCreateTagDialog"
      :repo-path="currentRepoPath"
      :target-hash="tagTargetHash"
    />
  </div>
</template>

<script setup lang="ts">
import CreateTagDialog from "./CreateTagDialog.vue";
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  ref,
  watch,
} from "vue";
import {
  History,
  BarChart3,
  ChevronRight,
  Cloud,
  GitBranch,
  FileDiff,
  Tag,
} from "lucide-vue-next";
import CommitGraphTrack from "./CommitGraphTrack.vue";
import {
  computeTimelineGraph,
  GIT_GRAPH_REMOTE_COLOR,
} from "../utils/gitTimelineGraph";
import { shouldPreviewFile } from "../utils/gitTabs";
import { Loading } from "@element-plus/icons-vue";
import { ElMessageBox } from "element-plus";
import { invoke } from "@/platform/native/core";
import { formatDistanceToNow, parseISO } from "date-fns";
import { zhCN } from "date-fns/locale";
import FileIcon from "@/components/common/FileIcon.vue";
import {
  currentRepoPath,
  currentStatus,
  singleClickOpensPermanentTab,
} from "../composables/useGitCommitterState";
import CommitChart from "./CommitChart.vue";
import CommitDetailPopover from "./CommitDetailPopover.vue";
import { errorHandler } from "../composables/useGitCommitterErrorHandler";
import {
  clearCommitDetailsCache,
  loadCommitDetail,
} from "../composables/useCommitDetails";
import {
  openCommitChangesTab,
  openCommitFileDiffTab,
} from "../composables/useGitCommitterRunner";
import {
  createBranch,
  currentOverviewTags,
} from "../composables/useGitOverview";
import { useGitContextMenu } from "../composables/useGitContextMenu";
import { getRemoteInfo } from "../composables/useGitRemoteInfo";
import {
  buildCommitContextMenuItems,
  buildCommitFileContextMenuItems,
} from "../contextMenus";
import {
  copyTextToClipboard,
  getFileName,
  getFileDir,
  joinRepoPath,
} from "../utils";
import { customMessage } from "@/utils/customMessage";
import type { CommitFileChange, GitCommitSummary, GitTagItem } from "../types";

const showCreateTagDialog = ref(false);
const tagTargetHash = ref("");

const commits = ref<GitCommitSummary[]>([]);
const chartCommits = ref<GitCommitSummary[]>([]);
const tags = ref<GitTagItem[]>([]);
const tagLabelsByCommit = computed(() => {
  const labels = new Map<string, string>();
  for (const { hash, name } of tags.value) {
    const previous = labels.get(hash);
    labels.set(hash, previous ? `${previous}, ${name}` : name);
  }
  return labels;
});
const timelineGraph = computed(() =>
  computeTimelineGraph(commits.value, currentStatus.value?.upstream?.hash)
);
const upstream = computed(() => currentStatus.value?.upstream);
const upstreamTitle = computed(
  () => `${upstream.value?.name} 的位置（以最近一次获取或推送后的记录为准）`
);
const upstreamOutsideHistory = computed(() => {
  if (
    !upstream.value ||
    commits.value.length === 0 ||
    commits.value.some((commit) => commit.hash === upstream.value?.hash)
  )
    return "";
  const behind = currentStatus.value?.behind ?? 0;
  return behind > 0
    ? `远端另有 ${behind} 个提交`
    : "位于更早的提交，向下滚动查看";
});
const isLoadingHistory = ref(false);
const isLoadingMoreHistory = ref(false);
const hasMoreHistory = ref(true);
const historySkip = ref(0);
const HISTORY_PAGE_SIZE = 30;
let historyRequestId = 0;
let isActive = true;
let needsHistoryReload = false;
let isLoadingChart = false;
// 记录上次加载历史的仓库与分支，用于区分「同仓库 HEAD 更新」与「仓库/分支切换」
let lastHistoryRepo = "";
let lastHistoryBranch = "";

// ===== 展开 / 选中状态（支持同时展开多个提交） =====
const expandedHashes = ref<Set<string>>(new Set());
const selectedHash = ref("");
const loadingHashes = ref<Set<string>>(new Set());
const commitFiles = ref<Record<string, CommitFileChange[]>>({});

const chartCutoff = () => Date.now() - 14 * 24 * 60 * 60 * 1000;

// ===== 加载 Commit 历史 =====
const loadHistoryPage = async (
  reset = false,
  requestId = historyRequestId,
  keepExisting = false
) => {
  if (!isActive || requestId !== historyRequestId) return;
  if (!currentRepoPath.value || !currentStatus.value?.branch) {
    commits.value = [];
    return;
  }
  const branch = currentStatus.value.branch;
  if (reset) {
    historySkip.value = 0;
    hasMoreHistory.value = true;
    // HEAD 更新刷新时保留旧列表，数据到达后整体替换，避免刷新期间列表消失
    if (!keepExisting) commits.value = [];
  }
  if (
    !hasMoreHistory.value ||
    isLoadingHistory.value ||
    isLoadingMoreHistory.value
  )
    return;
  const isInitial = historySkip.value === 0;
  if (isInitial) isLoadingHistory.value = true;
  else isLoadingMoreHistory.value = true;
  const list = await errorHandler.wrapAsync(
    () =>
      invoke<GitCommitSummary[]>("git_get_incremental_commits", {
        path: currentRepoPath.value,
        branch,
        skip: historySkip.value,
        limit: HISTORY_PAGE_SIZE,
      }),
    { userMessage: "加载提交历史失败", showToUser: false }
  );
  if (requestId !== historyRequestId) return;
  const page = list || [];
  // wrapAsync 失败时返回 null，此时保留旧数据，避免误清列表或误判已到末尾
  if (list !== null) {
    if (page.length < HISTORY_PAGE_SIZE) hasMoreHistory.value = false;
    if (reset) {
      commits.value = page;
      historySkip.value = page.length;
    } else if (page.length > 0) {
      commits.value = [...commits.value, ...page];
      historySkip.value += page.length;
    }
  }
  if (isInitial) isLoadingHistory.value = false;
  else isLoadingMoreHistory.value = false;
};

const loadChartHistory = async (requestId = historyRequestId) => {
  if (requestId !== historyRequestId) return;
  if (!currentRepoPath.value || !currentStatus.value?.branch) {
    chartCommits.value = [];
    return;
  }
  const branch = currentStatus.value.branch;
  const result: GitCommitSummary[] = [];
  let skip = 0;
  const limit = 200;
  const cutoff = chartCutoff();
  while (isActive && requestId === historyRequestId) {
    const list = await errorHandler.wrapAsync(
      () =>
        invoke<GitCommitSummary[]>("git_get_incremental_commits", {
          path: currentRepoPath.value,
          branch,
          skip,
          limit,
        }),
      { userMessage: "加载提交统计失败", showToUser: false }
    );
    if (requestId !== historyRequestId) return;
    const page = list || [];
    result.push(...page);
    if (page.length < limit) break;
    const oldest = page[page.length - 1];
    if (oldest && new Date(oldest.date).getTime() < cutoff) break;
    skip += page.length;
  }
  if (isActive && requestId === historyRequestId) chartCommits.value = result;
};

const resetInteractionState = (keepExisting = false) => {
  // HEAD 更新刷新时保留旧提交的展开状态与文件缓存，仅移除已不存在的提交
  if (keepExisting) {
    const validHashes = new Set(commits.value.map((c) => c.hash));
    for (const hash of expandedHashes.value) {
      if (!validHashes.has(hash)) expandedHashes.value.delete(hash);
    }
    for (const hash of loadingHashes.value) {
      if (!validHashes.has(hash)) loadingHashes.value.delete(hash);
    }
    for (const hash of Object.keys(commitFiles.value)) {
      if (!validHashes.has(hash)) delete commitFiles.value[hash];
    }
    if (selectedHash.value && !validHashes.has(selectedHash.value)) {
      selectedHash.value = "";
    }
    return;
  }
  expandedHashes.value = new Set();
  loadingHashes.value = new Set();
  commitFiles.value = {};
  selectedHash.value = "";
  clearCommitDetailsCache();
};

const loadHistory = async () => {
  if (!isActive) {
    needsHistoryReload = true;
    return;
  }
  needsHistoryReload = false;
  const requestId = ++historyRequestId;
  isLoadingChart = false;
  isLoadingHistory.value = false;
  isLoadingMoreHistory.value = false;
  if (!currentRepoPath.value || !currentStatus.value?.branch) {
    lastHistoryRepo = "";
    lastHistoryBranch = "";
    commits.value = [];
    chartCommits.value = [];
    resetInteractionState();
    return;
  }
  const repoPath = currentRepoPath.value;
  const branch = currentStatus.value.branch;
  // 同仓库同分支的 HEAD 更新（提交后）走静默刷新：旧列表保持可见，只刷新交互状态
  const keepExisting =
    repoPath === lastHistoryRepo && branch === lastHistoryBranch;
  lastHistoryRepo = repoPath;
  lastHistoryBranch = branch;
  resetInteractionState(keepExisting);
  isLoadingChart = true;
  try {
    await Promise.all([
      loadHistoryPage(true, requestId, keepExisting),
      loadChartHistory(requestId),
    ]);
  } finally {
    if (requestId === historyRequestId) isLoadingChart = false;
  }
};

const suspendHistory = () => {
  isActive = false;
  needsHistoryReload ||=
    isLoadingHistory.value || isLoadingMoreHistory.value || isLoadingChart;
  // 已发出的 IPC 无法撤回，用请求代次丢弃迟到结果并停止后续分页。
  historyRequestId++;
  isLoadingHistory.value = false;
  isLoadingMoreHistory.value = false;
  isLoadingChart = false;
};

onDeactivated(suspendHistory);
onBeforeUnmount(suspendHistory);
onActivated(() => {
  if (isActive) return;
  isActive = true;
  if (needsHistoryReload) void loadHistory();
});

const handleHistoryScroll = (event: Event) => {
  const element = event.target as HTMLElement;
  if (
    isActive &&
    element.clientHeight > 0 &&
    element.scrollTop > 0 &&
    element.scrollHeight - element.scrollTop - element.clientHeight < 80
  ) {
    void loadHistoryPage();
  }
};

// ===== 提交展开与文件导航 =====
const isExpanded = (hash: string): boolean => expandedHashes.value.has(hash);

const isLoadingFiles = (hash: string): boolean => loadingHashes.value.has(hash);

const filesFor = (hash: string): CommitFileChange[] =>
  commitFiles.value[hash] || [];

const toggleExpand = async (commit: GitCommitSummary) => {
  selectedHash.value = commit.hash;
  if (expandedHashes.value.has(commit.hash)) {
    expandedHashes.value.delete(commit.hash);
    return;
  }
  expandedHashes.value.add(commit.hash);
  if (commitFiles.value[commit.hash]) return;

  loadingHashes.value.add(commit.hash);
  const detail = await loadCommitDetail(currentRepoPath.value, commit.hash);
  commitFiles.value[commit.hash] = detail?.files || [];
  loadingHashes.value.delete(commit.hash);
};

const openCommitFile = (
  hash: string,
  filePath: string,
  preview = !singleClickOpensPermanentTab.value
) => {
  selectedHash.value = hash;
  openCommitFileDiffTab(hash, filePath, { preview });
};

const openCommitChanges = (commit: GitCommitSummary) => {
  selectedHash.value = commit.hash;
  openCommitChangesTab(commit.hash);
};

// ===== 提交历史右键菜单 =====
const contextMenu = useGitContextMenu();

const showCommitMenu = (commit: GitCommitSummary, event: MouseEvent) => {
  contextMenu.show(
    event,
    buildCommitContextMenuItems({ isExpanded: isExpanded(commit.hash) }),
    {
      dispatch: (itemId) => handleCommitMenuAction(itemId, commit),
    }
  );
};

const showCommitFileMenu = (
  commit: GitCommitSummary,
  file: CommitFileChange,
  event: MouseEvent
) => {
  contextMenu.show(event, buildCommitFileContextMenuItems(), {
    dispatch: (itemId) => handleCommitFileMenuAction(itemId, commit, file),
  });
};

const handleCommitMenuAction = async (
  itemId: string,
  commit: GitCommitSummary
) => {
  switch (itemId) {
    case "commit:open-changes":
      openCommitChanges(commit);
      break;
    case "commit:toggle-expand":
      toggleExpand(commit);
      break;
    case "commit:copy-hash":
      await copyTextToClipboard(commit.hash, "已复制提交哈希");
      break;
    case "commit:copy-message":
      await copyTextToClipboard(commit.message, "已复制提交信息");
      break;
    case "commit:open-remote": {
      const info = await getRemoteInfo(currentRepoPath.value);
      if (!info) {
        customMessage.warning("未找到已知远端平台，无法打开提交页");
        break;
      }
      await errorHandler.wrapAsync(
        () => invoke("open_url", { url: info.buildCommitUrl(commit.hash) }),
        { userMessage: "打开远端提交页失败" }
      );
      break;
    }
    case "commit:create-branch": {
      ElMessageBox.prompt(
        `在此提交 (${commit.hash.substring(0, 7)}) 上创建新分支：`,
        "新建分支",
        {
          confirmButtonText: "创建分支",
          cancelButtonText: "取消",
          inputPlaceholder: "输入分支名称，例如 feature/xxx",
          inputPattern: /\S+/,
          inputErrorMessage: "分支名不能为空",
          lockScroll: false,
        }
      )
        .then(async ({ value }) => {
          if (value && currentRepoPath.value) {
            await createBranch(
              currentRepoPath.value,
              value.trim(),
              commit.hash
            );
          }
        })
        .catch(() => {});
      break;
    }
    case "commit:create-tag": {
      tagTargetHash.value = commit.hash;
      showCreateTagDialog.value = true;
      break;
    }
  }
};

const handleCommitFileMenuAction = async (
  itemId: string,
  commit: GitCommitSummary,
  file: CommitFileChange
) => {
  switch (itemId) {
    case "commit-file:open-diff":
      openCommitFileDiffTab(commit.hash, file.path);
      break;
    case "commit-file:copy-path":
      await copyTextToClipboard(
        joinRepoPath(currentRepoPath.value, file.path),
        "已复制完整路径"
      );
      break;
    case "commit-file:copy-relative":
      await copyTextToClipboard(file.path, "已复制相对路径");
      break;
  }
};

// 标签独立更新，保留提交分页、展开状态与滚动位置。
watch(
  [currentRepoPath, currentOverviewTags],
  async ([path, refreshedTags], [previousPath], onCleanup) => {
    if (refreshedTags) {
      tags.value = refreshedTags;
      return;
    }
    if (path !== previousPath) tags.value = [];
    if (!path || path === "__panorama__") return;

    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    const data = await errorHandler.wrapAsync(
      () => invoke<GitTagItem[]>("git_get_tags", { path }),
      { userMessage: "读取提交标签失败", showToUser: false }
    );
    if (!cancelled && data) tags.value = data;
  },
  { immediate: true }
);

// 仅在当前分支或 HEAD 变化时刷新历史，避免工作区状态轮询重复读取提交记录。
watch(
  [
    currentRepoPath,
    () => currentStatus.value?.branch,
    () => currentStatus.value?.headCommitHash,
  ],
  () => {
    loadHistory();
  },
  { immediate: true }
);

// ===== 格式化时间 =====
const formatTime = (dateStr: string) => {
  try {
    return formatDistanceToNow(parseISO(dateStr), {
      addSuffix: true,
      locale: zhCN,
    });
  } catch {
    return dateStr;
  }
};
</script>

<style scoped>
.git-committer-right-sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  flex-shrink: 0;
  border-left: var(--border-width) solid var(--border-color);
}

.section-wrapper {
  display: flex;
  flex-direction: column;
  padding: 12px;
  overflow: hidden;
  box-sizing: border-box;
}

.history-section {
  flex: 1;
  border-bottom: var(--border-width) solid var(--border-color);
}

.chart-section {
  height: 220px;
  flex-shrink: 0;
}

.section-header {
  display: flex;
  align-items: center;
  margin-bottom: 12px;
  flex-shrink: 0;
}

.history-icon {
  margin-right: 6px;
}

.chart-icon {
  margin-right: 6px;
}

.loading-text {
  margin-left: 8px;
  font-size: 12px;
}

.section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.refresh-spinner {
  margin-left: auto;
  color: var(--el-text-color-secondary);
}

.section-content {
  flex: 1;
  min-height: 0;
  position: relative;
}

.history-content {
  overflow-y: auto;
  overflow-x: hidden;
}

.chart-content {
  overflow: hidden;
}

.loading-wrapper {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-tip {
  padding: 24px;
  text-align: center;
  color: var(--el-text-color-placeholder);
  font-size: 12px;
}

.load-more-tip {
  padding: 8px 0 2px;
  text-align: center;
  font-size: 10px;
  color: var(--el-text-color-placeholder);
}

/* Commit 历史树 */
.commit-tree {
  display: flex;
  flex-direction: column;
}
.commit-node {
  display: flex;
  gap: 4px;
  position: relative;
  padding: 0 4px;
  border-radius: 4px;
  transition: background-color 0.15s ease;
}

.commit-node:hover {
  background: var(--el-fill-color-light);
}

.commit-node.selected {
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

.commit-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding-bottom: 6px;
}

.commit-msg-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  height: 22px;
}

.commit-chevron {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 20px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
}

.commit-chevron svg {
  transition: transform 0.15s ease;
}

.commit-chevron.open svg {
  transform: rotate(90deg);
}

.commit-chevron:focus-visible {
  outline: 1px solid var(--el-color-primary);
  border-radius: 3px;
}

.commit-hash {
  font-family: monospace;
  font-size: 10px;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
}

.commit-msg {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 20px;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.open-changes-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity 0.15s ease,
    background-color 0.15s ease;
}

.commit-node:hover .open-changes-btn,
.commit-node.selected .open-changes-btn,
.open-changes-btn:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.open-changes-btn:hover {
  background-color: var(--el-fill-color-dark);
}

.open-changes-btn:focus-visible {
  outline: 1px solid var(--el-color-primary);
  outline-offset: -1px;
}

.commit-meta-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 16px;
  font-size: 10px;
  line-height: 16px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  padding-left: 16px;
}

.commit-refs {
  display: flex;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 46%;
}

.commit-ref {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  height: 18px;
  padding: 0 6px;
  border-radius: 9px;
  background: color-mix(in srgb, currentColor 15%, transparent);
  font-size: 10px;
  line-height: 18px;
}

.commit-local {
  color: var(--el-color-primary);
}

.commit-upstream {
  color: var(--git-graph-remote);
}

.commit-tag {
  color: var(--el-color-warning);
}

.commit-ref svg,
.upstream-notice svg {
  flex-shrink: 0;
}

.commit-ref span,
.upstream-notice span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.upstream-notice {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.commit-author {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.commit-date {
  flex-shrink: 0;
  margin-left: auto;
}

/* 展开的更改文件列表 */
.commit-files {
  display: flex;
  flex-direction: column;
  margin-top: 4px;
  border-left: 1px solid var(--border-color);
  padding-left: 4px;
}

.commit-files-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  font-size: 10px;
  color: var(--el-text-color-placeholder);
}

.commit-file {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  cursor: pointer;
  min-width: 0;
  transition: background-color 0.15s ease;
}

.commit-file:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.06)
  );
}

.commit-file-icon {
  flex-shrink: 0;
}

.commit-file-name {
  flex-shrink: 0;
  max-width: 40%;
  font-size: 11px;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.commit-file-dir {
  flex: 1;
  min-width: 0;
  font-size: 10px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.commit-file-stats {
  flex-shrink: 0;
  display: flex;
  gap: 3px;
  font-size: 10px;
  font-family: monospace;
}

.cf-add {
  color: var(--el-color-success);
}

.cf-del {
  color: var(--el-color-danger);
}

.commit-file-status {
  flex-shrink: 0;
  width: 12px;
  text-align: center;
  font-family: monospace;
  font-weight: bold;
  font-size: 10px;
}

.commit-file-status.m {
  color: var(--el-color-warning);
}
.commit-file-status.a {
  color: var(--el-color-success);
}
.commit-file-status.d {
  color: var(--el-color-danger);
}
.commit-file-status.r,
.commit-file-status.c,
.commit-file-status.t {
  color: var(--el-color-info);
}
</style>
