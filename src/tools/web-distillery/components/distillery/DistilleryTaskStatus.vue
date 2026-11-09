<script setup lang="ts">
defineProps<{ message: string; error?: string; reconnectable: boolean }>();
defineEmits<{ reconnect: []; dismiss: [] }>();
</script>
<template>
  <div
    v-if="message || error"
    class="task-status"
    :class="{ 'has-error': error }"
  >
    <span :role="error ? 'alert' : 'status'">{{ error || message }}</span>
    <el-button v-if="reconnectable" size="small" @click="$emit('reconnect')"
      >重新连接</el-button
    >
    <el-button v-if="reconnectable" size="small" text @click="$emit('dismiss')"
      >结束观察</el-button
    >
  </div>
</template>
<style scoped>
.task-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  flex-shrink: 0;
  color: var(--text-color-secondary);
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
}
.task-status span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.task-status.has-error {
  color: var(--danger-color);
}
</style>
