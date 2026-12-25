<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { Home, Plus, PanelRightClose } from "lucide-vue-next";
defineProps<{ atStart: boolean }>();
const emit = defineEmits<{ home: []; collapse: [] }>();
</script>
<template>
  <header class="pane-toolbar chat-pane-toolbar">
    <button
      type="button"
      class="icon-button chat-pane-tool"
      data-action-id="home"
      aria-label="功能起始页"
      :aria-pressed="atStart"
      title="功能起始页"
      @click="emit('home')"
    >
      <Home :size="16" />
    </button>
    <slot><span class="spacer" /></slot>
    <button
      type="button"
      class="icon-button chat-pane-tool"
      data-action-id="add"
      aria-label="打开功能"
      title="打开功能"
      @click="emit('home')"
    >
      <Plus :size="16" />
    </button>
    <button
      type="button"
      class="icon-button chat-pane-tool"
      data-action-id="collapse"
      aria-label="收起功能区"
      title="收起功能区"
      @click="emit('collapse')"
    >
      <PanelRightClose :size="16" />
    </button>
  </header>
</template>
<style scoped>
.spacer {
  flex: 1;
}
.chat-pane-toolbar {
  height: var(--chat-pane-toolbar-height, 44px);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--chat-pane-toolbar-gap, 3px);
  padding: var(--chat-pane-toolbar-padding, 0 6px);
  background: var(--chat-pane-toolbar-bg, transparent);
  border-bottom: var(
    --chat-pane-toolbar-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-pane-toolbar-radius, 0);
}
button {
  font: inherit;
  cursor: pointer;
  color: var(--text-color-light);
  background: transparent;
  border: 0;
}
button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
.chat-pane-tool {
  width: var(--chat-pane-tool-width, 28px);
  height: var(--chat-pane-tool-height, 28px);
  color: var(--chat-pane-tool-color, var(--text-color-light));
  background: var(--chat-pane-tool-bg, transparent);
  border-radius: var(--chat-pane-tool-radius, 5px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.chat-pane-tool:where(:hover, [aria-pressed="true"]) {
  background: var(--chat-pane-tool-active-bg, var(--hover-bg));
  color: var(--chat-pane-tool-active-color, var(--primary-color));
}
</style>
