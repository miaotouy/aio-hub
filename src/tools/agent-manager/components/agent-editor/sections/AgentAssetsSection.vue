<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject, computed } from "vue";
import { Folder, Collection } from "@element-plus/icons-vue";
import type { AgentEditData } from "@/shared/agents/types";

const editForm = inject<
  Required<Pick<AgentEditData, "assetGroups" | "assets">> &
    Pick<AgentEditData, "assetCollection">
>("agent-edit-form")!;
const mode = inject<any>("mode");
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

const collection = computed(() => editForm.assetCollection);
function selectGroup(group: string) {
  editForm.assetCollection = { enabled: false, ...collection.value, group };
}

function setEnabled(value: boolean | string | number) {
  if (collection.value?.group) collection.value.enabled = value === true;
}

const MiB = 1024 * 1024;
function setLimit(
  key: "maxCount" | "maxBytes",
  value: number | null | undefined
) {
  const config = collection.value;
  if (!config) return;
  if (value == null) delete config[key];
  else config[key] = key === "maxBytes" ? Math.round(value * MiB) : value;
}
</script>
<template>
  <div class="agent-section">
    <!-- 资产管理 -->
    <div class="section-group" data-setting-id="assets">
      <div class="section-group-title">资产管理</div>
      <div class="form-hint" style="margin-bottom: 12px">
        管理该智能体的专属资产（图片、音频等）。上传后可通过宏或 ID
        在对话中引用。
      </div>
      <div style="display: flex; align-items: center; gap: 16px">
        <el-button
          type="primary"
          plain
          @click="assetsDialogVisible = true"
          :disabled="mode === 'create'"
        >
          打开资产管理器
        </el-button>
        <span
          v-if="mode === 'create'"
          style="font-size: 12px; color: var(--el-color-warning)"
        >
          请先保存智能体后再管理资产
        </span>
        <span
          v-else
          style="font-size: 12px; color: var(--el-text-color-secondary)"
        >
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

    <div class="section-group" data-setting-id="assetCollection">
      <div class="section-group-title">自主收藏</div>
      <div class="form-hint">
        角色可以把自己在当前对话中生成的图片收进指定分组。请同时在工具调用里启用「智能体私有资产」。
      </div>
      <div v-if="!sortedAssetGroups.length" class="form-hint">
        请先在资产管理器中创建分组。
      </div>
      <template v-else>
        <div class="collection-controls">
          <el-select
            :model-value="collection?.group"
            aria-label="自主收藏分组"
            placeholder="选择收藏分组"
            @change="selectGroup"
          >
            <el-option
              v-for="group in sortedAssetGroups"
              :key="group.id"
              :value="group.id"
              :label="group.displayName"
            />
          </el-select>
          <el-switch
            :model-value="collection?.enabled ?? false"
            :disabled="!collection?.group"
            active-text="允许自主收藏"
            @update:model-value="setEnabled"
          />
        </div>
        <template v-if="collection?.enabled">
          <div class="collection-controls">
            <label>
              条数上限
              <el-input-number
                :model-value="collection.maxCount"
                :min="1"
                :max="Number.MAX_SAFE_INTEGER"
                :precision="0"
                :controls="false"
                placeholder="不限"
                @update:model-value="setLimit('maxCount', $event)"
              />
            </label>
            <label>
              容量上限（MiB）
              <el-input-number
                :model-value="
                  collection.maxBytes == null
                    ? undefined
                    : collection.maxBytes / MiB
                "
                :min="1 / MiB"
                :max="Number.MAX_SAFE_INTEGER / MiB"
                :controls="false"
                placeholder="不限"
                @update:model-value="setLimit('maxBytes', $event)"
              />
            </label>
          </div>
          <div class="form-hint">
            按组内全部资产计算，留空即不限。达到上限后会暂停新增收藏。
          </div>
        </template>
      </template>
    </div>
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
.collection-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 20px;
  margin: 12px 0;
}
.collection-controls .el-select {
  width: min(240px, 100%);
}
.collection-controls label {
  display: grid;
  gap: 6px;
  font-size: 13px;
}
.asset-groups-preview {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
  margin-top: 16px;
}
.group-preview-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: var(--el-fill-color-light);
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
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
