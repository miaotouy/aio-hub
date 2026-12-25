<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import AppearanceSlot from "@/appearance/AppearanceSlot.vue";
defineProps<{ preview?: boolean }>();
const activeTab = defineModel<"sessions" | "agents">({ default: "sessions" });
</script>
<template>
  <div class="right-sidebar chat-nav">
    <AppearanceSlot name="nav.background" />
    <AppearanceSlot name="nav.top" />
    <AppearanceSlot name="nav.bottom" />
    <AppearanceSlot name="nav.foreground" />
    <div
      class="sidebar-tabs chat-nav-tabs"
      :inert="preview"
      role="tablist"
      aria-label="聊天导航"
    >
      <button
        role="tab"
        class="tab-btn chat-nav-tab"
        data-tab="sessions"
        :data-active="activeTab === 'sessions'"
        :aria-selected="activeTab === 'sessions'"
        :class="{ active: activeTab === 'sessions' }"
        @click="activeTab = 'sessions'"
      >
        会话
      </button>
      <button
        role="tab"
        class="tab-btn chat-nav-tab"
        data-tab="agents"
        :data-active="activeTab === 'agents'"
        :aria-selected="activeTab === 'agents'"
        :class="{ active: activeTab === 'agents' }"
        @click="activeTab = 'agents'"
      >
        智能体
      </button>
    </div>
    <div class="sidebar-content chat-nav-pages" :inert="preview">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.right-sidebar {
  isolation: isolate;
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  /* 导航底色只画一次，两个分页都透出 nav.background 图层。 */
  background: var(--chat-nav-bg, var(--card-bg));
}

.sidebar-tabs {
  display: flex;
  backdrop-filter: blur(var(--ui-blur));
}

.tab-btn {
  flex: 1;
  padding: 12px;
  font-size: 13px;
  font-weight: 500;
  border: none;
  background: transparent;
  color: var(--text-color-light);
  cursor: pointer;
  transition: all 0.2s;
  border-bottom: 2px solid transparent;
}

.tab-btn:hover {
  color: var(--text-color);
  background-color: var(--hover-bg);
}

.tab-btn.active {
  color: var(--primary-color);
  border-bottom-color: var(--primary-color);
}

.sidebar-content {
  flex: 1;
  overflow: hidden;
}
</style>
