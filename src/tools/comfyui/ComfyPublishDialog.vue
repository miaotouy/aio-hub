<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { listen } from "@/platform/native/events";
import type { ComfyMethods, ComfyPublication } from "@/shared/runtime/comfyui";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { execute, query, publishedApp } from "./comfyClient";

const errors = createModuleErrorHandler("comfyui/publish");
const draft = shallowRef<ComfyPublication>();
const preview = shallowRef<ComfyMethods["previewPublish"][1]>();
const name = ref("");
const linkAppId = ref("");
const linked = computed(() =>
  preview.value?.linkableApps?.find((app) => app.appId === linkAppId.value)
);
const problem = ref("");
const saving = ref(false);

async function receive(value: ComfyPublication) {
  if (draft.value) {
    customMessage.warning("请先处理当前发布，再从编辑器发布下一份工作流");
    return;
  }
  // Keep the editor and both graphs together until this exact draft is confirmed.
  draft.value = value;
  preview.value = undefined;
  linkAppId.value = "";
  name.value = "";
  problem.value = "";
  try {
    const result = await query("previewPublish", value);
    if (draft.value === value) preview.value = result;
  } catch (error) {
    if (draft.value === value) {
      problem.value =
        error instanceof Error ? error.message : "读取工作流失败，请重新发布";
      errors.handle(error, { showToUser: false });
    }
  }
}

async function submit() {
  const title = linked.value?.name ?? name.value.trim();
  if (saving.value || !draft.value || !preview.value || !title) return;
  saving.value = true;
  problem.value = "";
  try {
    publishedApp.value = await execute("publish", {
      ...draft.value,
      name: title,
      ...(linked.value && { linkAppId: linked.value.appId }),
      confirmedApiBaseUrl: preview.value.apiBaseUrl,
    });
    draft.value = undefined;
    customMessage.success(
      linked.value
        ? `已为「${publishedApp.value.name}」关联画布`
        : `已将「${publishedApp.value.name}」添加到媒体生成中心的工作流应用`
    );
  } catch (error) {
    problem.value = error instanceof Error ? error.message : "发布失败，请重试";
    errors.handle(error, { showToUser: false });
  } finally {
    saving.value = false;
  }
}

let disposed = false;
let unlisten: (() => void) | undefined;
onMounted(async () => {
  try {
    const off = await listen<ComfyPublication>(
      "comfyui:publish",
      ({ payload }) => receive(payload)
    );
    if (disposed) off();
    else unlisten = off;
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
});
onBeforeUnmount(() => {
  disposed = true;
  unlisten?.();
});
</script>

<template>
  <BaseDialog
    :model-value="!!draft"
    title="发布到工作流应用"
    width="540px"
    :before-close="() => !saving"
    @update:model-value="draft = undefined"
  >
    <div v-if="draft" class="publication">
      <template v-if="preview">
        <el-select
          v-if="preview.linkableApps?.length"
          placeholder="新建工作流应用"
          v-model="linkAppId"
          aria-label="发布方式"
          :disabled="saving"
        >
          <el-option label="新建工作流应用" value="" />
          <el-option
            v-for="app in preview.linkableApps"
            :key="app.appId"
            :value="app.appId"
            :label="`关联画布到「${app.name}」`"
          />
        </el-select>
        <el-input
          v-if="!linked"
          v-model="name"
          aria-label="应用名称"
          placeholder="应用名称"
          maxlength="80"
          :disabled="saving"
        />
        <dl>
          <dt>编辑来源</dt>
          <dd>
            {{ preview.connectionName }}<small>{{ draft.editorUrl }}</small>
          </dd>
          <template v-if="!linked">
            <dt>默认运行位置</dt>
            <dd>{{ preview.apiBaseUrl }}</dd>
            <dt>公开输入</dt>
            <dd>{{ preview.inputs.join("、") || "使用画布中保存的参数" }}</dd>
            <dt>图片输出</dt>
            <dd>{{ preview.outputs.join("、") }}</dd>
          </template>
        </dl>
        <small v-if="linked"
          >执行图一致。仅为原应用补充画布，保留原有参数、默认运行位置和历史记录。请先检查画布中是否含有私密信息。</small
        >
        <small v-else
          >将画布和执行图保存到本机，包括提示词和节点参数。请先确认工作流里没有密钥等私密信息。生成任务由你稍后手动运行。</small
        >
      </template>
      <span v-else-if="!problem">正在检查画布和执行图…</span>
      <div v-if="problem" role="alert">{{ problem }}</div>
    </div>
    <template #footer>
      <el-button :disabled="saving" @click="draft = undefined">取消</el-button>
      <el-button
        type="primary"
        :disabled="!preview || (!linked && !name.trim())"
        :loading="saving"
        @click="submit"
        >{{ linked ? "确认关联" : "确认发布" }}</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.publication {
  display: grid;
  gap: 16px;
  min-height: 72px;
  max-height: 60vh;
  overflow: auto;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
dl {
  margin: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px 16px;
}
dd {
  margin: 0;
}
dt,
small {
  color: var(--el-text-color-secondary);
}
small {
  display: block;
  font-size: 13px;
}
[role="alert"] {
  color: var(--el-color-danger);
}
</style>
