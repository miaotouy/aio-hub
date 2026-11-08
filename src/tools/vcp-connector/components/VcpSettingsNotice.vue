<!-- Copyright 2026 miaotouy(Github@miaotouy) | SPDX-License-Identifier: Apache-2.0 -->
<template>
  <div class="settings-notice" role="status" aria-live="polite">
    <span :class="{ 'settings-error': state.settingsError }">{{
      state.settingsError || status
    }}</span>
    <div v-if="state.settingsError" class="settings-actions">
      <el-button
        v-if="state.hasPendingSave || state.settingsDirty"
        size="small"
        :disabled="busy"
        @click="state.retrySettings()"
        >重试保存</el-button
      >
      <el-button
        size="small"
        :disabled="busy"
        @click="state.reloadSettings()"
        >{{
          state.settingsDirty || state.hasPendingSave
            ? "放弃编辑并重新加载"
            : "重新加载"
        }}</el-button
      >
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed } from "vue";
const props = defineProps<{
  state: {
    settingsReady: boolean;
    settingsLoading: boolean;
    settingsSaving: boolean;
    settingsDirty: boolean;
    settingsError: string;
    hasPendingSave: boolean;
    retrySettings(): Promise<boolean>;
    reloadSettings(): Promise<boolean>;
  };
}>();
const busy = computed(
  () => props.state.settingsLoading || props.state.settingsSaving
);
const status = computed(() =>
  props.state.settingsLoading
    ? "正在加载配置…"
    : props.state.settingsSaving
      ? "正在保存…"
      : props.state.settingsDirty
        ? "有未保存的修改"
        : props.state.settingsReady
          ? "配置已保存"
          : "配置尚未加载"
);
</script>
<style scoped>
.settings-notice {
  padding: 10px 16px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}
.settings-error {
  color: var(--el-color-danger);
}
.settings-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.settings-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
