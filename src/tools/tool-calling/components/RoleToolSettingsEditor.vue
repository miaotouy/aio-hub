<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AGENT_ASSET_TOOL } from "@/shared/runtime/agent-assets";
import type { RoleToolSettings } from "./roleToolSettings";
import ToolSettingsEditor from "@/components/common/ToolSettingsEditor.vue";
import { backendToolsClient } from "@/services/backend-tools-client";
import type { ToolArguments } from "@/shared/runtime/tools";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";

const props = defineProps<{
  toolId: string;
  settings: RoleToolSettings;
  modelValue: ToolArguments;
  inlineSelects?: boolean;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: ToolArguments];
  valid: [value: boolean];
}>();
// 跨库范围只读角色自身的显式 true，旧角色缺省为关，没有全局继承态。
const libraryScope = computed(() =>
  props.toolId === AGENT_ASSET_TOOL &&
  props.settings.fields.length === 1 &&
  props.settings.fields[0]?.name === "allLibraries"
    ? props.settings.fields[0]
    : undefined
);
const optionSettingsToolId = computed(() =>
  props.settings.fields.some((field) => field.options)
    ? props.toolId
    : undefined
);
const inheritedSettings = ref<ToolArguments>();
const inheritedSettingsError = ref(false);
watch(
  optionSettingsToolId,
  async (toolId, _, onCleanup) => {
    inheritedSettings.value = undefined;
    inheritedSettingsError.value = false;
    if (!toolId) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    try {
      const { settings } = await backendToolsClient.getToolSettings(toolId);
      if (active) inheritedSettings.value = settings;
    } catch {
      if (active) inheritedSettingsError.value = true;
    }
  },
  { immediate: true }
);
</script>
<template>
  <div v-if="libraryScope" data-tool-setting="allLibraries">
    <label class="scope-switch"
      ><span>{{ libraryScope.label }}</span
      ><el-switch
        :aria-label="libraryScope.label"
        :model-value="modelValue.allLibraries === true"
        @update:model-value="
          emit('update:modelValue', {
            ...modelValue,
            allLibraries: $event === true,
          })
        "
    /></label>
    <p>{{ libraryScope.description }}</p>
  </div>
  <template v-else>
    <el-alert
      v-if="inheritedSettingsError"
      title="全局配置读取失败，请重新打开工具详情重试。"
      type="warning"
      :closable="false"
    />
    <ToolSettingsEditor
      v-if="settings.fields.length"
      :fields="settings.fields"
      :model-value="modelValue"
      inherited
      :inline-selects="inlineSelects"
      @valid="emit('valid', $event)"
      :inherited-settings="inheritedSettings"
      :inherited-options-disabled="!!optionSettingsToolId && !inheritedSettings"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <SettingListRenderer
      v-else
      :items="settings.schema"
      :settings="modelValue"
      @update:settings="emit('update:modelValue', $event)"
    />
  </template>
</template>
<style scoped>
.scope-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  color: var(--text-color);
  font-size: 13px;
}
p {
  margin: 4px 0 0;
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
</style>
