<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import type { RepositoryRecoveryStatus } from "@/shared/runtime/repository-archive";
import { formatDateTime } from "@/utils/time";
import { getAppConfigDir } from "@/utils/appPath";
import { invoke } from "@/platform/native/core";
import { relaunch } from "@/platform/native/process";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const visible = defineModel<boolean>({ required: true });
const logger = createModuleLogger("RepositoryRecovery");
const errors = createModuleErrorHandler("RepositoryRecovery");
const state = ref<RepositoryRecoveryStatus>();
const busy = ref(false);
const problem = ref("");
const summary = computed(() => {
  if (!state.value) return "检查中断导入留下的配置文件及旧内容保护区。";
  if (state.value.issues.length)
    return state.value.restartRequired
      ? "配置恢复需要处理。请先重启应用，让后台进入恢复状态。"
      : `有 ${state.value.pendingCount} 处文件现场需要检查。请将需要保留的改动另存，处理提示中的路径后重新尝试。`;
  if (state.value.retainedCount)
    return state.value.restartRequired
      ? "已采纳当前文件，旧内容与暂存继续保留。请重启应用以重新加载配置与数据库。"
      : `文件恢复检查已通过，另有 ${state.value.retainedCount} 处保留现场可供核对。`;
  return state.value.restartRequired
    ? "文件现场已处理完成，请重启应用以重新加载配置与数据库。"
    : "配置恢复检查完成，当前文件现场已清理。";
});
async function inspect(retry = false, reviewToken?: string) {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        reviewToken
          ? "repositories.preserveRecovery"
          : retry
            ? "repositories.retryRecovery"
            : "repositories.readRecovery",
        reviewToken ? { reviewToken } : null,
        120000
      );
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
    logger.error("配置恢复检查失败", error);
  } finally {
    busy.value = false;
  }
}
async function retry() {
  try {
    await ElMessageBox.confirm(
      "继续按已保存的提交结果完成恢复。需要保留的外部改动请先另存，目标、暂存和保护区仍会经过身份校验。",
      "重新尝试配置恢复",
      {
        confirmButtonText: "重新尝试",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  await inspect(true);
}
async function preserve() {
  const token = state.value?.reviewToken;
  if (!token) return;
  try {
    await ElMessageBox.confirm(
      `将采纳当前 ${state.value!.pendingCount} 个目标文件并停止本次自动补偿。请先人工核对关联配置。旧内容、暂存及原恢复记录继续保留，可在“已保留现场”查看；重启后直接加载当前文件。`,
      "采纳当前文件并保留现场",
      {
        confirmButtonText: "确认采纳",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  await inspect(false, token);
}
async function openDirectory() {
  try {
    await invoke("open_file_directory", { filePath: await getAppConfigDir() });
  } catch (error) {
    errors.error(error, "打开配置目录失败");
  }
}
async function restart() {
  try {
    await ElMessageBox.confirm(
      "应用将关闭并重新加载，请先保存其他工作。",
      "重启应用",
      {
        confirmButtonText: "重启",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  busy.value = true;
  try {
    await relaunch();
  } catch (error) {
    errors.error(error, "重启失败，请手动退出后重新打开应用");
  } finally {
    busy.value = false;
  }
}
watch(visible, (value) => {
  if (value) {
    state.value = undefined;
    void inspect();
  }
});
</script>
<template>
  <BaseDialog
    v-model="visible"
    title="配置恢复检查"
    width="700px"
    max-height="80vh"
  >
    <div class="recovery-body" :aria-busy="busy">
      <p role="status">{{ summary }}</p>
      <p v-if="problem" class="recovery-error" role="alert">{{ problem }}</p>
      <p v-if="state?.reviewProblem" class="recovery-hint">
        {{ state.reviewProblem }}
      </p>
      <p
        v-if="state && state.pendingCount > state.issues.length"
        class="recovery-hint"
      >
        先显示前 {{ state.issues.length }} 处现场，处理后刷新可继续查看。
      </p>
      <ol v-if="state?.issues.length" class="recovery-issues">
        <li v-for="issue in state.issues" :key="issue.backupPath">
          <p>{{ issue.reason || issue.message }}</p>
          <dl>
            <dt>目标文件</dt>
            <dd>{{ issue.targetPath }}</dd>
            <dt>旧内容保护区</dt>
            <dd>{{ issue.backupPath }}</dd>
            <dt>暂存路径</dt>
            <dd>{{ issue.stagePath }}</dd>
          </dl>
          <p v-if="!issue.retryable" class="recovery-hint">
            此现场需要人工核对；请保留文件和恢复记录。
          </p>
        </li>
      </ol>
      <details v-if="state?.retainedCount" class="retained-sites">
        <summary>已保留现场（{{ state.retainedCount }} 处）</summary>
        <p class="recovery-hint">
          这些目标已由人工采纳。旧内容与暂存保留在原路径，可按需另存供后续核对。
        </p>
        <ol class="recovery-issues">
          <li v-for="site in state.retained" :key="site.backupPath">
            <p class="recovery-hint">
              保留于
              {{
                formatDateTime(new Date(site.retainedAt), "yyyy-MM-dd HH:mm:ss")
              }}
            </p>
            <dl>
              <dt>当前目标</dt>
              <dd>{{ site.targetPath }}</dd>
              <dt>旧内容保护区</dt>
              <dd>{{ site.backupPath }}</dd>
              <dt>暂存路径</dt>
              <dd>{{ site.stagePath }}</dd>
            </dl>
          </li>
        </ol>
        <p
          v-if="state.retainedCount > state.retained.length"
          class="recovery-hint"
        >
          显示最近 {{ state.retained.length }} 处保留现场。
        </p>
      </details>
    </div>
    <template #footer>
      <el-button :disabled="busy" @click="openDirectory"
        >打开配置目录</el-button
      >
      <el-button :loading="busy" @click="inspect()">刷新检查</el-button>
      <el-button
        v-if="state?.preserveAllowed"
        type="warning"
        plain
        :disabled="busy || !!problem"
        @click="preserve"
        >采纳当前文件</el-button
      >
      <el-button
        v-if="state?.restartRequired"
        type="primary"
        :disabled="busy"
        @click="restart"
        >重启应用</el-button
      >
      <el-button
        v-else
        type="primary"
        :disabled="busy || !state?.retryAllowed || !!problem"
        @click="retry"
        >重新尝试恢复</el-button
      >
    </template>
  </BaseDialog>
</template>
<style scoped>
.recovery-body {
  color: var(--text-color);
}
.recovery-body p {
  margin: 0 0 12px;
}
.recovery-issues {
  margin: 0;
  padding-left: 24px;
}
.recovery-issues li {
  padding: 12px 0;
  border-top: 1px solid var(--border-color);
}
.recovery-issues dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  margin: 0 0 12px;
}
.recovery-issues dt,
.recovery-hint {
  color: var(--text-color-secondary);
}
.recovery-issues dd {
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
}
.retained-sites {
  margin-top: 16px;
}
.retained-sites summary {
  margin-bottom: 12px;
  cursor: pointer;
}
.recovery-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
</style>
