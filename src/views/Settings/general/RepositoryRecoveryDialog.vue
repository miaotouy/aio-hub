<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import type { RepositoryRecoveryStatus } from "@/shared/runtime/repository-archive";
import { invoke } from "@/platform/native/core";
import { relaunch } from "@/platform/native/process";
import { getAppConfigDir } from "@/utils/appPath";
import { formatBytes } from "@/utils/fileUtils";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const visible = defineModel<boolean>({ required: true });
const state = ref<RepositoryRecoveryStatus>();
const busy = ref(false);
const problem = ref("");
const errors = createModuleErrorHandler("RepositoryRecovery");
const labels = { input: "导入暂存", legacy: "遗留目录", backup: "遗留备份" };
async function inspect(
  method:
    | "repositories.readRecovery"
    | "repositories.retryRecovery"
    | "repositories.cleanupRecovery" = "repositories.readRecovery"
) {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    state.value =
      await backgroundJsRuntimeBridge.call<RepositoryRecoveryStatus>(
        method,
        null,
        120000
      );
  } catch (error) {
    problem.value =
      error instanceof Error
        ? error.message
        : "恢复检查未完成，请打开配置目录查看后重试";
    errors.error(error, "恢复检查未完成，请打开配置目录查看后重试");
  } finally {
    busy.value = false;
  }
}
async function openDirectory(directory?: string) {
  try {
    await invoke("open_file_directory", {
      filePath: directory ?? (await getAppConfigDir()),
    });
  } catch (error) {
    errors.error(error, "打开文件夹失败");
  }
}
async function cleanup() {
  try {
    await ElMessageBox.confirm(
      "将清理已结束导入的可确认暂存与旧临时日志。正在使用的输入会保留。",
      "清理临时文件",
      {
        type: "warning",
        confirmButtonText: "清理",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  await inspect("repositories.cleanupRecovery");
}
async function restart() {
  try {
    await relaunch();
  } catch (error) {
    errors.error(error, "重启应用失败，请手动退出后重新打开");
  }
}
watch(
  visible,
  (value) => {
    if (value) void inspect();
  },
  { immediate: true }
);
</script>
<template>
  <BaseDialog
    v-model="visible"
    title="配置恢复检查"
    width="700px"
    max-height="80vh"
  >
    <section class="recovery-body" :aria-busy="busy">
      <p class="recovery-hint">
        查看未完成导入、遗留目录与备份的占用。其他文件可在文件夹中自行整理。
      </p>
      <p v-if="problem || state?.problem" class="recovery-error" role="alert">
        {{ problem || state?.problem }}
      </p>
      <div
        v-for="issue in state?.issues"
        :key="issue.targetPath"
        class="recovery-entry"
      >
        <strong>文件恢复待处理</strong>
        <p>{{ issue.message }}</p>
        <p v-if="issue.reason" class="recovery-error">{{ issue.reason }}</p>
        <div
          v-for="item in [
            { label: '目标文件', path: issue.targetPath },
            { label: '暂存文件', path: issue.stagePath },
            { label: '旧内容', path: issue.backupPath },
          ]"
          :key="item.label"
          class="recovery-path"
        >
          <span>{{ item.label }}：{{ item.path }}</span>
          <el-button size="small" @click="openDirectory(item.path)"
            >打开文件夹</el-button
          >
        </div>
      </div>
      <div
        v-for="entry in state?.directories"
        :key="entry.path"
        class="recovery-entry"
      >
        <div class="recovery-heading">
          <strong>{{ labels[entry.kind] }}</strong
          ><span>{{ formatBytes(entry.bytes) }}</span
          ><el-tag v-if="entry.active" size="small">正在使用</el-tag>
        </div>
        <div class="recovery-path">
          <span>{{ entry.path }}</span
          ><el-button size="small" @click="openDirectory(entry.path)"
            >打开文件夹</el-button
          >
        </div>
        <p v-if="entry.problem" class="recovery-hint">{{ entry.problem }}</p>
      </div>
      <p
        v-if="state && !state.directories.length && !state.issues.length"
        class="recovery-hint"
      >
        当前暂无待处理的导入或遗留目录。
      </p>
    </section>
    <template #footer>
      <el-button :disabled="busy" @click="openDirectory()"
        >打开配置目录</el-button
      >
      <el-button :loading="busy" @click="inspect()">刷新</el-button>
      <el-button :disabled="busy || !state" @click="cleanup"
        >一键清理临时文件</el-button
      >
      <el-button
        v-if="state?.retryAllowed"
        type="primary"
        :disabled="busy"
        @click="inspect('repositories.retryRecovery')"
        >重新尝试恢复</el-button
      >
      <el-button
        v-if="state?.restartRequired"
        type="primary"
        :disabled="busy"
        @click="restart"
        >重启应用</el-button
      >
    </template>
  </BaseDialog>
</template>
<style scoped>
.recovery-body {
  color: var(--text-color);
}
.recovery-hint {
  color: var(--text-color-secondary);
}
.recovery-body p {
  margin: 8px 0;
}
.recovery-entry {
  padding: 14px 0;
  border-top: 1px solid var(--border-color);
}
.recovery-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}
.recovery-path {
  display: flex;
  align-items: start;
  gap: 12px;
  margin-top: 10px;
}
.recovery-path span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
}
.recovery-path .el-button {
  flex: none;
}
.recovery-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
</style>
