<!-- Copyright 2025-2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type { INPUT_TOOLBAR_STATUSES } from "./inputToolbarStatuses";
defineProps<{
  status: (typeof INPUT_TOOLBAR_STATUSES)[number];
  text: string;
  usage?: number;
  compressionRatio?: number;
}>();
</script>
<template>
  <span
    class="token-count chat-input-usage"
    :class="status.id === 'context-tokens' ? 'context-total' : 'input-tokens'"
    :data-status-id="status.id"
  >
    <span v-if="usage !== undefined" class="usage-ring">
      <svg
        viewBox="0 0 28 28"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
      >
        <circle cx="14" cy="14" r="11" opacity=".2" />
        <circle
          cx="14"
          cy="14"
          r="11"
          transform="rotate(-90 14 14)"
          pathLength="100"
          :stroke-dasharray="usage * 100 + ' 100'"
        />
        <path
          v-if="compressionRatio !== undefined"
          d="M14 0.5V5.5"
          :transform="'rotate(' + 360 * compressionRatio + ' 14 14)'"
          stroke="var(--text-color)"
        />
      </svg>
      <component :is="status.icon" :size="12" />
    </span>
    <template v-else
      ><component :is="status.icon" :size="14" /><span>{{
        text
      }}</span></template
    >
  </span>
</template>
<style scoped>
.token-count {
  font-size: 12px;
  color: var(--text-color-secondary);
  display: flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  font-variant-numeric: tabular-nums;
  user-select: none;
  cursor: help;
}

.token-count svg {
  margin-right: 4px;
  flex-shrink: 0;
}

.token-count.context-total {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-color-primary) 10%, transparent),
    color-mix(in srgb, var(--el-color-primary) 5%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 30%, transparent);
  color: var(--el-color-primary);
  font-weight: 500;
}

.usage-ring {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
}
.token-count .usage-ring svg {
  grid-area: 1/1;
  margin: 0;
}
.usage-ring > svg:first-child {
  width: 24px;
  height: 24px;
}
.token-count.context-total:has(.usage-ring) {
  background: transparent;
  border: 0;
  padding: 0 3px;
}
.token-count.input-tokens {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-color-success) 10%, transparent),
    color-mix(in srgb, var(--el-color-success) 5%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--el-color-success) 30%, transparent);
  color: var(--el-color-success);
  font-weight: 500;
}
</style>
