<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { LoaderCircle } from "lucide-vue-next";
defineProps<{ pending: { id: string; message: string }[] }>();
</script>
<template>
  <div
    v-for="run in pending"
    :key="run.id"
    class="preparation-status"
    role="status"
    aria-live="polite"
  >
    <LoaderCircle :size="12" class="preparation-spinner" aria-hidden="true" />
    <span :title="run.message">{{ run.message }}</span>
  </div>
</template>
<style scoped>
.preparation-status {
  display: flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  gap: 4px;
  overflow: hidden;
  font-size: 12px;
  line-height: 20px;
  color: var(--text-color-secondary);
}
.preparation-status > span {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.preparation-spinner {
  flex: none;
  animation: preparation-spin 1s linear infinite;
}
@keyframes preparation-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .preparation-spinner {
    animation: none;
  }
}
</style>
