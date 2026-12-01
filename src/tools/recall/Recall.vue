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
import { ref } from "vue";
import {
  LayoutDashboard,
  Settings,
  Activity,
  FlaskConical,
  BarChart3,
} from "lucide-vue-next";
import WorkspaceView from "./views/WorkspaceView.vue";
import SettingsView from "./views/SettingsView.vue";
import StatisticsView from "./views/StatisticsView.vue";
import MonitorView from "./views/MonitorView.vue";
import PlaygroundView from "./views/PlaygroundView.vue";

const activeTab = ref("workspace");

const tabs = [
  {
    id: "workspace",
    label: "工作区",
    icon: LayoutDashboard,
    component: WorkspaceView,
  },
  {
    id: "statistics",
    label: "统计",
    icon: BarChart3,
    component: StatisticsView,
  },
  { id: "monitor", label: "监控", icon: Activity, component: MonitorView },
  {
    id: "playground",
    label: "实验室",
    icon: FlaskConical,
    component: PlaygroundView,
  },
  { id: "settings", label: "设置", icon: Settings, component: SettingsView },
];
</script>

<template>
  <div class="recall-container">
    <el-tabs v-model="activeTab" class="recall-tabs">
      <el-tab-pane v-for="tab in tabs" :key="tab.id" :name="tab.id">
        <template #label>
          <div
            class="tab-label"
            :data-testid="`recall-tab-${tab.id}`"
            :data-tab-id="tab.id"
          >
            <component :is="tab.icon" :size="16" />
            <span>{{ tab.label }}</span>
          </div>
        </template>

        <div class="tab-content">
          <keep-alive>
            <component :is="tab.component" v-if="activeTab === tab.id" />
          </keep-alive>
        </div>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.recall-container {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.recall-tabs {
  height: 100%;
  display: flex;
  flex-direction: column;
}

:deep(.el-tabs__header) {
  backdrop-filter: blur(var(--ui-blur));
  margin: 0;
  padding: 0 16px;
  background-color: var(--sidebar-bg);
  border-bottom: var(--border-width) solid var(--border-color);
}

:deep(.el-tabs__content) {
  flex: 1;
  overflow: hidden;
}

:deep(.el-tab-pane) {
  height: 100%;
}

.tab-label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}

.tab-content {
  height: 100%;
  width: 100%;
}

/* 调整 Element Plus Tabs 样式以适应无边框设计 */
:deep(.el-tabs__nav-wrap::after) {
  display: none;
}

:deep(.el-tabs__active-bar) {
  height: 3px;
  border-radius: 3px;
}
.recall-container :deep(.indexing-progress-bar),
.recall-container :deep(.sidebar-header),
.recall-container :deep(.entry-card),
.recall-container :deep(.editor-header),
.recall-container :deep(.attr-card) {
  backdrop-filter: blur(var(--ui-blur));
}
.recall-container :deep(.tag-pool-section) {
  backdrop-filter: blur(var(--ui-blur));
}
.recall-container :deep(.search-slot) {
  background: transparent;
}
.recall-container :deep(.search-slot .slot-header),
.recall-container :deep(.search-slot .slot-config),
.recall-container :deep(.search-slot .result-row),
.recall-container :deep(.search-slot .el-empty) {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.recall-container :deep(.search-slot .el-empty) {
  margin: 16px auto;
  padding: 24px;
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
}
.recall-container :deep(.search-slot .result-row:hover) {
  background: var(--el-fill-color-light);
}
.recall-container :deep(.recall-list-sidebar) {
  background: transparent;
}
.recall-container :deep(.recall-list-container .sidebar-top) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.recall-container :deep(.recall-item) {
  backdrop-filter: blur(var(--ui-blur));
}
.recall-container :deep(.recall-list-container .empty-state) {
  width: fit-content;
  max-width: calc(100% - 32px);
  padding: 24px;
  margin: 24px auto;
  box-sizing: border-box;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
}
.recall-container :deep(.empty-state > .el-empty) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  padding: 24px;
  border-radius: 8px;
}
</style>
