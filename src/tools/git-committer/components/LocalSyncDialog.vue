<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) | SPDX-License-Identifier: Apache-2.0 -->
<template>
  <el-dialog
    v-model="visible"
    title="本地仓库同步"
    width="min(560px, 94vw)"
    :lock-scroll="false"
    :close-on-click-modal="false"
    :close-on-press-escape="!syncing"
    :show-close="!syncing"
  >
    <div class="sync-pair">
      <div v-for="side in sides" :key="side" class="sync-row">
        <span>{{ labels[side] }}</span>
        <div class="sync-repo">
          <el-select
            v-model="paths[side]"
            filterable
            :aria-label="`${labels[side]}仓库`"
            placeholder="搜索仓库名或目录"
            :disabled="syncing"
          >
            <template #label="{ value }">
              <span class="sync-selection">
                <strong>{{ repoName(value) }}</strong>
                <span
                  v-if="preview?.[side] || repoStatuses[value]"
                  class="sync-branch"
                >
                  <GitBranch :size="13" />
                  {{ preview?.[side].branch ?? repoStatuses[value]?.branch }}
                </span>
              </span>
            </template>
            <el-option
              v-for="repo in repositories"
              :key="repo.id"
              :value="repo.path"
              :label="`${repo.alias || repo.name}  ${repo.path}`"
              :disabled="
                repo.path === paths[side === 'source' ? 'target' : 'source']
              "
            >
              <span class="sync-option" :title="repo.path">
                <strong>{{ repo.alias || repo.name }}</strong>
                <span>{{ repo.path }}</span>
              </span>
            </el-option>
          </el-select>
          <div class="sync-path" :title="paths[side]">
            {{ paths[side] || "请选择已添加的仓库" }}
          </div>
        </div>
      </div>
      <el-button
        circle
        :disabled="!paths.source || syncing"
        title="交换同步方向"
        aria-label="交换同步方向"
        @click="swap"
      >
        <ArrowUpDown :size="16" />
      </el-button>
    </div>
    <div class="sync-result" role="status">
      <div class="sync-summary">
        <span v-if="comparing">正在比较提交…</span>
        <span v-else-if="error" class="sync-error">{{ error }}</span>
        <span v-else-if="repositories.length < 2"
          >请先在左侧添加另一个本地仓库。</span
        >
        <span v-else-if="!preview">选择来源仓库后可比较两个分支。</span>
        <span v-else-if="!preview.sourceOnly && !preview.targetOnly"
          >两个分支已同步</span
        >
        <span v-else
          >来源独有 {{ preview.sourceOnly }} 个提交 · 目标独有
          {{ preview.targetOnly }} 个提交</span
        >
        <el-button
          v-if="paths.source"
          text
          circle
          size="small"
          aria-label="重新比较"
          title="重新比较"
          :disabled="comparing || syncing"
          @click="revision++"
        >
          <RefreshCw :size="14" />
        </el-button>
      </div>
      <div
        v-if="
          (preview?.sourceOnly || preview?.canRefreshUpstream) &&
          preview.blockedReason
        "
        class="sync-warning"
      >
        {{ preview.blockedReason }}
      </div>
      <div
        v-else-if="preview?.sourceOnly && preview.targetOnly"
        class="sync-warning"
      >
        两个分支已分叉，合并会在目标仓库创建一个提交。遇到冲突或可能覆盖本地改动时会停止。
      </div>
      <div v-else-if="preview?.canRefreshUpstream" class="sync-hint">
        上游记录已过期，刷新后会重新计算待推送和待拉取数量。
      </div>
      <div v-else-if="preview?.targetOnly" class="sync-hint">
        目标已包含来源的全部提交。可交换方向更新另一边。
      </div>
      <div v-else-if="!error" class="sync-hint">
        只同步已提交的更改。目标仓库可继续编辑，遇到可能覆盖的改动时会停止。
      </div>
    </div>
    <template #footer>
      <el-button :disabled="syncing" @click="visible = false">取消</el-button>
      <el-button
        type="primary"
        :disabled="!canSubmit"
        :loading="syncing"
        @click="submit"
      >
        {{
          preview?.canRefreshUpstream
            ? "刷新上游"
            : preview?.sourceOnly && preview.targetOnly
              ? "合并并创建提交"
              : "快进同步"
        }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from "vue";
import { ArrowUpDown, GitBranch, RefreshCw } from "lucide-vue-next";
import { usePageOverlay } from "@/composables/usePageOverlay";
import { invoke } from "@/platform/native/core";
import { customMessage } from "@/utils/customMessage";
import { errorHandler } from "../composables/useGitCommitterErrorHandler";
import { refreshStatus } from "../composables/useGitCommitterRunner";
import {
  localSyncTarget,
  recentLocalSyncPeers,
  repositories,
  repoStatuses,
  getRepoWorkflowState,
} from "../composables/useGitCommitterState";
import type { RepoStatus } from "../types";

interface Preview {
  source: Pick<RepoStatus, "branch" | "headCommitHash">;
  target: Pick<RepoStatus, "branch" | "headCommitHash">;
  sourceOnly: number;
  targetOnly: number;
  canRefreshUpstream: boolean;
  blockedReason: string | null;
}
const syncing = ref(false);
const { visible } = usePageOverlay(
  computed({
    get: () => !!localSyncTarget.value,
    set: (value) => {
      if (!value && !syncing.value) localSyncTarget.value = "";
    },
  })
);
const sides = ["source", "target"] as const;
const labels = { source: "来源", target: "目标" };
const target = localSyncTarget.value;
const peers = repositories.value.filter((r) => r.path !== target);
const paths = reactive({
  target,
  source:
    peers.find((r) => r.path === recentLocalSyncPeers.get(target))?.path ??
    (peers.length === 1 ? peers[0].path : ""),
});
const revision = ref(0);
const comparing = ref(false);
const preview = shallowRef<Preview>();
const canSubmit = computed(() => {
  const value = preview.value;
  return (
    !!value &&
    !value.blockedReason &&
    (value.sourceOnly > 0 || value.canRefreshUpstream)
  );
});
const error = ref("");
function repoName(path: string) {
  const repo = repositories.value.find((r) => r.path === path);
  return repo?.alias || repo?.name || path;
}
function swap() {
  [paths.source, paths.target] = [paths.target, paths.source];
}
function showError(e: unknown) {
  const issue = errorHandler.handle(e, { showToUser: false });
  // Git 会把可能被覆盖的文件列在错误标题之后，弹窗保留完整路径列表。
  error.value = issue.message;
}
watch(
  [() => paths.source, () => paths.target, revision],
  async ([sourcePath, path], _, onCleanup) => {
    preview.value = undefined;
    error.value = "";
    if (!sourcePath) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    comparing.value = true;
    try {
      const result = await invoke<Preview>("git_compare_local", {
        sourcePath,
        path,
      });
      if (!stale) preview.value = result;
    } catch (e) {
      if (!stale) showError(e);
    } finally {
      if (!stale) comparing.value = false;
    }
  },
  { immediate: true }
);

async function submit() {
  const expected = preview.value;
  if (!expected || !canSubmit.value || syncing.value) return;
  const { target: path, source: sourcePath } = paths;
  const workflow = getRepoWorkflowState(path);
  if (workflow.isPulling || workflow.isCommitting) {
    customMessage.warning("请等待目标仓库当前操作完成后再同步");
    return;
  }
  syncing.value = workflow.isPulling = true;
  try {
    await invoke<void>("git_sync_local", { path, sourcePath, expected });
    recentLocalSyncPeers.set(path, sourcePath);
    recentLocalSyncPeers.set(sourcePath, path);
    customMessage.success(
      expected.canRefreshUpstream
        ? "已刷新上游"
        : `已将 ${expected.sourceOnly} 个提交同步到 ${repoName(path)}`
    );
    localSyncTarget.value = "";
  } catch (e) {
    preview.value = undefined;
    showError(e);
  } finally {
    syncing.value = workflow.isPulling = false;
    await Promise.all([refreshStatus(path), refreshStatus(sourcePath)]);
  }
}
</script>

<style scoped>
.sync-pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px 12px;
}
.sync-pair > button {
  grid-area: 1 / 2 / 3 / 3;
}
.sync-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 12px;
  line-height: 32px;
}
.sync-path,
.sync-option span,
.sync-hint,
.sync-branch {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.sync-path {
  line-height: 18px;
  margin-top: 4px;
  overflow-wrap: anywhere;
}
.sync-selection,
.sync-option,
.sync-branch,
.sync-summary {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sync-branch {
  gap: 4px;
}
.sync-option {
  max-width: min(480px, 72vw);
}
.sync-option span,
.sync-selection strong,
.sync-branch {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sync-result {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.sync-summary {
  justify-content: space-between;
  min-height: 24px;
  font-weight: 500;
}
.sync-error {
  color: var(--el-color-danger);
  white-space: pre-line;
  overflow-wrap: anywhere;
  max-height: 120px;
  overflow: auto;
}
.sync-hint,
.sync-warning {
  line-height: 20px;
  margin-top: 4px;
}
.sync-warning {
  color: var(--el-color-warning);
  font-size: 13px;
}
</style>
