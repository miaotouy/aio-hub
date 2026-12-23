<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject } from "vue";
import AgentAssetThumbnail from "../assets/AgentAssetThumbnail.vue";
import { Undo2, Redo2, Files } from "lucide-vue-next";
import type { AgentHistoryControls } from "./useAgentEditorHistory";
const history = inject<AgentHistoryControls>("agent-editor-history");
</script>
<template>
  <div v-if="history" class="agent-history" @keydown="history.keydown">
    <el-button
      :icon="Undo2"
      :disabled="history.busy.value || !history.undoLabel.value"
      :title="
        history.undoLabel.value ? `撤销：${history.undoLabel.value}` : '撤销'
      "
      data-testid="agent-editor-undo"
      @click="history.replay(true)"
      >撤销</el-button
    >
    <el-button
      :icon="Redo2"
      :disabled="history.busy.value || !history.redoLabel.value"
      :title="
        history.redoLabel.value ? `重做：${history.redoLabel.value}` : '重做'
      "
      data-testid="agent-editor-redo"
      @click="history.replay(false)"
      >重做</el-button
    >
    <el-popover
      v-if="history.pending.value.length"
      trigger="click"
      placement="top-end"
      :width="340"
      :persistent="false"
    >
      <template #reference>
        <el-button
          :icon="Files"
          :disabled="history.busy.value"
          data-testid="agent-file-pending"
          >{{ history.pending.value.length }} 项文件待办</el-button
        >
      </template>
      <div class="pending-list">
        <div
          v-for="item in history.pending.value"
          :key="item.key"
          class="pending-row"
        >
          <span v-if="item.thumbnail" class="pending-thumbnail"
            ><AgentAssetThumbnail v-bind="item.thumbnail"
          /></span>
          <span>{{ item.kind === "add" ? "添加" : "移除" }}</span>
          <span class="pending-name" :title="item.name">{{ item.name }}</span>
          <el-button
            link
            type="primary"
            :disabled="history.busy.value"
            @click="item.revert()"
            >{{ item.kind === "add" ? "撤回" : "恢复" }}</el-button
          >
        </div>
      </div>
      <div class="pending-tip">结束角色编辑时处理文件</div>
    </el-popover>
  </div>
</template>
<style scoped>
.agent-history,
.pending-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.agent-history {
  flex-wrap: wrap;
}
.agent-history :deep(.el-button) {
  margin: 0;
}
.pending-list {
  max-height: min(40vh, 360px);
  overflow: auto;
}
.pending-row {
  min-height: 32px;
}
.pending-thumbnail {
  width: 26px;
  height: 26px;
  overflow: hidden;
  border-radius: 4px;
}
.pending-thumbnail :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pending-name {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.pending-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  border-top: 1px solid var(--border-color);
  padding-top: 8px;
  margin-top: 6px;
}
</style>
