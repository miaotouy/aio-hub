<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useElementSize } from "@vueuse/core";
import { ArrowUp, MoreHorizontal } from "lucide-vue-next";
import {
  partitionToolbarActions,
  visibleToolbarActionCount,
} from "@/shared/chat/input-toolbar";
import ToolbarActionButton from "./ToolbarActionButton.vue";
import type { ToolbarAction } from "./inputToolbarActions";
const props = defineProps<{
  actions: ToolbarAction[];
  pinnedIds: string[];
  moreButton?: HTMLButtonElement;
  isVcpChannel?: boolean;
  isSending?: boolean;
  disabled?: boolean;
  preview?: boolean;
}>();
const emit = defineEmits<{
  execute: [action: ToolbarAction, anchor: HTMLElement];
  customize: [];
  send: [];
  abort: [];
}>();
const fallbackButton = ref<HTMLButtonElement>();
const toolActionsRef = ref<HTMLElement>();
const toolGapRef = ref<HTMLElement>();
// “更多”与固定工具同宽。单独测量间距，主题仅修改间距时也会重新收纳。
const { width: availableWidth } = useElementSize(toolActionsRef);
const { width: toolWidth } = useElementSize(
  computed(() => props.moreButton ?? fallbackButton.value),
  undefined,
  {
    box: "border-box",
  }
);
const { width: toolGap } = useElementSize(toolGapRef);
const actionPlacement = computed(() =>
  partitionToolbarActions(props.actions, props.pinnedIds)
);
const visiblePinnedCount = computed(() =>
  visibleToolbarActionCount(
    availableWidth.value,
    actionPlacement.value.pinned.length,
    toolWidth.value,
    toolGap.value
  )
);
const pinnedActions = computed(() =>
  actionPlacement.value.pinned.slice(0, visiblePinnedCount.value)
);
const overflowActions = computed(() =>
  actionPlacement.value.pinned.slice(visiblePinnedCount.value)
);
const hasCollectedActivity = computed(() =>
  [...actionPlacement.value.menu, ...overflowActions.value].some(
    (action) =>
      action.busy ||
      (action.id === "tool-settings" &&
        (action.active || props.isVcpChannel)) ||
      (action.id === "knowledge" && action.active)
  )
);
</script>
<template>
  <div class="input-toolbar-container chat-input-toolbar">
    <slot name="quick" />
    <div
      ref="toolActionsRef"
      class="tool-actions chat-input-tools"
      @contextmenu.self.prevent="emit('customize')"
    >
      <span ref="toolGapRef" class="tool-gap" aria-hidden="true"></span>
      <ToolbarActionButton
        v-for="action in pinnedActions"
        :key="action.id"
        :action="action"
        @execute="(action, anchor) => emit('execute', action, anchor)"
      />
      <slot
        name="more"
        :menu="actionPlacement.menu"
        :overflow-actions="overflowActions"
        :has-collected-activity="hasCollectedActivity"
      >
        <button
          ref="fallbackButton"
          type="button"
          class="more-button chat-input-tool chat-input-more"
          aria-label="更多工具"
        >
          <MoreHorizontal :size="16" />
        </button>
      </slot>
    </div>
    <div class="chat-input-activity"><slot name="activity" /></div>
    <div class="toolbar-statuses chat-input-status"><slot name="status" /></div>
    <div class="input-actions chat-input-submit">
      <!-- 停止 & 发送 -->
      <button
        type="button"
        v-show="isSending"
        @click="emit('abort')"
        class="btn-abort chat-input-stop"
        :data-testid="preview ? undefined : 'chat-stop-generation'"
        title="停止生成"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
        </svg>
      </button>
      <button
        type="button"
        @click="emit('send')"
        :disabled="disabled"
        class="btn-send chat-input-send"
        :data-testid="preview ? undefined : 'chat-send-message'"
        title="发送 (Ctrl/Cmd + Enter)"
      >
        <ArrowUp :size="20" />
      </button>
    </div>
  </div>
</template>
<style scoped>
.input-toolbar-container {
  display: contents;
}
.tool-actions {
  grid-area: tools;
  position: relative;
  display: flex;
  --tool-gap: var(--chat-input-tool-gap, 2px);
  gap: var(--tool-gap);
  align-items: center;
  min-width: 0;
  padding-block: 4px;
  overflow: hidden;
}
.tool-gap {
  position: absolute;
  visibility: hidden;
  width: var(--tool-gap);
}
:deep(.chat-input-tool) {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--chat-input-tool-width, 32px);
  height: var(--chat-input-tool-height, 28px);
  padding: 0;
  border: 0;
  border-radius: var(--chat-input-tool-radius, 6px);
  background: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}
:deep(.chat-input-tool:where(.active, :enabled:hover)) {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  color: var(--primary-color);
}
:deep(.chat-input-tool:focus-visible) {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
.chat-input-activity,
.toolbar-statuses {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}
.chat-input-activity {
  grid-area: activity;
  max-width: var(--chat-input-activity-width, 32cqi);
}
@container chat-input (max-width: 380px) {
  .chat-input-activity {
    justify-self: start;
    max-width: var(--chat-input-activity-width, 48cqi);
  }
}
.toolbar-statuses {
  grid-area: status;
  justify-self: end;
  display: var(--chat-input-status-display, flex);
  max-width: var(--chat-input-status-width, max(80px, 42cqi));
}
.chat-input-activity:not(:empty),
.toolbar-statuses:not(:empty) {
  margin-inline-start: 6px;
}
.input-actions {
  grid-area: submit;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 4px 6px;
}
.toolbar-statuses :deep(.temporary-model-indicator) {
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.toolbar-statuses :deep(.model-name) {
  min-width: 0;
  flex: 1;
}
.toolbar-statuses :deep(svg),
.toolbar-statuses :deep(.clear-btn) {
  flex: none;
}
.btn-send,
.btn-abort {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--chat-input-submit-size, 28px);
  height: var(--chat-input-submit-size, 28px);
  padding: 0;
  border: 0;
  border-radius: var(--chat-input-submit-radius, 50%);
  cursor: pointer;
  transition: background 0.15s;
}
.btn-send {
  background: var(--chat-input-send-bg, var(--primary-color));
  color: var(--el-color-white);
}
.btn-send:hover:not(:disabled) {
  background: var(--chat-input-send-hover-bg, var(--primary-hover-color));
}
.btn-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn-abort {
  background: var(--error-color);
  color: var(--el-color-white);
}
.btn-abort:hover {
  opacity: 0.85;
}
</style>
