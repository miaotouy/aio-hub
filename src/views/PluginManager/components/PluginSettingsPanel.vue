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
import { computed } from "vue";
import { usePluginSettingsEditor } from "../composables/usePluginSettingsEditor";
import type { PluginProxy } from "@/services/plugin-types";
import type { SettingItem } from "@/types/settings-renderer";
import { customMessage } from "@/utils/customMessage";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";

// Props
interface Props {
  plugin: PluginProxy | null;
}

const props = defineProps<Props>();

const settings = usePluginSettingsEditor(() => props.plugin?.id);
const editor = settings.state;
const formData = computed(() => editor.value?.draft ?? {});
const loading = computed(() => editor.value?.loading ?? false);
const saving = computed(() => editor.value?.saving ?? false);
const settingsItems = computed<SettingItem[]>(() =>
  Object.values(editor.value?.snapshot?.schema?.properties ?? {}).flatMap(
    ({ internal, layout, hint, keywords, ...item }) =>
      internal || layout === "hidden"
        ? []
        : [{ ...item, layout, hint: hint ?? "", keywords: keywords ?? "" }]
  )
);
function handleSettingsUpdate(value: Record<string, unknown>) {
  settings.update(value);
}
function cancelChanges() {
  void settings.reload();
}
async function saveConfig() {
  if (await settings.save()) customMessage.success("配置已保存");
}
</script>

<template>
  <div class="plugin-settings-panel">
    <div v-if="!plugin" class="empty-state">
      <el-empty description="请选择一个插件以查看其配置" :image-size="100" />
    </div>

    <div v-if="editor?.error" class="settings-notice">
      <el-alert :title="editor.error" type="warning" :closable="false" />
      <div class="notice-actions">
        <el-button
          v-if="editor.pending"
          size="small"
          :loading="saving"
          @click="saveConfig"
          >重试保存</el-button
        ><el-button
          size="small"
          :disabled="loading || saving"
          @click="cancelChanges"
          >重新加载配置</el-button
        >
      </div>
    </div>
    <div v-if="loading && !editor?.snapshot" class="loading-container">
      <el-icon class="is-loading" :size="32">
        <i-ep-loading />
      </el-icon>
      <p>加载配置中...</p>
    </div>

    <div
      v-else-if="plugin && !editor?.error && settingsItems.length === 0"
      class="empty-state"
    >
      <el-empty description="该插件没有可配置项" :image-size="100" />
    </div>

    <div
      v-else-if="plugin && editor?.snapshot && settingsItems.length"
      class="settings-content"
    >
      <div class="settings-header">
        <h3 class="settings-title">{{ plugin.name }} - 设置</h3>
        <div class="header-actions">
          <el-button :disabled="loading || saving" @click="cancelChanges">
            重新加载
          </el-button>
          <el-button
            type="primary"
            :loading="saving"
            :disabled="loading || !!editor?.pending"
            @click="saveConfig"
          >
            保存配置
          </el-button>
        </div>
      </div>

      <div v-if="editor?.updated && editor.dirty" class="settings-notice">
        <el-alert
          title="配置已更新，当前修改已保留。请重新加载后保存。"
          type="info"
          :closable="false"
        />
      </div>
      <div class="settings-form-wrapper" @input.capture="settings.touch">
        <el-form
          :model="formData"
          :disabled="loading || saving || !!editor?.pending"
          label-position="top"
          class="settings-form"
        >
          <SettingListRenderer
            :items="settingsItems"
            :settings="formData"
            @update:settings="handleSettingsUpdate"
          />
        </el-form>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-notice {
  padding: 12px 20px;
}
.notice-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.plugin-settings-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.empty-state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
}

.loading-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  color: var(--text-color-secondary);
}

.settings-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.settings-header {
  flex-shrink: 0;
  padding: 20px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.settings-title {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-color);
  margin: 0;
}

.header-actions {
  display: flex;
  gap: 12px;
}

.settings-form-wrapper {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.settings-form {
  max-width: 800px;
}

/* 滚动条样式 */
.settings-form-wrapper::-webkit-scrollbar {
  width: 6px;
}

.settings-form-wrapper::-webkit-scrollbar-track {
  background: transparent;
}

.settings-form-wrapper::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 3px;
}

.settings-form-wrapper::-webkit-scrollbar-thumb:hover {
  background: var(--text-color-secondary);
}
</style>
