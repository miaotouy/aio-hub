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
import { computed, ref } from "vue";
import type { TranscriptionConfig } from "../../../shared/transcription/types";
import {
  transcriptionSettings as settings,
  reloadTranscriptionConfig,
  resetTranscriptionConfig,
} from "../settings-state";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useTranscriptionStore } from "../stores/transcriptionStore";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import { transcriptionSettingsConfig } from "../config";
import { open } from "@/platform/native/dialog";
import { ElMessageBox } from "element-plus";
import { RotateCcw } from "lucide-vue-next";
import { customMessage } from "@/utils/customMessage";

const store = useTranscriptionStore();
const errors = createModuleErrorHandler("transcription/settings-view");
const editable = computed(
  () => settings.ready.value && !settings.loading.value
);
const resetDisabled = computed(
  () =>
    !editable.value || settings.saving.value || settings.hasPendingSave.value
);
const activeCollapse = ref(transcriptionSettingsConfig.map((s) => s.title));

const handleAction = async (actionName: string) => {
  if (actionName === "selectFFmpegPath") {
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: "Executable",
          extensions: ["exe", "bin", ""],
        },
      ],
    });
    if (selected && typeof selected === "string") {
      store.config.ffmpegPath = selected;
    }
  }
};

const handleUpdate = (newConfig: TranscriptionConfig) => {
  store.config = newConfig;
};

const handleReset = async () => {
  try {
    await ElMessageBox.confirm(
      "确定要将所有转写设置重置为默认值吗？此操作不可撤销。",
      "重置确认",
      {
        confirmButtonText: "确定重置",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    await resetTranscriptionConfig();
    customMessage.success("设置已重置为默认值");
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    errors.handle(error, { showToUser: false });
  }
};
const handleReload = async () => {
  try {
    if (settings.dirty.value || settings.hasPendingSave.value) {
      await ElMessageBox.confirm(
        "重新加载会放弃当前编辑，并读取已保存的转写设置。",
        "重新加载设置",
        {
          confirmButtonText: "重新加载",
          cancelButtonText: "继续编辑",
          type: "warning",
          lockScroll: false,
        }
      );
    }
    await reloadTranscriptionConfig();
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    errors.handle(error, { showToUser: false });
  }
};
</script>

<template>
  <div class="transcription-settings">
    <el-form :model="store.config" label-position="top" class="settings-form">
      <div class="settings-header">
        <div class="header-info">
          <h3 class="header-title">转写配置</h3>
          <p class="header-desc">配置多模态转写的全局模型、提示词及并发策略</p>
        </div>
        <el-button
          :disabled="resetDisabled"
          :icon="RotateCcw"
          @click="handleReset"
          plain
          type="danger"
        >
          一键重置
        </el-button>
      </div>

      <div class="save-status" role="status" aria-live="polite">
        <span v-if="settings.error.value" class="save-error">{{
          settings.error.value
        }}</span>
        <span v-else-if="settings.loading.value">正在加载设置…</span>
        <span v-else-if="settings.saving.value">正在保存…</span>
        <span v-else-if="settings.dirty.value">有待保存的修改</span>
        <span v-else-if="settings.ready.value">设置已保存</span>
        <div class="save-actions">
          <el-button
            v-if="settings.hasPendingSave.value"
            :loading="settings.saving.value"
            :disabled="settings.loading.value"
            @click="settings.retry()"
            >重试保存</el-button
          >
          <el-button
            :disabled="settings.saving.value || settings.loading.value"
            @click="handleReload"
            >重新加载</el-button
          >
        </div>
      </div>
      <el-collapse v-model="activeCollapse" :inert="!editable">
        <el-collapse-item
          v-for="section in transcriptionSettingsConfig"
          :key="section.title"
          :name="section.title"
        >
          <template #title>
            <div class="collapse-title">
              <el-icon><component :is="section.icon" /></el-icon>
              <span>{{ section.title }}</span>
            </div>
          </template>
          <div class="section-content">
            <SettingListRenderer
              :items="section.items"
              :settings="store.config"
              @update:settings="handleUpdate"
              @action="handleAction"
            />
          </div>
        </el-collapse-item>
      </el-collapse>
    </el-form>
  </div>
</template>

<style scoped>
.transcription-settings {
  height: 100%;
  overflow-y: auto;
  background-color: transparent;
  box-sizing: border-box;
}

.settings-form {
  max-width: 800px;
  margin: 0 auto;
  padding: 24px;
  padding-bottom: 48px; /* 增加底部间距确保滚动到底 */
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.settings-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding-bottom: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  margin-bottom: 8px;
}

.save-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.save-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
.save-actions {
  display: flex;
  flex-shrink: 0;
}
.header-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.header-desc {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.collapse-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  font-weight: 600;
}

.section-content {
  padding: 12px 8px;
}

:deep(.el-form-item__label) {
  font-weight: 500;
  padding-bottom: 8px !important;
}

:deep(.el-input-number) {
  width: 100%;
}
</style>
