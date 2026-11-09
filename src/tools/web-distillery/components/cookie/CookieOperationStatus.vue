<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
defineProps<{ error?: string; pending: boolean; busy: boolean }>();
defineEmits<{ retry: []; reload: [] }>();
</script>
<template>
  <div v-if="error || pending" class="cookie-operation-status" role="status">
    <span>{{ error || "正在确认身份操作…" }}</span>
    <el-button
      v-if="pending"
      size="small"
      :loading="busy"
      @click="$emit('retry')"
      >重试原操作</el-button
    >
    <el-button size="small" :disabled="busy" @click="$emit('reload')"
      >重新加载</el-button
    >
  </div>
</template>
<style scoped>
.cookie-operation-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  color: var(--el-color-warning);
  background: var(--el-fill-color-light);
  border-bottom: var(--border-width) solid var(--border-color);
  font-size: 12px;
}
.cookie-operation-status span {
  flex: 1;
  min-width: 120px;
  overflow-wrap: anywhere;
}
</style>
