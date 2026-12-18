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
import { computed } from "vue";
import { ChevronRight, Plus, FileEdit, Trash2 } from "lucide-vue-next";
import FileIcon from "@/components/common/FileIcon.vue";

const props = defineProps<{
  dirtyFiles: Map<string, string>; // filepath -> status ('new'|'modified'|'deleted')
}>();

const emit = defineEmits<{
  (e: "discard"): void;
}>();

const fileList = computed(() => {
  const list: Array<{ path: string; name: string; status: string }> = [];
  props.dirtyFiles.forEach((status, path) => {
    list.push({
      path,
      name: path.split("/").pop() || path,
      status,
    });
  });
  return list.sort((a, b) => a.path.localeCompare(b.path));
});
</script>

<template>
  <details class="pending-changes-bar">
    <summary>
      <ChevronRight :size="14" />未提交更改 · {{ fileList.length }}
    </summary>
    <div class="changes-list">
      <div v-for="file in fileList" :key="file.path" class="change-item">
        <FileIcon :file-name="file.name" :size="14" class="file-icon" />
        <span class="file-path" :title="file.path">{{ file.name }}</span>
        <div class="status-tag" :class="file.status">
          <FileEdit v-if="file.status === 'modified'" :size="12" />
          <Plus v-else-if="file.status === 'new'" :size="12" />
          <Trash2 v-else-if="file.status === 'deleted'" :size="12" />
        </div>
      </div>
    </div>

    <el-button link size="small" type="danger" @click="emit('discard')"
      >还原到上个版本</el-button
    >
  </details>
</template>

<style scoped lang="scss">
.pending-changes-bar {
  border-top: 1px solid var(--border-color);
  padding: 0 12px;
  summary {
    display: flex;
    gap: 5px;
    height: 34px;
    align-items: center;
    color: var(--text-secondary);
    font-size: 12px;
    cursor: pointer;
  }
  &[open] summary svg {
    transform: rotate(90deg);
  }
  .el-button {
    margin: 6px 0 10px;
  }
}
.changes-list {
  max-height: 150px;
  overflow-y: auto;
  padding: 4px 0;

  &::-webkit-scrollbar {
    width: 4px;
  }
}

.change-item {
  height: 24px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  cursor: default;

  &:hover {
    background-color: rgba(
      var(--el-color-primary-rgb),
      calc(var(--card-opacity) * 0.05)
    );
  }

  .file-path {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--el-text-color-regular);
  }

  .status-tag {
    &.modified {
      color: var(--el-color-success);
    }
    &.new {
      color: var(--el-color-warning);
    }
    &.deleted {
      color: var(--el-color-danger);
    }
  }
}
</style>
