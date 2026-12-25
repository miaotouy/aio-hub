<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { Settings2, PanelRight } from "lucide-vue-next";
import ViewModeSwitcher from "./message/ViewModeSwitcher.vue";
defineProps<{ paneExpanded: boolean }>();
const emit = defineEmits<{ settings: []; toggle: [] }>();
</script>
<template>
  <div class="header-actions chat-topbar-actions">
    <ViewModeSwitcher />

    <el-tooltip content="聊天设置" placement="bottom" :show-after="500">
      <button
        type="button"
        aria-label="聊天设置"
        class="header-action-button chat-topbar-settings"
        @click="emit('settings')"
      >
        <el-icon :size="18">
          <Settings2 />
        </el-icon>
      </button>
    </el-tooltip>
    <el-tooltip content="功能区" placement="bottom" :show-after="500">
      <button
        type="button"
        class="header-action-button chat-topbar-pane"
        aria-label="功能区"
        :aria-expanded="paneExpanded"
        @click="emit('toggle')"
      >
        <PanelRight :size="18" />
      </button>
    </el-tooltip>
  </div>
</template>
<style scoped>
.header-action-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  margin-left: 4px;
  padding: 0;
  appearance: none;
  background: transparent;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s ease;
  -webkit-app-region: no-drag;
  color: var(--text-color-secondary);
  border: 1px solid transparent;
  flex-shrink: 0;
}

.header-action-button:hover {
  background-color: var(--el-fill-color-light);
  color: var(--primary-color);
  border-color: var(--primary-color-light, var(--border-color));
}

.header-action-button:active {
  background-color: var(--el-fill-color);
}

.chat-topbar-settings {
  grid-area: settings;
}
.chat-topbar-pane {
  grid-area: pane;
}

.header-actions {
  grid-area: actions;
  flex: 0 0 auto;
  display: var(--chat-topbar-groups, flex);
  align-items: center;
  min-width: 0;
  justify-content: flex-end;
}

@container chat-content (max-width: 300px) {
  .header-actions {
    margin-inline-start: auto;
  }
}
</style>
