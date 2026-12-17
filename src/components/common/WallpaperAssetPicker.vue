<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useDebounceFn } from "@vueuse/core";
import BaseDialog from "./BaseDialog.vue";
import AssetIcon from "@/tools/asset-manager/components/AssetIcon.vue";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { Asset, AssetOriginType } from "@/types/asset-management";
import {
  getOriginLabel,
  getSourceModuleLabel,
} from "@/tools/asset-manager/utils/displayUtils";
import {
  canUseAssetAsWallpaper,
  performWallpaperAssetAction,
} from "@/utils/wallpaperAssets";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const props = defineProps<{
  modelValue: boolean;
  title?: string;
  mode: "static" | "slideshow" | "pick";
}>();
const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  pick: [asset: Asset];
}>();
const errorHandler = createModuleErrorHandler("wallpaper-picker");
const query = ref("");
const origin = ref<AssetOriginType | "all">("all");
const sourceModule = ref("all");
const sourceModules = ref<string[]>([]);
const ordering = ref("newest");
const originTypes: AssetOriginType[] = [
  "generated",
  "local",
  "clipboard",
  "network",
];
const page = ref(1);
const total = ref(0);
const items = ref<{ asset: Asset; url: string }[]>([]);
const selection = ref(new Map<string, Asset>());
const loading = ref(false);
const saving = ref(false);
const loadError = ref("");
const multiple = computed(() => props.mode === "slideshow");
let request = 0;

async function load() {
  if (!props.modelValue) return;
  const current = ++request;
  loading.value = true;
  loadError.value = "";
  try {
    const response = await assetManagerEngine.listAssetsPaginated({
      page: page.value,
      pageSize: 24,
      sortBy: ordering.value === "name" ? "name" : "date",
      sortOrder: ordering.value === "newest" ? "desc" : "asc",
      filterType: "image",
      filterOrigin: origin.value,
      filterSourceModule: sourceModule.value,
      searchQuery: query.value,
    });
    const next = await Promise.all(
      response.items.map(async (asset) => ({
        asset,
        url: await assetManagerEngine.getAssetUrl(asset, true),
      }))
    );
    if (current !== request) return;
    items.value = next;
    total.value = response.totalItems;
  } catch (error) {
    if (current !== request) return;
    items.value = [];
    total.value = 0;
    loadError.value = "图片加载失败，请重试";
    errorHandler.error(error, "读取资产图片失败");
  } finally {
    if (current === request) loading.value = false;
  }
}
const search = useDebounceFn(() => {
  page.value = 1;
  void load();
}, 250);
watch([query, origin, sourceModule, ordering], search);
async function loadSourceModules() {
  try {
    const stats = await assetManagerEngine.getAssetStats();
    sourceModules.value = Object.keys(stats.sourceModuleCounts).sort((a, b) =>
      getSourceModuleLabel(a).localeCompare(getSourceModuleLabel(b), "zh-CN")
    );
  } catch (error) {
    errorHandler.warn(error, "读取来源工具失败，可重新打开弹窗重试");
  }
}
watch(
  () => props.modelValue,
  (open) => {
    selection.value = new Map();
    ++request;
    if (open) {
      page.value = 1;
      void load();
      void loadSourceModules();
    }
  },
  { immediate: true }
);
watch(
  () => props.mode,
  () => {
    selection.value = new Map();
  }
);
onBeforeUnmount(() => {
  ++request;
});

