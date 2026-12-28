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
import { retiredAgentToolName } from "@/shared/runtime/retired-agent-tools";
import { inject, computed, onMounted, ref } from "vue";
import { toolCatalog } from "@/services/tool-catalog";
import { toolPresentationRegistry } from "@/presentation/tools";
import { InfoFilled } from "@element-plus/icons-vue";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "@/shared/agents/types";

const toolContextMacro = "{{tool_context}}";

const editForm = inject<ChatAgent>("agent-edit-form")!;

const { getDiscoveredExtensions } = useToolCalling();

const discoveredExtensions = computed(() => {
  return getDiscoveredExtensions();
});

const catalogError = toolCatalog.error;
const refreshingCatalog = ref(false);
const unavailableBindings = computed(() => {
  const available = toolCatalog.snapshot.value;
  if (catalogError.value || refreshingCatalog.value || !toolCatalog.isReady())
    return [];
  return Object.entries(editForm.extensionConfig?.extensionToggles ?? {})
    .filter(
      ([id, enabled]) =>
        enabled === true &&
        !retiredAgentToolName(id) &&
        !available.some((tool) => tool.id === id)
    )
    .map(([id]) => ({
      id,
      name: toolPresentationRegistry.get(id)?.toolConfig?.name ?? id,
    }));
});
async function refreshCatalog() {
  refreshingCatalog.value = true;
  try {
    await toolCatalog.refresh();
  } catch {
    // The catalog exposes the failure next to its retry action.
  } finally {
    refreshingCatalog.value = false;
  }
}
function disableUnavailableBindings() {
  for (const { id } of unavailableBindings.value) toggleExtension(id, false);
}

function ensureConfig() {
  const config = (editForm.extensionConfig ??= {
    ...DEFAULT_AGENT_EXTENSION_CONFIG,
    enabled: false,
    extensionToggles: {},
  });
  config.extensionToggles ??= {};
  return config;
}

onMounted(() => {
  void refreshCatalog();
});

const isEnabled = computed({
  get: () => editForm.extensionConfig?.enabled ?? false,
  set: (val) => {
    ensureConfig().enabled = val;
  },
});

const defaultExtensionEnabled = computed({
  get: () =>
    editForm.extensionConfig?.defaultExtensionEnabled ??
    DEFAULT_AGENT_EXTENSION_CONFIG.defaultExtensionEnabled,
  set: (val) => {
    ensureConfig().defaultExtensionEnabled = val;
  },
});

const toggleExtension = (id: string, enabled: boolean) => {
  ensureConfig().extensionToggles[id] = enabled;
};

const isExtensionEnabled = (id: string) => {
  const toggle = editForm.extensionConfig?.extensionToggles?.[id];
  if (typeof toggle === "boolean") return toggle;
  return defaultExtensionEnabled.value;
};
</script>

<template>
  <div class="agent-section">
    <div class="section-header" data-setting-id="environmentEnhancement">
      <h2 class="section-group-title">环境感知</h2>
      <div class="section-actions">
        <el-switch
          v-model="isEnabled"
          active-text="环境增强"
          aria-label="环境增强"
        />
        <el-popover trigger="click" :width="260">
          <template #reference>
            <el-button link type="primary">宏用法</el-button>
          </template>
          <span
            >在提示词中放置 <code>{{ toolContextMacro }}</code
            >，以插入已启用来源提供的上下文。</span
          >
        </el-popover>
      </div>
    </div>
    <el-form-item label="默认启用新插件">
      <el-switch
        v-model="defaultExtensionEnabled"
        aria-label="默认启用新插件"
      />
    </el-form-item>

    <div class="section-group">
      <div v-if="catalogError" class="catalog-notice" role="alert">
        <span>环境增强列表加载失败：{{ catalogError }}</span>
        <el-button
          size="small"
          :loading="refreshingCatalog"
          @click="refreshCatalog"
          >重试</el-button
        >
      </div>
      <div
        v-else-if="unavailableBindings.length"
        class="catalog-notice"
        role="status"
      >
        <strong>部分已绑定环境增强当前不可用</strong>
        <span>检查扩展安装和启用状态，或停用旧绑定后保存智能体。</span>
        <div
          v-for="binding in unavailableBindings"
          :key="binding.id"
          class="unavailable-binding"
        >
          <span>{{ binding.name }}</span>
          <el-button size="small" @click="toggleExtension(binding.id, false)"
            >停用绑定</el-button
          >
        </div>
        <div class="catalog-actions">
          <el-button size="small" @click="disableUnavailableBindings"
            >停用全部失效绑定</el-button
          >
        </div>
      </div>

      <div class="extensions-box">
        <div class="box-header">
          <h3 class="box-title">环境来源</h3>
          <el-button
            v-if="!catalogError"
            size="small"
            text
            :loading="refreshingCatalog"
            @click="refreshCatalog"
            >刷新</el-button
          >
        </div>

        <div
          v-if="
            !catalogError &&
            !refreshingCatalog &&
            toolCatalog.isReady() &&
            discoveredExtensions.length === 0
          "
          class="empty-extensions"
        >
          <el-empty :image-size="40" description="未发现可用的环境增强插件" />
        </div>

        <div v-if="discoveredExtensions.length" class="extensions-list">
          <div
            v-for="ext in discoveredExtensions"
            :key="ext.id"
            class="extension-item"
          >
            <div class="extension-info">
              <div class="extension-icon">
                <el-icon v-if="ext.icon"><component :is="ext.icon" /></el-icon>
                <el-icon v-else><InfoFilled /></el-icon>
              </div>
              <div class="extension-meta">
                <div class="extension-name">{{ ext.name }}</div>
                <div class="extension-desc">
                  {{ ext.description }}
                </div>
              </div>
            </div>
            <div class="extension-action">
              <el-switch
                :aria-label="ext.name"
                :model-value="isExtensionEnabled(ext.id)"
                @update:model-value="toggleExtension(ext.id, $event)"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.catalog-notice {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 16px;
  padding: 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
  color: var(--text-color);
  overflow-wrap: anywhere;
}
.catalog-notice strong {
  color: var(--warning-color);
}
.unavailable-binding {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.catalog-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.catalog-actions .el-button {
  margin-left: 0;
}

.section-group {
  margin-bottom: 24px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.section-group-title {
  font-size: 17px;
  font-weight: 600;
  margin: 0;
}

.section-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.extensions-box {
  margin-top: 16px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
}

.box-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.box-title {
  font-size: 13px;
  font-weight: bold;
  color: var(--el-text-color-primary);
  margin: 0;
}

.extensions-list {
  display: flex;
  flex-direction: column;
}

.extension-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.extension-item:last-child {
  border-bottom: none;
}

.extension-info {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.extension-icon {
  width: 32px;
  height: 32px;
  border-radius: 6px;
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 10%,
    transparent
  );
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.extension-meta {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.extension-name {
  font-size: 14px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  margin-bottom: 2px;
}

.extension-desc {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.empty-extensions {
  padding: 32px;
  display: flex;
  justify-content: center;
}
</style>
