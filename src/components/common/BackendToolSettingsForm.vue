<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref } from "vue";
import ToolSettingsEditor from "./ToolSettingsEditor.vue";
import { useBackendToolSettings } from "@/composables/useBackendToolSettings";
const props = defineProps<{ toolId: string }>();
const editorDraft = ref(false);
const state = useBackendToolSettings(props.toolId, () => editorDraft.value);
const { config, loading, saving, error, ready, dirty, hasPendingSave } = state;
const valid = ref(true),
  editor = ref(0),
  saved = ref(false);
void state.initialize();
async function reload() {
  if (await state.refresh(true)) {
    editor.value++;
    valid.value = true;
    editorDraft.value = false;
    saved.value = false;
  }
}
async function save() {
  if (valid.value) saved.value = await state.flush();
}
</script>
<template>
  <section class="backend-tool-settings" v-loading="loading">
    <div class="settings-header">
      <h5>工具配置</h5>
      <span v-if="saved && !dirty && !editorDraft && !error">已保存</span
      ><span v-else-if="dirty || editorDraft">待保存</span>
    </div>
    <p class="settings-hint">保存后用于后续调用，智能体可单独设置覆盖值。</p>
    <el-alert v-if="error" :title="error" type="warning" :closable="false" />
    <ToolSettingsEditor
      v-if="ready"
      :key="editor"
      :fields="config.fields"
      :model-value="config.settings"
      @update:model-value="
        config = { ...config, settings: $event };
        saved = false;
      "
      @valid="valid = $event"
      @draft="editorDraft = $event"
    />
    <div class="settings-actions">
      <el-button
        type="primary"
        size="small"
        :loading="saving"
        :disabled="
          !ready ||
          loading ||
          !valid ||
          (!dirty && !hasPendingSave && !editorDraft)
        "
        @click="save"
        >{{ hasPendingSave ? "重试保存" : "保存配置" }}</el-button
      >
      <el-button size="small" :disabled="saving || loading" @click="reload"
        >重新加载</el-button
      >
    </div>
  </section>
</template>
<style scoped>
.backend-tool-settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 12px 0;
  padding: 14px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-color);
}
.settings-header,
.settings-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
h5,
.settings-hint {
  margin: 0;
}
h5 {
  font-size: 13px;
  color: var(--text-color);
}
.settings-header span,
.settings-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
}
</style>
