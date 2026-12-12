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
import { ref, onMounted, onUnmounted } from "vue";
import { listen, type UnlistenFn } from "@/platform/native/events";
import { useTranscriptionStore } from "./stores/transcriptionStore";
import { resolveTranscriptionModelIdentifier } from "@/shared/transcription/model-binding";
import type { Asset } from "@/types/asset-management";
import TranscriptionWorkbench from "./components/TranscriptionWorkbench.vue";
import TranscriptionQueue from "./components/TranscriptionQueue.vue";
import TranscriptionSettings from "./components/TranscriptionSettings.vue";
import { LayoutDashboard, Activity, Settings } from "lucide-vue-next";

const store = useTranscriptionStore();
const activeTab = ref("workbench");

let unlistenAssetImport: UnlistenFn | null = null;

onMounted(async () => {
  // 确保 store 已初始化
  await store.init();

  // 监听资产导入事件
  unlistenAssetImport = await listen<Asset>("asset-imported", (event) => {
    const asset = event.payload;
    if (
      asset.sourceModule === "transcription" &&
      store.config.autoStartOnImport &&
      asset.type !== "other" &&
      resolveTranscriptionModelIdentifier(store.config, asset.type)
    ) {
      void store.submitTask(asset).catch(() => {});
    }
  });
});

onUnmounted(() => {
  if (unlistenAssetImport) {
    unlistenAssetImport();
  }
});
</script>

<template>
  <div class="transcription-tool-container">
    <div
      v-if="store.taskError || store.pendingSubmissions"
      class="task-notice"
      role="status"
      aria-live="polite"
    >
      <span>{{ store.taskError || "转写提交等待确认，请重试读取回执" }}</span>
      <el-button
        v-if="store.pendingSubmissions"
        @click="store.recoverSubmissions()"
        >重试提交</el-button
      >
      <el-button :loading="store.loadingTasks" @click="store.refreshTasks()"
        >刷新任务</el-button
      >
    </div>
    <el-tabs v-model="activeTab" class="main-tabs">
      <!-- 工作台标签页 -->
      <el-tab-pane name="workbench">
        <template #label>
          <div class="tab-label">
            <el-icon><LayoutDashboard /></el-icon>
            <span>工作台</span>
          </div>
        </template>
        <TranscriptionWorkbench />
      </el-tab-pane>

      <!-- 任务队列标签页 -->
      <el-tab-pane name="queue">
        <template #label>
          <div class="tab-label">
            <el-icon><Activity /></el-icon>
            <span>任务监控</span>
            <el-badge
              v-if="store.processingCount > 0"
              :value="store.processingCount"
              type="primary"
              is-dot
              class="tab-badge"
            />
          </div>
        </template>
        <TranscriptionQueue />
      </el-tab-pane>

      <!-- 配置标签页 -->
      <el-tab-pane name="settings">
        <template #label>
          <div class="tab-label">
            <el-icon><Settings /></el-icon>
            <span>服务配置</span>
          </div>
        </template>
        <TranscriptionSettings />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.task-notice {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 20px;
  color: var(--el-color-danger);
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
}
.task-notice span {
  flex: 1;
  min-width: 180px;
  overflow-wrap: anywhere;
}
.transcription-tool-container {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.main-tabs {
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

.tab-badge {
  margin-left: -4px;
  margin-top: -8px;
}

:deep(.el-tabs__nav-wrap::after) {
  display: none;
}

:deep(.el-tabs__active-bar) {
  height: 3px;
  border-radius: 3px;
}
</style>
