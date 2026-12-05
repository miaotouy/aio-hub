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
  <div class="component-tester">
    <header class="tool-header">
      <div class="title-area">
        <FlaskConical class="title-icon" />
        <h4 class="title">组件测试器</h4>
      </div>
      <div class="actions">
        <!-- 可以在这里放一些全局操作 -->
      </div>
    </header>

    <div class="tester-content">
      <el-tabs v-model="activeTab" type="border-card">
        <el-tab-pane label="原生元素" name="native">
          <NativeElements />
        </el-tab-pane>

        <el-tab-pane label="ElementPlus 组件" name="element-plus">
          <ElementPlusGallery />
        </el-tab-pane>

        <el-tab-pane label="Chat 浮动面板" name="chat-panels" lazy>
          <ChatPanelsTester />
        </el-tab-pane>

        <el-tab-pane label="窗口分离与同步" name="window-detach">
          <WindowDetachTester />
        </el-tab-pane>

        <el-tab-pane label="消息提示" name="messaging">
          <MessagingTest />
        </el-tab-pane>

        <el-tab-pane label="主题色板" name="colors">
          <ThemeColorPalette />
        </el-tab-pane>

        <el-tab-pane label="文档查看器" name="document-viewer">
          <DocumentViewerTester />
        </el-tab-pane>

        <el-tab-pane label="存储性能测试" name="storage-perf">
          <StoragePerformanceTester />
        </el-tab-pane>

        <el-tab-pane label="GPU 渲染探针" name="gpu-rendering">
          <GpuRenderingTester :active="activeTab === 'gpu-rendering'" />
        </el-tab-pane>

        <el-tab-pane label="下载测试" name="download-test">
          <DownloadTester />
        </el-tab-pane>

        <el-tab-pane label="IME输入测试" name="ime-input">
          <IMEInputTester />
        </el-tab-pane>

        <el-tab-pane label="截图方案测试" name="screenshot">
          <ScreenshotTester />
        </el-tab-pane>

        <el-tab-pane label="拖拽配置测试" name="drag-drop">
          <DragDropTester />
        </el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { FlaskConical } from "lucide-vue-next";
import NativeElements from "./components/NativeElements.vue";
import ElementPlusGallery from "./components/ElementPlusGallery.vue";
import WindowDetachTester from "./components/WindowDetachTester.vue";
import MessagingTest from "./components/MessagingTest.vue";
import ThemeColorPalette from "./components/ThemeColorPalette.vue";
import DocumentViewerTester from "./components/DocumentViewerTester.vue";
import StoragePerformanceTester from "./components/StoragePerformanceTester.vue";
import GpuRenderingTester from "./components/GpuRenderingTester.vue";
import DownloadTester from "./components/DownloadTester.vue";
import IMEInputTester from "./components/IMEInputTester.vue";
import ScreenshotTester from "./components/ScreenshotTester.vue";
import DragDropTester from "./components/DragDropTester.vue";
import ChatPanelsTester from "./components/ChatPanelsTester.vue";

const activeTab = ref("native");
</script>

<style scoped>
.component-tester {
  height: 100%;
  display: flex;
  flex-direction: column;
  background-color: var(--container-bg);
  overflow: hidden;
  box-sizing: border-box;
}

.tool-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  background-color: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
}

.title-area {
  display: flex;
  align-items: center;
  gap: 10px;
}

.title-icon {
  width: 20px;
  height: 20px;
  color: var(--primary-color);
}

.title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-color);
}

.tester-content {
  flex: 1;
  overflow: hidden;
}

.tester-content :deep(.el-tabs) {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.tester-content :deep(.el-tabs__content) {
  flex: 1;
  overflow: auto;
  box-sizing: border-box;
}

.tester-content :deep(.el-tab-pane) {
  height: 100%;
  box-sizing: border-box;
}
</style>
