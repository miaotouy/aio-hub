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
import { onMounted } from "vue";
import WorldbookFullManager from "./components/WorldbookFullManager.vue";
import { useWorldbookStore } from "./stores/worldbookStore";

const worldbookStore = useWorldbookStore();

onMounted(() => {
  // 各窗口直接观察共享后台目录
  worldbookStore.initializeSync();
});
</script>

<template>
  <div class="st-worldbook-manager-container">
    <div class="editor-content">
      <WorldbookFullManager />
    </div>
  </div>
</template>

<style scoped>
.st-worldbook-manager-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}

.editor-content {
  flex: 1;
  min-height: 0;
  /* 独立工具入口，不需要额外 padding，让内部组件自己控制 */
  box-sizing: border-box;
}

/* 适配 WorldbookFullManager 的内部样式 */
:deep(.worldbook-full-manager) {
  min-height: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  backdrop-filter: none;
}
.st-worldbook-manager-container :deep(.manager-header),
.st-worldbook-manager-container :deep(.wb-list-sidebar),
.st-worldbook-manager-container :deep(.sidebar-header),
.st-worldbook-manager-container :deep(.editor-header),
.st-worldbook-manager-container :deep(.entry-list-header),
.st-worldbook-manager-container :deep(.entry-list),
.st-worldbook-manager-container :deep(.editor-wrapper),
.st-worldbook-manager-container :deep(.flat-section),
.st-worldbook-manager-container :deep(.narrow-selection-list .wb-item) {
  backdrop-filter: blur(var(--ui-blur));
}
.st-worldbook-manager-container :deep(.flat-section) {
  background: var(--card-bg);
  padding: 16px;
  border-radius: 8px;
}
.st-worldbook-manager-container :deep(.empty-drop-zone .el-empty),
.st-worldbook-manager-container :deep(.empty-state > .el-empty),
.st-worldbook-manager-container :deep(.empty-selection > .el-empty) {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  padding: 24px;
  border-radius: 8px;
}
.st-worldbook-manager-container :deep(.empty-state) {
  margin: auto;
}
</style>
