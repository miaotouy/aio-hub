<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useRouter } from "vue-router";
import { RefreshCw, Image } from "lucide-vue-next";
import { listen } from "@/platform/native/events";
import type {
  ComfyEditorOutputs,
  ComfyMethods,
  EditorOutputRequest,
  EditorReceipt,
} from "@/shared/runtime/comfyui";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { openMediaGallery } from "../media-generator/composables/workflowImages";
import { execute, query } from "./comfyClient";

const router = useRouter();
const errors = createModuleErrorHandler("comfyui/editor-outputs");
const jobs = shallowRef<EditorOutputRequest[]>([]);
const selected = ref(0);
const preview = shallowRef<ComfyMethods["previewEditorOutputs"][1]>();
const problem = ref("");
const saving = ref(false);
const saved = ref(0);
let revision = 0;

function close() {
  if (saving.value) return;
  ++revision;
  jobs.value = [];
}
function receive({
  connectionId,
  editorUrl,
  sourceApiBaseUrl,
  content,
}: ComfyEditorOutputs) {
  if (jobs.value.length) {
    customMessage.warning("请先处理当前收录窗口");
    return;
  }
  try {
    const receipts: unknown = JSON.parse(content);
    if (!Array.isArray(receipts) || !receipts.length || receipts.length > 20)
      throw new Error("无效的任务列表");
    jobs.value = receipts.map(
      ({ promptId, clientId, created }: EditorReceipt) => {
        if (
          typeof promptId !== "string" ||
          typeof clientId !== "string" ||
          !Number.isSafeInteger(created)
        )
          throw new Error("无效的任务记录");
        return {
          connectionId,
          editorUrl,
          sourceApiBaseUrl,
          promptId,
          clientId,
          created,
        };
      }
    );
    selected.value = 0;
    void refresh();
  } catch (error) {
    errors.error(error, "读取编辑器任务失败，请重新启用工具栏");
  }
}
async function refresh() {
  const current = ++revision;
  preview.value = undefined;
  problem.value = "";
  saved.value = 0;
  try {
    const result = await query(
      "previewEditorOutputs",
      jobs.value[selected.value]
    );
    if (current === revision) preview.value = result;
  } catch (error) {
    if (current !== revision) return;
    problem.value =
      error instanceof Error ? error.message : "读取输出失败，请检查连接后刷新";
    errors.handle(error, { showToUser: false });
  }
}
async function collect() {
  if (saving.value || !preview.value?.files.length || preview.value.collected)
    return;
  saving.value = true;
  problem.value = "";
  try {
    const ids = await execute(
      "collectEditorOutputs",
      jobs.value[selected.value]
    );
    saved.value = ids.length;
    preview.value = { ...preview.value, collected: true };
  } catch (error) {
    problem.value =
      error instanceof Error ? error.message : "收录失败，请检查连接后重试";
    errors.handle(error, { showToUser: false });
  } finally {
    saving.value = false;
  }
}
async function gallery() {
  try {
    await openMediaGallery(router);
    close();
  } catch (error) {
    errors.error(error, "打开媒体画廊失败，请重试");
  }
}
let disposed = false;
let off: (() => void) | undefined;
onMounted(async () => {
  try {
    off = await listen<ComfyEditorOutputs>("comfyui:outputs", ({ payload }) =>
      receive(payload)
    );
    if (disposed) off();
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
});
onBeforeUnmount(() => {
  disposed = true;
  off?.();
});
</script>

<template>
  <BaseDialog
    :model-value="jobs.length > 0"
    title="收录编辑器输出"
    width="520px"
    :before-close="() => !saving"
    @update:model-value="close"
  >
    <div v-if="jobs.length" class="outputs">
      <div class="source">
        <strong>{{ preview?.connectionName || "ComfyUI 编辑器" }}</strong>
        <span>{{ jobs[selected].sourceApiBaseUrl }}</span>
      </div>
      <div class="selection">
        <el-select
          v-model="selected"
          :disabled="saving"
          aria-label="本页提交的任务"
          @change="refresh"
        >
          <el-option
            v-for="(job, i) in jobs"
            :key="job.promptId"
            :value="i"
            :label="`${i === 0 ? '最近一次' : `第 ${jobs.length - i} 次`} · ${new Date(job.created).toLocaleString()}`"
          />
        </el-select>
        <el-button :icon="RefreshCw" :disabled="saving" @click="refresh"
          >刷新</el-button
        >
      </div>
      <template v-if="preview?.files.length">
        <strong>图片输出 · {{ preview.files.length }} 张</strong>
        <ul>
          <li v-for="(file, i) in preview.files" :key="i">
            <Image :size="15" /><span>{{ file }}</span>
          </li>
        </ul>
      </template>
      <div v-if="problem" role="alert">{{ problem }}</div>
      <div v-else-if="preview?.collected" role="status">
        {{ saved ? `已将 ${saved} 张图片收录到媒体画廊` : "这次运行已收录" }}
      </div>
      <span v-else-if="!preview">正在读取图片输出…</span>
      <span v-else
        >将图片保存到本机画廊，来源为 ComfyUI。相同图片自动合并。</span
      >
    </div>
    <template #footer>
      <el-button :disabled="saving" @click="close">{{
        preview?.collected ? "完成" : "取消"
      }}</el-button>
      <el-button v-if="preview?.collected" type="primary" @click="gallery"
        >查看画廊</el-button
      >
      <el-button
        v-else
        type="primary"
        :loading="saving"
        :disabled="!preview?.files.length"
        @click="collect"
        >收录到画廊</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.outputs {
  display: grid;
  gap: 14px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.source {
  display: grid;
  gap: 2px;
}
.selection,
li {
  display: flex;
  align-items: center;
  gap: 10px;
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 30vh;
  overflow: auto;
}
li {
  padding: 5px 0;
}
li svg {
  flex-shrink: 0;
  color: var(--el-color-primary);
}
.source span,
.outputs > span {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
[role="alert"] {
  color: var(--el-color-danger);
}
[role="status"] {
  color: var(--el-color-success);
}
</style>
