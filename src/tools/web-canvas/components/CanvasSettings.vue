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
import { useCanvasStore } from "../stores/canvasStore";
import BackendToolSettingsForm from "@/components/common/BackendToolSettingsForm.vue";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import { canvasSettingsConfig } from "../config";
import { ElMessageBox } from "element-plus";
import { RotateCcw } from "lucide-vue-next";
import { customMessage } from "@/utils/customMessage";
import { VSCodeDetector } from "../services/VSCodeDetector";

const store = useCanvasStore();
const activeCollapse = ref(canvasSettingsConfig.map((s) => s.title));

const handleAction = async (actionName: string) => {
  if (actionName === "scan-vscode") {
    const path = await VSCodeDetector.scan();
    if (path) {
      store.config.vscodePath = path;
      customMessage.success(`已自动识别 VSCode 路径: ${path}`);
    } else {
      customMessage.warning("未能在常见安装目录中找到 VSCode，请手动指定路径");
    }
    return;
  }
  console.log("Canvas settings action:", actionName);
};

const handleUpdate = (newConfig: any) => {
  store.config = newConfig;
};

const handleReset = async () => {
  try {
    await ElMessageBox.confirm(
      "确定将当前窗口的预览与编辑器偏好重置为默认值吗？",
      "重置确认",
      {
        confirmButtonText: "确定重置",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    store.resetConfig();
    customMessage.success("窗口偏好已重置");
  } catch {
    // 用户取消
  }
};
</script>

<template>
  <div class="canvas-settings">
    <el-form :model="store.config" label-position="top" class="settings-form">
      <div class="settings-header">
        <div class="header-info">
          <h3 class="header-title">画布配置</h3>
          <p class="header-desc">共享协作配置与当前窗口的预览、编辑器偏好</p>
        </div>
        <el-button :icon="RotateCcw" @click="handleReset" plain type="danger">
          重置偏好
        </el-button>
      </div>

      <BackendToolSettingsForm tool-id="web-canvas" />
      <el-collapse v-model="activeCollapse">
        <el-collapse-item
          v-for="section in canvasSettingsConfig"
          :key="section.title"
          :name="section.title"
        >
          <template #title>
            <div class="collapse-title">
              <el-icon><component :is="section.icon" /></el-icon>
              <span>{{ section.title }}</span>
            </div>
          </template>
          <div class="section-content">
            <SettingListRenderer
              :items="section.items"
              :settings="store.config"
              @update:settings="handleUpdate"
              @action="handleAction"
            />
          </div>
        </el-collapse-item>
      </el-collapse>
    </el-form>
  </div>
</template>

<style scoped>
.canvas-settings {
  height: 100%;
  overflow-y: auto;
  background-color: transparent;
  box-sizing: border-box;
}

.settings-form {
  max-width: 800px;
  margin: 0 auto;
  padding: 24px;
  padding-bottom: 48px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.settings-header {
  border-radius: 8px;
  padding: 16px;
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding-bottom: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  margin-bottom: 0;
}

.header-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.header-desc {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.collapse-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  font-weight: 600;
}

.section-content {
  padding: 12px 8px;
}

:deep(.el-form-item__label) {
  font-weight: 500;
  padding-bottom: 8px !important;
}

:deep(.el-input-number) {
  width: 100%;
}
.settings-form > :deep(.el-collapse),
.settings-form > :deep(.backend-tool-settings) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
}
</style>
