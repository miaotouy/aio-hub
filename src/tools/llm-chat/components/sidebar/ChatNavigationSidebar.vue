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
import ChatNavigationFrame from "./ChatNavigationFrame.vue";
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
  <ChatNavigationFrame v-model="activeTab">
    <SessionsSidebar
      v-if="visitedTabs.has('sessions')"
      v-show="activeTab === 'sessions'"
      v-bind="{ ...props, ...$attrs }"
    />
    <AgentsSidebar
      v-if="visitedTabs.has('agents')"
      v-show="activeTab === 'agents'"
    />
  </ChatNavigationFrame>
</template>
