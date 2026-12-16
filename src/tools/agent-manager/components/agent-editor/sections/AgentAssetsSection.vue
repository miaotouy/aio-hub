<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject, computed, ref } from "vue";
import { Folder, Collection } from "@element-plus/icons-vue";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import type {
  AgentEditData,
  AgentImageAccess,
  AssetGroup,
} from "@/shared/agents/types";

const editForm = inject<
  Required<Pick<AgentEditData, "assetGroups" | "assets">> &
    Pick<AgentEditData, "assetCollection" | "assetImageAccess">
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

const { enabledProfiles } = useLlmProfiles();
const channels = computed(
  () =>
    new Map(
      enabledProfiles.value
        .filter((profile) => profile.type !== "virtual")
        .map((profile) => [profile.id, profile.name])
    )
);
const purposes = [
  { key: "vision", label: "查看原图（聊天视觉模型）" },
  { key: "transcription", label: "转写" },
  { key: "generation", label: "图片生成" },
] as const;
const accessGroups = computed<AssetGroup[]>(() => [
  ...sortedAssetGroups.value.filter((group) => group.id !== "default"),
  { id: "default", displayName: "未分组" },
]);
const selectedGroup = ref(accessGroups.value[0].id);
const activeGroup = computed(
  () =>
    accessGroups.value.find((group) => group.id === selectedGroup.value) ??
    accessGroups.value[0]
);
function ruleFor(group: string) {
  return editForm.assetImageAccess?.find((rule) => rule.group === group);
}
function hasAccess(rule?: AgentImageAccess) {
  return purposes.some(({ key }) => rule?.[key].length);
}
const activeRule = computed(() => ruleFor(activeGroup.value.id));
function setChannels(key: (typeof purposes)[number]["key"], ids: string[]) {
  const group = activeGroup.value.id;
  const rules = editForm.assetImageAccess ?? [];
  const rule: AgentImageAccess = activeRule.value ?? {
    group,
    vision: [],
    transcription: [],
    generation: [],
  };
  rule[key] = ids;
  if (!hasAccess(rule)) {
    editForm.assetImageAccess = rules.filter((entry) => entry.group !== group);
  } else if (!activeRule.value) {
    editForm.assetImageAccess = [...rules, rule];
  }
}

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
        上传图片、音频或创建分组。可通过宏或 ID 在对话中引用资产。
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
    </div>

    <div class="section-group" data-setting-id="assetImageAccess">
      <div class="section-group-title">图片授权</div>
      <div class="form-hint">
        按分组和用途选择能接收原图的渠道。留空时仅在本地展示。每次查看原图会单独调用一次模型。
      </div>
      <div class="asset-groups-preview" role="group" aria-label="图片授权分组">
        <button
          v-for="group in accessGroups"
          :key="group.id"
          type="button"
          class="group-preview-item"
          :value="group.id"
          :aria-pressed="activeGroup.id === group.id"
          @click="selectedGroup = group.id"
        >
          <span class="group-icon" aria-hidden="true">
            <span v-if="group.icon">{{ group.icon }}</span>
            <el-icon v-else-if="group.id === 'default'"><Collection /></el-icon>
            <el-icon v-else><Folder /></el-icon>
          </span>
          <span class="group-info">
            <span class="group-name" :title="group.displayName">
              {{ group.displayName }}
            </span>
            <span class="group-count">
              {{ assetGroupStats[group.id] }} 个资产 ·
              {{ hasAccess(ruleFor(group.id)) ? "已授权" : "仅本地" }}
            </span>
          </span>
        </button>
      </div>
      <div v-if="!channels.size" class="form-hint">
        暂无可用渠道。请在设置中添加或启用模型渠道。
      </div>
      <div
        v-if="channels.size || hasAccess(activeRule)"
        :key="activeGroup.id"
        class="access-controls"
      >
        <label v-for="{ key, label } in purposes" :key="key">
          {{ label }}
          <el-select
            :model-value="activeRule?.[key] ?? []"
            :aria-label="label"
            multiple
            filterable
            clearable
            collapse-tags
            collapse-tags-tooltip
            placeholder="未授权"
            @update:model-value="setChannels(key, $event)"
          >
            <template #label="{ value }">
              {{ channels.get(value) ?? "渠道不可用" }}
            </template>
            <el-option
              v-for="[id, name] in channels"
              :key="id"
              :value="id"
              :label="name"
            />
          </el-select>
        </label>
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
.access-controls {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
  gap: 12px;
}
.access-controls label,
.collection-controls label {
  display: grid;
  min-width: 0;
  gap: 6px;
  font-size: 13px;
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
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: inherit;
  background: var(--card-bg);
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
}
.group-preview-item:hover,
.group-preview-item[aria-pressed="true"] {
  border-color: var(--el-color-primary);
}
.group-preview-item[aria-pressed="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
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
  display: block;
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
