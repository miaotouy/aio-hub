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
import { computed, onMounted, ref, defineAsyncComponent } from "vue";
import { useMediaTaskOverview } from "../composables/useAgentMediaTasks";
import { useMediaGenReferenceInput } from "../composables/useMediaGenReferenceInput";
import { mediaReference, useMediaTab } from "../composables/workflowImages";
import { customMessage } from "@/utils/customMessage";
import { useMediaGenStore } from "../stores/mediaGenStore";
import {
  LayoutDashboard,
  Activity,
  Bot,
  Settings,
  Image as ImageIcon,
  Workflow,
} from "lucide-vue-next";
import MediaWorkbench from "../components/MediaWorkbench.vue";
import MediaTaskList from "../components/MediaTaskList.vue";
import AgentIntegrationSettings from "../components/AgentIntegrationSettings.vue";
import MediaSettings from "../components/MediaSettings.vue";
import MediaGallery from "../components/MediaGallery.vue";

const ComfyWorkspace = defineAsyncComponent(
  () => import("../../comfyui/ComfyWorkspace.vue")
);
const CollectAssetDialog = defineAsyncComponent(
  () => import("@/tools/agent-manager/components/CollectAssetDialog.vue")
);
const collectVisible = ref(false);
const collectId = ref("");
function collect(assetId: string) {
  collectId.value = assetId;
  collectVisible.value = true;
}
const store = useMediaGenStore();
const activeTab = useMediaTab();
const { allTasks } = useMediaTaskOverview(() => store.allTasks);
const hasRunningTask = computed(() =>
  allTasks.value.some((task) => task.status === "processing")
);

const { addImageWithFeedback } = useMediaGenReferenceInput();
const initializing = ref(true);
onMounted(async () => {
  await store.init();
  initializing.value = false;
});
mediaReference.receive(
  () => !initializing.value,
  (asset) => {
    if (!store.isInitialized) {
      customMessage.warning("工作台加载失败，请重新打开后添加参考图");
      return;
    }
    addImageWithFeedback(asset);
  }
);
</script>

<template>
  <div class="media-generator-container">
    <el-tabs v-model="activeTab" class="main-tabs">
      <!-- 工作台标签页 -->
      <el-tab-pane name="workbench">
        <template #label>
          <div class="tab-label">
            <el-icon><LayoutDashboard /></el-icon>
            <span>工作台</span>
          </div>
        </template>
        <MediaWorkbench />
      </el-tab-pane>

      <!-- 生成结果画廊 -->
      <el-tab-pane name="gallery" lazy>
        <template #label>
          <div class="tab-label">
            <el-icon><ImageIcon /></el-icon>
            <span>画廊</span>
          </div>
        </template>
        <MediaGallery
          @collect="collect"
          @edit-input="activeTab = 'workbench'"
        />
      </el-tab-pane>

      <el-tab-pane name="workflows" lazy>
        <template #label>
          <div class="tab-label">
            <el-icon><Workflow /></el-icon>
            <span>工作流应用</span>
          </div>
        </template>
        <ComfyWorkspace />
      </el-tab-pane>

      <!-- 任务列表总览 -->
      <el-tab-pane name="tasks" lazy>
        <template #label>
          <div class="tab-label">
            <el-icon><Activity /></el-icon>
            <span>任务列表</span>
            <el-badge
              v-if="hasRunningTask"
              type="primary"
              is-dot
              class="tab-badge"
            />
          </div>
        </template>
        <MediaTaskList />
      </el-tab-pane>

      <el-tab-pane name="agent-models" lazy>
        <template #label>
          <div class="tab-label">
            <el-icon><Bot /></el-icon>
            <span>Agent 模型</span>
          </div>
        </template>
        <AgentIntegrationSettings :legacy-config="store.settings.agentConfig" />
      </el-tab-pane>

      <!-- 设置标签页 -->
      <el-tab-pane name="settings" lazy>
        <template #label>
          <div class="tab-label">
            <el-icon><Settings /></el-icon>
            <span>生成设置</span>
          </div>
        </template>
        <MediaSettings />
      </el-tab-pane>
    </el-tabs>
    <CollectAssetDialog
      v-if="collectId"
      v-model="collectVisible"
      :asset-id="collectId"
    />
  </div>
</template>

<style scoped>
.media-generator-container {
  box-sizing: border-box;
  height: 100%;
  display: flex;
  flex-direction: column;
  background-color: var(--container-bg);
  overflow: hidden;
}

.media-generator-container * {
  box-sizing: border-box;
}

.main-tabs {
  height: 100%;
  display: flex;
  flex-direction: column;
}

:deep(.el-tabs__header) {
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
