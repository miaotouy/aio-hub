<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import type {
  RepositoryStorageEntry,
  RepositoryStorageKey,
  RepositoryStorageCompaction,
} from "@/shared/runtime/repository-storage";
import { createModuleLogger } from "@/utils/logger";
const visible = defineModel<boolean>({ required: true });
const logger = createModuleLogger("RepositoryStorage");
const entries = ref<RepositoryStorageEntry[]>([]);
const busy = ref(false);
const problem = ref("");
const receipt = ref<RepositoryStorageCompaction>();
const labels: Record<RepositoryStorageKey, string> = {
  sessions: "会话与子智能体",
  tools: "工具任务",
  worldbooks: "世界书",
  canvasFiles: "画布文件",
  canvasProjects: "画布项目",
  canvasRuntime: "画布预览",
  transcription: "转写任务",
};
const total = computed(() =>
  entries.value.reduce((sum, item) => sum + item.fileBytes + item.walBytes, 0)
);
function bytes(value: number) {
  if (value < 1024) return value + " B";
  const unit =
    value >= 1024 ** 3 ? 1024 ** 3 : value >= 1024 ** 2 ? 1024 ** 2 : 1024;
  return (
    (value / unit).toFixed(1) +
    (unit === 1024 ** 3 ? " GB" : unit === 1024 ** 2 ? " MB" : " KB")
  );
}
function failed(error: unknown) {
  logger.warn("数据库空间操作未完成", error);
  const message =
    error instanceof Error ? error.message : "操作未完成，请稍后重试";
  problem.value = /timed out/i.test(message)
    ? "后台尚未返回结果，整理可能仍在进行。请稍后刷新数据库占用后再操作。"
    : message;
}
async function refresh() {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    entries.value = await backgroundJsRuntimeBridge.call(
      "repositories.readStorage",
      null
    );
  } catch (error) {
    failed(error);
  } finally {
    busy.value = false;
  }
}
async function compact(item: RepositoryStorageEntry) {
  if (busy.value) return;
  // Claim the panel through confirmation, so a second click cannot queue another operation.
  busy.value = true;
  problem.value = "";
  receipt.value = undefined;
  try {
    try {
      await ElMessageBox.confirm(
        "将整理“" +
          labels[item.key] +
          "”的可复用空间，保留现有数据、任务回执和结果。请先完成后台任务及配置备份，整理期间等待操作结束。此操作需要额外临时磁盘空间。",
        "整理数据库空间",
        {
          confirmButtonText: "开始整理",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false,
        }
      );
    } catch {
      return;
    }
    const result =
      await backgroundJsRuntimeBridge.call<RepositoryStorageCompaction>(
        "repositories.compactStorage",
        { key: item.key }
      );
    receipt.value = result;
    entries.value = entries.value.map((entry) =>
      entry.key === result.key ? { ...result.after, key: result.key } : entry
    );
  } catch (error) {
    failed(error);
  } finally {
    busy.value = false;
  }
}
watch(visible, (value) => {
  if (value) void refresh();
});
</script>
<template>
  <BaseDialog
    v-model="visible"
    title="数据库空间"
    width="700px"
    max-height="80vh"
    :before-close="() => !busy"
  >
    <div class="storage-body" :aria-busy="busy">
      <div class="storage-toolbar">
        <span role="status">数据库占用 {{ bytes(total) }}</span>
        <el-button :loading="busy" @click="refresh">刷新</el-button>
      </div>
      <p class="storage-hint">
        清除任务结果后，数据库中的空闲页可供后续写入复用。整理可回收这部分磁盘空间，实际释放量以完成结果为准。
      </p>
      <p v-if="problem" class="storage-error" role="alert">{{ problem }}</p>
      <p v-if="receipt" class="storage-hint" role="status">
        {{ labels[receipt.key] }}整理完成，磁盘占用由
        {{ bytes(receipt.before.fileBytes + receipt.before.walBytes) }} 变为
        {{ bytes(receipt.after.fileBytes + receipt.after.walBytes) }}。
      </p>
      <div class="storage-list">
        <section v-for="item in entries" :key="item.key" class="storage-row">
          <div class="storage-details">
            <strong>{{ labels[item.key] }}</strong>
            <span
              >磁盘占用 {{ bytes(item.fileBytes + item.walBytes) }} · 可复用
              {{ bytes(item.reusableBytes) }}</span
            >
          </div>
          <el-button
            :disabled="busy || (!item.reusableBytes && !item.walBytes)"
            @click="compact(item)"
            >整理空间</el-button
          >
        </section>
      </div>
    </div>
  </BaseDialog>
</template>
<style scoped>
.storage-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.storage-toolbar,
.storage-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.storage-row {
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
}
.storage-list,
.storage-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.storage-details span,
.storage-hint {
  color: var(--text-color-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.storage-hint {
  margin: 0;
}
.storage-error {
  color: var(--error-color);
  overflow-wrap: anywhere;
  margin: 0;
}
</style>
