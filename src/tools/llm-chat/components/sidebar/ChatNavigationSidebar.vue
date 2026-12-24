<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import { defineAsyncComponent, h, reactive, watch } from "vue";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { ElSkeleton } from "element-plus";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("llm-chat/sidebar");
const props = defineProps<{
  sessions: import("@/shared/chat/session").ChatSessionIndex[];
  currentSessionId: string | null;
  isClearingEmptySessions?: boolean;
  isRefreshingSessionIndex?: boolean;
}>();
const { leftSidebarActiveTab: activeTab } = useLlmChatUiState();
// 首次切换时再加载另一栏，之后保留各自的搜索和滚动位置。
const visitedTabs = reactive(new Set([activeTab.value]));
watch(activeTab, (tab) => {
  visitedTabs.add(tab);
});

// 简单的加载占位组件
const SidebarLoading = {
  render() {
    return h("div", { style: "padding: 16px" }, [
      h(ElSkeleton, { rows: 6, animated: true, style: "width: 100%" }),
    ]);
  },
};

// 异步加载侧边栏组件
const AgentsSidebar = defineAsyncComponent({
  loader: () => {
    logger.info("开始加载 AgentsSidebar", { tag: "agent" });
    return import("./AgentsSidebar.vue").then((comp) => {
      logger.info("AgentsSidebar 加载完成", { tag: "agent" });
      return comp;
    });
  },
  loadingComponent: SidebarLoading,
  delay: 0, // 立即显示 loading
});

const SessionsSidebar = defineAsyncComponent(
  () => import("./SessionsSidebar.vue")
);
defineOptions({ inheritAttrs: false });
</script>

<template>
  <div class="right-sidebar chat-nav">
    <div
      class="sidebar-tabs chat-nav-tabs"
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
    <div class="sidebar-content chat-nav-pages">
      <SessionsSidebar
        v-if="visitedTabs.has('sessions')"
        v-show="activeTab === 'sessions'"
        v-bind="{ ...props, ...$attrs }"
      />
      <AgentsSidebar
        v-if="visitedTabs.has('agents')"
        v-show="activeTab === 'agents'"
      />
    </div>
  </div>
</template>

<style scoped>
.right-sidebar {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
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
