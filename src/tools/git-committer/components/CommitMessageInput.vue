<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onActivated, ref } from "vue";
import type { InputInstance } from "element-plus";

defineProps<{
  readonly: boolean;
  autosize: { minRows: number; maxRows: number };
}>();
const emit = defineEmits<{ commit: [] }>();
const draft = defineModel<string>({ required: true });
const input = ref<InputInstance>();

// KeepAlive 缓存期间草稿仍会更新，回到页面后按实际宽度重新计算输入框高度。
onActivated(() => input.value?.resizeTextarea());
</script>

<template>
  <el-input
    ref="input"
    v-model="draft"
    :readonly="readonly"
    type="textarea"
    resize="none"
    :autosize="autosize"
    placeholder="输入提交信息... (Ctrl+Enter 提交)"
    class="commit-input"
    @keydown.ctrl.enter="emit('commit')"
  />
</template>

<style scoped>
.commit-input :deep(.el-textarea__inner) {
  background-color: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  color: var(--el-text-color-primary);
  font-family: monospace;
  font-size: 12px;
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.commit-input :deep(.el-textarea__inner:focus) {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 0 2px rgba(var(--el-color-primary-rgb), 0.2);
}
</style>
