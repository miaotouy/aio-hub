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
import type {
  PluginProxy,
  SettingsSchema,
  SettingsProperty,
} from "@/services/plugin-types";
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
const settingsSchema = computed<SettingsSchema | undefined>(
  () => editor.value?.snapshot?.schema
);

// 计算属性：配置项列表（转换为 SettingItem 数组）
const settingsItems = computed<SettingItem[]>(() => {
  if (!settingsSchema.value) return [];

  return Object.entries(settingsSchema.value.properties)
    .filter(([_, property]) => {
      // 过滤掉隐藏项或内部项
      const p = property as any;
      if ("layout" in p && p.layout === "hidden") return false;
      if ("internal" in p && p.internal) return false;
      return true;
    })
    .map(([key, property]) => {
      // 如果已经是完整的 SettingItem，直接使用
      if ("component" in property && "modelPath" in property) {
        return property as SettingItem;
      }

      // 否则从旧格式的 SettingsProperty 转换
      const oldProp = property as SettingsProperty;

      // 自动推断组件类型
      let component: string;
      let layout: "inline" | "block" = "block";

      if (oldProp.enum && oldProp.enum.length > 0) {
        component = "ElSelect";
      } else if (oldProp.type === "boolean") {
        component = "ElSwitch";
        layout = "inline";
      } else if (oldProp.type === "number") {
        component = "ElInputNumber";
      } else {
        component = "ElInput";
      }

      // 构建 props
      const props: Record<string, any> = {};
      if (oldProp.secret) {
        props.type = "password";
        props.showPassword = true;
      }
      if (component === "ElInput") {
        props.placeholder = `请输入${oldProp.label}`;
      } else if (component === "ElSelect") {
        props.placeholder = `请选择${oldProp.label}`;
      } else if (component === "ElInputNumber") {
        props.placeholder = `请输入${oldProp.label}`;
        props.style = { width: "100%" };
      }

      // 构建 options
      const options = oldProp.enum?.map((value) => ({
        label: String(value),
        value: value,
      }));

      return {
        id: key,
        label: oldProp.label,
        component: component as any,
        modelPath: key,
        hint: oldProp.description || "",
        defaultValue: oldProp.default,
        layout,
        props,
        options,
        keywords: `${key} ${oldProp.label} ${oldProp.description || ""}`,
      } as SettingItem;
    });
});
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
      v-else-if="plugin && (!settingsSchema || settingsItems.length === 0)"
      class="empty-state"
    >
      <el-empty description="该插件没有可配置项" :image-size="100" />
    </div>

    <div v-else-if="plugin && editor?.snapshot" class="settings-content">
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