function selectable(asset: Asset) {
  return props.mode === "pick"
    ? asset.type === "image"
    : canUseAssetAsWallpaper(asset);
}
function toggle(asset: Asset) {
  if (saving.value || !selectable(asset)) return;
  const next = new Map(selection.value);
  if (next.has(asset.id)) next.delete(asset.id);
  else {
    if (!multiple.value) next.clear();
    next.set(asset.id, asset);
  }
  selection.value = next;
}
async function submit() {
  if (saving.value || !selection.value.size) return;
  if (props.mode === "pick") {
    emit("pick", [...selection.value.values()][0]);
    emit("update:modelValue", false);
    return;
  }
  saving.value = true;
  try {
    const ok = await performWallpaperAssetAction(
      multiple.value ? "add" : "set",
      [...selection.value.values()]
    );
    if (ok) emit("update:modelValue", false);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <BaseDialog
    :model-value="modelValue"
    :title="title ?? '从资产库选择图片'"
    width="780px"
    max-width="95vw"
    :before-close="() => !saving"
    :close-on-backdrop-click="!saving"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="picker-toolbar">
      <el-input
        v-model="query"
        placeholder="搜索图片名称"
        clearable
        :disabled="saving"
      />
    </div>
    <div class="picker-filters">
      <el-select v-model="origin" aria-label="来源类型" :disabled="saving">
        <el-option value="all" label="全部来源类型" />
        <el-option
          v-for="type in originTypes"
          :key="type"
          :value="type"
          :label="getOriginLabel(type)"
        />
      </el-select>
      <el-select
        v-model="sourceModule"
        aria-label="来源工具"
        filterable
        :disabled="saving"
      >
        <el-option value="all" label="全部来源工具" />
        <el-option
          v-for="module in sourceModules"
          :key="module"
          :value="module"
          :label="getSourceModuleLabel(module)"
        />
      </el-select>
      <el-select v-model="ordering" aria-label="图片排序" :disabled="saving">
        <el-option value="newest" label="最新加入" />
        <el-option value="oldest" label="最早加入" />
        <el-option value="name" label="名称排序" />
      </el-select>
    </div>
    <div v-loading="loading" class="picker-content">
      <div v-if="loadError" class="picker-empty">
        <span>{{ loadError }}</span
        ><el-button @click="load">重试</el-button>
      </div>
      <el-empty
        v-else-if="!items.length && !loading"
        description="暂无匹配的图片"
      />
      <div class="picker-grid">
        <button
          v-for="item in items"
          :key="item.asset.id"
          type="button"
          class="picker-item"
          :class="{ selected: selection.has(item.asset.id) }"
          :aria-pressed="selection.has(item.asset.id)"
          :disabled="saving || !selectable(item.asset)"
          @click="toggle(item.asset)"
        >
          <AssetIcon
            :asset="item.asset"
            :asset-url="item.url"
            :icon-size="40"
          />
          <span :title="item.asset.name">{{ item.asset.name }}</span>
        </button>
      </div>
    </div>
    <el-pagination
      v-model:current-page="page"
      :page-size="24"
      :total="total"
      :disabled="saving || loading"
      layout="prev, pager, next"
      @current-change="load"
    />
    <template #footer>
      <span class="selection-count">已选 {{ selection.size }} 张</span>
      <el-button :disabled="saving" @click="emit('update:modelValue', false)"
        >取消</el-button
      >
      <el-button
        type="primary"
        :loading="saving"
        :disabled="!selection.size"
        @click="submit"
      >
        {{
          mode === "pick" ? "使用图片" : multiple ? "加入壁纸目录" : "设为壁纸"
        }}
      </el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.picker-toolbar {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.picker-toolbar .el-input {
  flex: 1;
  min-width: 160px;
}
.picker-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}
.picker-filters .el-select {
  flex: 1;
  min-width: 150px;
}
.picker-content {
  min-height: 280px;
  max-height: 50vh;
  overflow: auto;
  margin-bottom: 12px;
}
.picker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 12px;
}
.picker-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 10px;
  min-width: 0;
  height: 150px;
  cursor: pointer;
  background: var(--card-bg);
  color: var(--text-color);
  border: 1px solid var(--border-color);
  border-radius: 8px;
}
.picker-item :deep(.asset-icon-wrapper) {
  flex: 1;
  min-height: 0;
  width: 100%;
}
.picker-item :deep(.thumbnail-container) {
  height: 100%;
  max-height: 105px;
}
.picker-item :deep(img.asset-image) {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 105px;
  object-fit: contain;
}
.picker-item span {
  width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.picker-item.selected {
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.picker-item:disabled {
  opacity: 0.5;
  cursor: default;
}
.picker-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 240px;
}
.selection-count {
  margin-right: auto;
  color: var(--el-text-color-secondary);
}
</style>
