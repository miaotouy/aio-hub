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
  <div class="skill-manager-container">
    <SkillManagerPage />
  </div>
</template>

<script setup lang="ts">
import SkillManagerPage from "./components/SkillManagerPage.vue";
</script>

<style scoped>
.skill-manager-container {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.skill-manager-container :deep(.skill-list-panel),
.skill-manager-container :deep(.skill-detail-panel) {
  border-radius: 0;
  border: none;
  min-height: 0;
  min-width: 0;
  background: transparent;
}
.skill-manager-container :deep(.skill-list-panel) {
  border-right: var(--border-width) solid var(--border-color);
}
.skill-manager-container :deep(.skill-detail-panel .panel-header),
.skill-manager-container :deep(.detail-tabs > .el-tabs__header),
.skill-manager-container :deep(.tab-scroll-container),
.skill-manager-container :deep(.skill-scan-settings .section),
.skill-manager-container :deep(.remote-sources-placeholder) {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.skill-manager-container :deep(.skill-item),
.skill-manager-container :deep(.available-skill-card) {
  backdrop-filter: blur(var(--ui-blur));
}
.skill-manager-container :deep(.skill-discovery-panel),
.skill-manager-container :deep(.skill-scan-settings) {
  padding: 16px;
  box-sizing: border-box;
}
.skill-manager-container :deep(.skill-scan-settings .section) {
  padding: 16px;
  border-radius: 8px;
}
.skill-manager-container :deep(.empty-detail > .el-empty),
.skill-manager-container :deep(.skill-list-panel > .el-empty),
.skill-manager-container :deep(.empty-discovery > .el-empty) {
  padding: 24px;
  border-radius: 8px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
</style>
