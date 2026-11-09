<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import type { RepositoryRecoveryStatus } from "@/shared/runtime/repository-archive";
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
  return state.value.restartRequired
    ? "文件现场已处理完成，请重启应用以重新加载配置与数据库。"
    : "配置恢复检查完成，当前文件现场已清理。";
});
async function inspect(retry = false) {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        retry ? "repositories.retryRecovery" : "repositories.readRecovery",
        null,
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
    </div>
    <template #footer>
      <el-button :disabled="busy" @click="openDirectory"
        >打开配置目录</el-button
      >
      <el-button :loading="busy" @click="inspect()">刷新检查</el-button>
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
.recovery-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
</style>
