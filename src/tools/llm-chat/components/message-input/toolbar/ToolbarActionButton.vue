<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import { ElTooltip } from "element-plus";
import { LoaderCircle } from "lucide-vue-next";
import type { ToolbarAction } from "./inputToolbarActions";
defineProps<{ action: ToolbarAction }>();
const emit = defineEmits<{
  execute: [action: ToolbarAction, anchor: HTMLElement];
}>();
</script>
<template>
  <el-tooltip
    :content="action.tooltip || action.label"
    placement="top"
    :show-after="500"
  >
    <button
      type="button"
      class="toolbar-action chat-input-tool"
      :class="{ active: action.active, busy: action.busy }"
      :disabled="action.disabled"
      :aria-label="action.label"
      :aria-pressed="action.kind === 'toggle' ? action.active : undefined"
      :aria-haspopup="
        action.kind === 'panel' && !action.controls ? 'dialog' : undefined
      "
      :aria-controls="action.controls"
      :aria-expanded="action.kind === 'panel' ? action.expanded : undefined"
      :data-action-id="action.id"
      :data-testid="action.testId"
      @mousedown="action.id === 'stickers' && $event.preventDefault()"
      @click="emit('execute', action, $event.currentTarget as HTMLElement)"
    >
      <LoaderCircle v-if="action.busy" :size="16" class="spinner" />
      <component :is="action.icon" v-else :size="16" />
      <span v-if="action.id === 'knowledge' && action.badge" class="count">{{
        action.badge
      }}</span>
    </button>
  </el-tooltip>
</template>
<style scoped>
.toolbar-action:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.count {
  position: absolute;
  right: 0;
  top: 0;
  font-size: 9px;
  color: var(--primary-color);
}
.spinner {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
