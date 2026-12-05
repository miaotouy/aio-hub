<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import InputPanelLayout from "@/components/common/input-panel/InputPanelLayout.vue";
import ModelParameterFields from "./ModelParameterFields.vue";
import { useMediaGenParameterState } from "../composables/useMediaGenParameterState";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { useInputPanel } from "@/composables/useInputPanel";

defineProps<{ disabled?: boolean }>();
const store = useMediaGenStore();
const panel = useInputPanel();
const { resetActiveModelParams, sizeValidationError } =
  useMediaGenParameterState();
function expandSidebar() {
  store.settings.leftCollapsed = false;
  panel.close(true);
}
</script>

<template>
  <InputPanelLayout class="media-parameter-panel">
    <template #controls>
      <div class="parameter-actions">
        <span
          class="parameter-hint"
          :class="{ 'has-error': sizeValidationError }"
          :title="sizeValidationError || undefined"
          >{{ sizeValidationError || "修改后自动保存到当前会话" }}</span
        >
        <button
          type="button"
          :disabled="disabled"
          @click="resetActiveModelParams"
        >
          恢复默认
        </button>
        <button
          v-if="store.settings.leftCollapsed"
          type="button"
          @click="expandSidebar"
        >
          展开侧栏
        </button>
      </div>
    </template>
    <fieldset :disabled="disabled" class="parameter-fields">
      <ModelParameterFields layout="compact" />
    </fieldset>
  </InputPanelLayout>
</template>

<style scoped>
.parameter-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  font-size: 11px;
}
.parameter-hint {
  flex: 1;
  min-width: 120px;
  color: var(--el-text-color-secondary);
}
.has-error {
  color: var(--el-color-danger);
}
.parameter-actions button {
  flex: none;
  padding: 3px 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  font-size: 12px;
  cursor: pointer;
}
.parameter-actions button:focus-visible {
  outline: 2px solid var(--primary-color);
}
.parameter-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.parameter-fields {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
</style>
