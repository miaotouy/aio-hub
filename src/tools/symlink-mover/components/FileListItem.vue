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
import { Delete, Document, InfoFilled } from "@element-plus/icons-vue";
import type { TargetPreview } from "../targetPreview";
import type { FileItem } from "../types";

interface Props {
  file: FileItem;
  preview: TargetPreview;
  targetLabel: string;
  disabled?: boolean;
}

defineProps<Props>();

const emit = defineEmits<{
  remove: [];
}>();
</script>

<template>
  <div class="file-item" :class="{ 'has-warning': file.warning }">
    <el-icon class="file-icon" :class="{ 'warning-icon': file.warning }">
      <Document />
    </el-icon>
    <div class="file-details">
      <div class="file-name" :title="file.name">{{ file.name }}</div>
      <div class="file-path" :title="file.path">{{ file.path }}</div>
      <div class="target-preview" :class="{ 'preview-issue': preview.issue }">
        <span class="target-label">{{ targetLabel }}</span>
        <span
          v-if="preview.targetPath"
          class="target-path"
          :title="preview.targetPath"
        >
          {{ preview.targetPath }}
        </span>
        <span v-else>{{ preview.issue }}</span>
      </div>
      <div v-if="file.warning" class="file-warning">
        <el-icon>
          <InfoFilled />
        </el-icon>
        {{ file.warning }}
      </div>
    </div>
    <el-button
      :disabled="disabled"
      @click="emit('remove')"
      :icon="Delete"
      text
      circle
      size="small"
      class="remove-btn"
    />
  </div>
</template>

<style scoped>
.file-item {
  display: flex;
  align-items: center;
  padding: 8px;
  border-radius: 4px;
  transition: background-color 0.2s ease;
}

.file-item:hover {
  background-color: var(--container-bg);
}

.target-preview {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-color);
}

.target-label {
  flex-shrink: 0;
  color: var(--text-color-light);
}

.target-path {
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
}

.preview-issue {
  color: var(--text-color-light);
}

.file-item:hover .remove-btn {
  opacity: 1;
}

.file-icon {
  margin-right: 10px;
  color: var(--text-color-light);
}

.file-details {
  flex: 1;
  min-width: 0;
}

.file-name,
.file-path {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-name {
  font-size: 14px;
  color: var(--text-color);
}

.file-path {
  font-size: 12px;
  color: var(--text-color-light);
}

.remove-btn {
  margin-left: 10px;
  opacity: 0;
  transition: opacity 0.2s ease;
}

.file-item.has-warning {
  border-color: color-mix(
    in srgb,
    var(--el-color-warning) 32%,
    var(--border-color)
  );
  background: color-mix(in srgb, var(--el-color-warning) 8%, transparent);
}

.file-warning {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  font-size: 11px;
  color: var(--el-color-warning);
  font-weight: 500;
}

.file-warning .el-icon {
  font-size: 12px;
}

.file-icon.warning-icon {
  color: var(--el-color-warning);
}
</style>
