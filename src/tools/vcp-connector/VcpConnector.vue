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

<template>
  <div class="vcp-connector" :class="{ 'is-collapsed': isConfigCollapsed }">
    <el-alert
      v-if="store.connectionError || store.runtimeError"
      :title="store.connectionError || store.runtimeError"
      :type="store.connectionError ? 'warning' : 'error'"
      :closable="false"
      show-icon
    >
      <el-button
        v-if="store.connectionError"
        text
        :loading="reconnecting"
        :disabled="
          store.runtimeLoading || !store.settingsReady || store.settingsLoading
        "
        @click="reconnect"
        >重新连接</el-button
      >
      <el-button
        v-else
        text
        :loading="store.runtimeLoading"
        @click="store.reloadRuntime"
        >重新加载</el-button
      >
    </el-alert>
    <div class="vcp-layout">
      <!-- 左侧配置栏 -->
      <aside v-show="!isConfigCollapsed" class="config-sidebar">
        <InfoCard title="VCP 连接与过滤" class="sidebar-card">
          <template #headerExtra>
            <el-button
              :icon="PanelLeft"
              text
              circle
              size="small"
              @click="isConfigCollapsed = true"
              title="折叠侧边栏"
            />
          </template>
          <ConnectionPanel />
          <FilterPanel />
        </InfoCard>
      </aside>

      <!-- 右侧监控面板 -->
      <main class="monitor-panel">
        <div v-if="isConfigCollapsed" class="expand-trigger">
          <el-button
            :icon="PanelLeft"
            text
            circle
            size="small"
            @click="isConfigCollapsed = false"
            title="展开侧边栏"
          />
        </div>
        <el-tabs v-model="activeTab" class="monitor-tabs">
          <el-tab-pane label="消息监控" name="messages">
            <div v-if="isMonitorDetached" class="detached-placeholder">
              <el-result
                title="监控面板已分离"
                sub-title="消息监控正在悬浮窗中运行"
              >
                <template #icon>
                  <div class="detached-icon-wrapper">
                    <Monitor :size="48" class="detached-icon" />
                  </div>
                </template>
                <template #extra>
                  <el-button type="primary" @click="reattachMonitor" round>
                    收回面板
                  </el-button>
                </template>
              </el-result>
            </div>
            <MessageMonitorPage v-else @show-json="selectedMessage = $event" />
          </el-tab-pane>
          <el-tab-pane label="分布式节点" name="distributed">
            <DistributedNodePage />
          </el-tab-pane>
          <el-tab-pane name="notifications">
            <template #label>
              <span class="tab-label"><Bell :size="14" /> 通知设置</span>
            </template>
            <NotificationSettingsPage />
          </el-tab-pane>
        </el-tabs>
      </main>
    </div>

    <el-drawer
      v-model="pageShowJsonViewer"
      title="消息详情"
      direction="rtl"
      size="50%"
    >
      <JsonViewer :message="selectedMessage" />
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { usePageOverlay } from "@/composables/usePageOverlay";
import { ref, computed, watch } from "vue";
import { useVcpStore } from "./stores/vcpConnectorStore";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { customMessage } from "@/utils/customMessage";
import { PanelLeft, Monitor, Bell } from "lucide-vue-next";
import InfoCard from "@/components/common/InfoCard.vue";
import ConnectionPanel from "./components/monitor/ConnectionPanel.vue";
import FilterPanel from "./components/monitor/FilterPanel.vue";
import MessageMonitorPage from "./components/monitor/MessageMonitorPage.vue";
import DistributedNodePage from "./components/distributed/DistributedNodePage.vue";
import NotificationSettingsPage from "./components/NotificationSettingsPage.vue";
import JsonViewer from "./components/shared/JsonViewer.vue";
import type { VcpMessage } from "./types/protocol";

const store = useVcpStore();
const { closeWindow } = useDetachedManager();
const reconnecting = ref(false);

async function reconnect() {
  if (reconnecting.value) return;
  reconnecting.value = true;
  try {
    if (!(await store.reconnect()))
      customMessage.error(
        store.settingsError || store.runtimeError || "VCP 重新连接失败，请重试"
      );
  } finally {
    reconnecting.value = false;
  }
}

const activeTab = ref("messages");
const selectedMessage = ref<VcpMessage | null>(null);
const showJsonViewer = ref(false);
const { visible: pageShowJsonViewer } = usePageOverlay(showJsonViewer);
const isConfigCollapsed = ref(false);

// 直接使用 store 中维护的分离状态（store 内部已通过 useDetachedManager watch 同步）
const isMonitorDetached = computed(() => store.isMonitorDetached);

// 监听分离状态变化，执行副作用（收回时刷新消息视图）
watch(
  () => store.isMonitorDetached,
  (val, oldVal) => {
    if (oldVal && !val) {
      // 从分离变为非分离（收回），主窗口刷新消息视图
      store.reloadMessages();
    }
  }
);

async function reattachMonitor() {
  await closeWindow("vcp-connector:monitor");
}

watch(selectedMessage, (msg: VcpMessage | null) => {
  showJsonViewer.value = !!msg;
});

watch(showJsonViewer, (visible: boolean) => {
  if (!visible) {
    selectedMessage.value = null;
  }
});
</script>

<style scoped lang="css">
.vcp-connector {
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  overflow: hidden;
}

.vcp-layout {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.config-sidebar {
  width: 320px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-right: var(--border-width) solid var(--border-color);
  box-sizing: border-box;
}

.sidebar-card.info-card {
  height: 100%;
  display: flex;
  flex-direction: column;
  border: none;
  border-radius: 0;
  background-color: transparent;
  backdrop-filter: none;
}

.sidebar-card :deep(.el-card__body) {
  flex: 1;
  overflow-y: auto;
  padding: 0 !important; /* 内部面板自带 padding */
}

.monitor-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  position: relative;
  overflow: hidden;
}

.monitor-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.monitor-tabs :deep(.el-tabs__header) {
  margin: 0;
  padding: 0 16px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.expand-trigger {
  position: absolute;
  left: 8px;
  top: 6px;
  z-index: 100;
}

.is-collapsed .monitor-tabs :deep(.el-tabs__nav-scroll) {
  padding-left: 32px;
}

.monitor-tabs :deep(.el-tabs__content) {
  flex: 1;
  overflow: hidden;
}

.monitor-tabs :deep(.el-tab-pane) {
  height: 100%;
  display: flex;
  flex-direction: column;
}

:deep(.el-tabs__nav-wrap::after) {
  display: none;
}

:deep(.el-tabs__active-bar) {
  height: 3px;
  border-radius: 3px;
}

.detached-placeholder {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--card-bg);
}

.detached-icon-wrapper {
  width: 80px;
  height: 80px;
  border-radius: 50%;
  background: rgba(var(--el-color-primary-rgb), 0.1);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 16px;
}

.detached-icon {
  color: var(--el-color-primary);
  opacity: 0.8;
}

.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sidebar-card :deep(.el-card__header) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  flex-shrink: 0;
}
</style>
