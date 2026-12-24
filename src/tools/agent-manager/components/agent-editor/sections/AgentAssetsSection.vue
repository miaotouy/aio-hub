<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import AgentAssetLibraries from "./AgentAssetLibraries.vue";
import { inject, computed } from "vue";
import { Folder, Collection } from "@element-plus/icons-vue";
import type { AgentEditData } from "@/shared/agents/types";

const editForm =
  inject<Required<Pick<AgentEditData, "assetGroups" | "assets">>>(
    "agent-edit-form"
  )!;

const assetsDialogVisible = inject<any>("assets-dialog-visible");
const assetGroupStats = computed(() => {
  const counts: Record<string, number> = {};
  // 初始化自定义分组
  editForm.assetGroups.forEach((g) => (counts[g.id] = 0));
  counts["default"] = 0;

  // 统计资产
  editForm.assets.forEach((asset) => {
    const gid =
      asset.group && counts[asset.group] !== undefined
        ? asset.group
        : "default";
    counts[gid]++;
  });
  return counts;
});

const sortedAssetGroups = computed(() => {
  return [...editForm.assetGroups].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
});
</script>
<template>
  <div class="agent-section">
    <!-- 资产管理 -->
    <div class="section-group" data-setting-id="assets">
      <div class="section-group-title">资产管理</div>
      <div class="form-hint" style="margin-bottom: 12px">
        上传图片、音频或创建分组。角色调用看图、转写或生图工具时，所选模型会收到使用的图片。
      </div>
      <div style="display: flex; align-items: center; gap: 16px">
        <el-button type="primary" plain @click="assetsDialogVisible = true">
          打开资产管理器
        </el-button>
        <span style="font-size: 12px; color: var(--el-text-color-secondary)">
          当前包含 {{ editForm.assets.length }} 个资产
        </span>
      </div>

      <!-- 资产分组预览 -->
      <div
        class="asset-groups-preview"
        v-if="editForm.assets.length > 0 || editForm.assetGroups.length > 0"
      >
        <div
          v-for="group in sortedAssetGroups"
          :key="group.id"
          class="group-preview-item"
        >
          <div class="group-icon">
            <span v-if="group.icon">{{ group.icon }}</span>
            <el-icon v-else><Folder /></el-icon>
          </div>
          <div class="group-info">
            <div class="group-name" :title="group.displayName">
              {{ group.displayName }}
            </div>
            <div class="group-count">
              {{ assetGroupStats[group.id] }} 个资产
            </div>
          </div>
        </div>
        <div v-if="assetGroupStats['default'] > 0" class="group-preview-item">
          <div class="group-icon">
            <el-icon><Collection /></el-icon>
          </div>
          <div class="group-info">
            <div class="group-name">未分组</div>
            <div class="group-count">
              {{ assetGroupStats["default"] }} 个资产
            </div>
          </div>
        </div>
      </div>
    </div>

    <AgentAssetLibraries />
  </div>
</template>
<style scoped>
.section-group {
  margin-bottom: 24px;
}
.section-group-title {
  font-size: 16px;
  font-weight: bold;
  margin-bottom: 12px;
}
.form-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 4px;
}
.asset-groups-preview {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  margin: 12px 0;
}
.group-preview-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--card-bg);
  border-radius: 8px;
  border: 1px solid var(--border-color);
}
.group-icon {
  font-size: 20px;
  color: var(--el-text-color-secondary);
}
.group-info {
  flex: 1;
  overflow: hidden;
}
.group-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.group-count {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}
</style>
