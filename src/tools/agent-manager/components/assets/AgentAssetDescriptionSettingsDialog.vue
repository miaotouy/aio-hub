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

<script setup lang="ts">
import { ref, watch, onScopeDispose } from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import {
  createAssetDescriptionSettingsEditor,
  DEFAULT_ASSET_DESCRIPTION_PROMPT,
} from "../../services/agentAssetDescriptionSettings";
import {
  getAssetDescriptionBindings,
  type AssetDescriptionBinding,
} from "../../services/agentAssetDescriptionService";
const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "open-transcription-settings"): void;
}>();
const errorHandler = createModuleErrorHandler("AssetDescriptionSettings");
const editor = createAssetDescriptionSettingsEditor();
const { config, loading, saving, error, dirty, hasPendingSave, ready } = editor;
onScopeDispose(editor.stop);
const bindings = ref<AssetDescriptionBinding[]>([]),
  bindingError = ref("");
let loadVersion = 0;
const loadBindings = async () => {
  const version = ++loadVersion;
  bindingError.value = "";
  try {
    const models = await getAssetDescriptionBindings();
    if (version === loadVersion) bindings.value = models;
  } catch (error) {
    if (version === loadVersion) {
      bindingError.value =
        error instanceof Error ? error.message : "模型配置加载失败";
      errorHandler.handle(error, { showToUser: false });
    }
  }
};
watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      void editor.refresh();
      void loadBindings();
    } else loadVersion++;
  },
  { immediate: true }
);
const confirmDiscard = async () => {
  if (saving.value) return false;
  if (!dirty.value && !hasPendingSave.value) return true;
  try {
    await ElMessageBox.confirm(
      "放弃当前编辑并读取已保存的描述生成设置？",
      "重新加载设置",
      {
        confirmButtonText: "重新加载",
        cancelButtonText: "保留编辑",
        lockScroll: false,
      }
    );
    return true;
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      errorHandler.handle(error, { showToUser: false });
    return false;
  }
};
const reload = async () => {
  if (await confirmDiscard()) {
    await editor.refresh(true);
    void loadBindings();
  }
};
const beforeClose = async () => {
  if (!(await confirmDiscard())) return false;
  if (dirty.value || hasPendingSave.value) return editor.refresh(true);
  return true;
};
const close = async () => {
  if (await beforeClose()) emit("update:modelValue", false);
};
const openTranscription = async () => {
  if (await beforeClose()) emit("open-transcription-settings");
};
const save = async () => {
  if ((await editor.save()) && (!dirty.value || (await editor.flush()))) {
    customMessage.success("描述提示词已保存");
    emit("update:modelValue", false);
  }
};
</script>

<template>
  <BaseDialog
    :model-value="modelValue"
    title="描述生成设置"
    width="560px"
    :before-close="beforeClose"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="loading" role="status">正在加载描述生成设置…</div>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
    >
      <el-button :disabled="loading || saving" @click="reload"
        >重新加载</el-button
      >
      <el-button
        v-if="hasPendingSave"
        :disabled="loading || saving"
        @click="save"
        >重试保存</el-button
      >
    </el-alert>
    <el-alert
      v-if="bindingError"
      :title="bindingError"
      type="warning"
      :closable="false"
      ><el-button @click="loadBindings">重试读取模型</el-button></el-alert
    >
    <div class="binding-header">
      <span>模型跟随转写配置</span>
      <el-button link type="primary" @click="openTranscription"
        >打开转写设置</el-button
      >
    </div>
    <div class="model-bindings">
      <div
        v-for="binding in bindings"
        :key="binding.type"
        class="model-binding"
      >
        <span class="type-label">{{ binding.label }}</span>
        <div>
          <div>{{ binding.modelLabel }}</div>
          <div v-if="binding.error" class="binding-error">
            {{ binding.error }}
          </div>
        </div>
      </div>
    </div>
    <el-form label-position="top" @submit.prevent="save">
      <el-form-item label="描述提示词">
        <el-input
          v-model="config.prompt"
          :disabled="!ready || loading || saving || hasPendingSave"
          type="textarea"
          :rows="8"
          :maxlength="4000"
          show-word-limit
          aria-label="描述提示词"
          placeholder="描述需要关注的内容、语言和长度"
        />
      </el-form-item>
    </el-form>
    <div class="settings-note">
      所有智能体共用此提示词。生成时，资产内容会发送给对应的转写模型。
    </div>
    <template #footer>
      <el-button
        :disabled="!ready || loading || saving || hasPendingSave"
        @click="config.prompt = DEFAULT_ASSET_DESCRIPTION_PROMPT"
        >恢复默认</el-button
      >
      <el-button @click="close">取消</el-button>
      <el-button
        type="primary"
        :loading="saving"
        :disabled="!ready || loading || !config.prompt.trim()"
        @click="save"
        >{{ hasPendingSave ? "重试保存" : "保存" }}</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.binding-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  font-size: 13px;
}
.model-bindings {
  margin-bottom: 20px;
  padding: 8px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-light);
}
.model-binding {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 12px;
  padding: 7px 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.type-label,
.settings-note {
  color: var(--el-text-color-secondary);
}
.binding-error {
  color: var(--el-color-warning);
  font-size: 12px;
  margin-top: 3px;
}
.settings-note {
  font-size: 12px;
  line-height: 1.6;
}
</style>
