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
import { computed, ref, watch, nextTick, onMounted, onUnmounted } from "vue";
import { ElInput, ElEmpty, ElSelect, ElOption, ElIcon } from "element-plus";
import { useRoute, useRouter } from "vue-router";
import { channelLocation } from "@/tools/channel-manager/navigation";
import { useModelSelectDialog } from "@/composables/useModelSelectDialog";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useModelMetadata } from "@/composables/useModelMetadata";
import type { LlmProfile, LlmModelInfo } from "@/types/llm-profiles";
import BaseDialog from "@/components/common/BaseDialog.vue";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { MODEL_CAPABILITIES } from "@/config/model-capabilities";
import { compareModelId } from "@/utils/modelIdUtils";

const {
  isDialogVisible,
  dialogClass,
  currentSelection,
  initialCapabilities,
  select,
  cancel,
} = useModelSelectDialog();
const { enabledProfiles, profiles } = useLlmProfiles();
const router = useRouter();
const route = useRoute();
const filteredByUser = computed(
  () => !!searchQuery.value.trim() || !!selectedCapabilities.value.length
);
const missingModels = computed(() => {
  if (!profiles.value.length) return "还没有模型渠道";
  if (!enabledProfiles.value.length) return "请先启用一个模型渠道";
  if (!enabledProfiles.value.some((p) => p.models.length))
    return "请先在渠道中添加模型";
  return "当前渠道中没有符合所需能力的模型";
});
function configure() {
  cancel();
  void router.push(
    channelLocation("llm-service", {
      from: route.path === "/llm-chat" ? "chat" : undefined,
      setup: profiles.value.length ? "channels" : "preset",
    })
  );
}
const { getModelIcon, getModelGroup } = useModelMetadata();

const searchQuery = ref("");
const selectedCapabilities = ref<string[]>([]);
const modelListWrapperRef = ref<HTMLDivElement>();
const isNarrow = ref(false);

let resizeObserver: ResizeObserver | null = null;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
let scrollFrame: number | null = null;

onMounted(() => {
  resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      // 当容器宽度小于 460px 时视为窄宽度
      isNarrow.value = entry.contentRect.width < 460;
    }
  });
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  clearPendingScroll();
});

watch(modelListWrapperRef, (el) => {
  if (el) {
    resizeObserver?.observe(el);
  }
});

// --- 能力筛选相关函数 ---

// 获取模型能力
function getModelCapabilities(model: LlmModelInfo) {
  return model.capabilities || {};
}

// 获取激活的能力列表
function getActiveCapabilities(model: LlmModelInfo) {
  const capabilities = getModelCapabilities(model);
  return MODEL_CAPABILITIES.filter(
    (cap) => capabilities[cap.key as keyof typeof capabilities]
  );
}

// 组合并筛选所有可用模型
const allModels = computed(() => {
  const models: Array<{
    profile: LlmProfile;
    model: LlmModelInfo;
  }> = [];

  enabledProfiles.value.forEach((profile) => {
    profile.models.forEach((model) => {
      models.push({ profile, model });
    });
  });

  const lowerCaseQuery = searchQuery.value.trim().toLowerCase();
  const caps = selectedCapabilities.value;
  const hasInitialCaps =
    initialCapabilities.value &&
    Object.keys(initialCapabilities.value).length > 0;

  // 专用决策模型需要显式选择 decision 能力，其他场景继续走常规筛选。
  if (!lowerCaseQuery && caps.length === 0 && !hasInitialCaps) {
    return models.filter((item) => !item.model.capabilities?.decision);
  }

  return models.filter(({ model, profile }) => {
    const decisionRequested =
      caps.includes("decision") || initialCapabilities.value?.decision === true;
    if (model.capabilities?.decision && !decisionRequested) return false;

    // 1. 搜索词匹配
    const matchesQuery =
      !lowerCaseQuery ||
      model.name.toLowerCase().includes(lowerCaseQuery) ||
      model.id.toLowerCase().includes(lowerCaseQuery) ||
      profile.name.toLowerCase().includes(lowerCaseQuery);
    if (!matchesQuery) return false;

    // 2. 能力匹配 (AND 逻辑：必须包含所有选中的能力)
    if (caps.length > 0) {
      const modelCaps = getActiveCapabilities(model).map(
        (c) => c.key
      ) as string[];
      const hasAllCaps = caps.every((cap) => modelCaps.includes(cap));
      if (!hasAllCaps) return false;
    }

    // 3. 初始强制能力匹配 (支持排除逻辑)
    if (hasInitialCaps) {
      const requiredCaps = Object.keys(initialCapabilities.value) as Array<
        keyof typeof model.capabilities
      >;
      const meetsInitialRequirements = requiredCaps.every((key) => {
        const requiredValue = initialCapabilities.value![key as string];
        if (requiredValue === undefined) return true;

        const modelCaps = getModelCapabilities(model);
        const modelHasCap = !!modelCaps[key as keyof typeof modelCaps];
        if (requiredValue === true) return modelHasCap;
        return !modelHasCap; // requiredValue === false
      });

      if (!meetsInitialRequirements) return false;
    }

    return true;
  });
});
// 按 profile 分组
const modelGroups = computed(() => {
  const groups: Map<string, { profile: LlmProfile; models: LlmModelInfo[] }> =
    new Map();

  allModels.value.forEach(({ profile, model }) => {
    if (!groups.has(profile.id)) {
      groups.set(profile.id, { profile, models: [] });
    }
    groups.get(profile.id)!.models.push(model);
  });

  // 对每个 profile 下的模型进行排序，使其按分组聚合
  for (const group of groups.values()) {
    group.models.sort((a, b) => {
      const groupA = getModelGroup(a);
      const groupB = getModelGroup(b);

      // 1. 优先按分组名称排序
      if (groupA !== groupB) {
        // 将"未分组"放到最后（可选，目前直接按字母序）
        return groupA.localeCompare(groupB, "zh-CN");
      }

      // 2. 分组相同，按 ID 自然排序，保证版本顺序与顺序稳定
      return compareModelId(a.id, b.id);
    });
  }

  // 保持原始顺序（即 enabledProfiles 的顺序）
  return Array.from(groups.values());
});

// 判断是否为当前选中的模型
function isCurrentModel(profile: LlmProfile, model: LlmModelInfo): boolean {
  if (!currentSelection.value) return false;
  return (
    currentSelection.value.profile.id === profile.id &&
    currentSelection.value.model.id === model.id
  );
}

// 生成模型的唯一 key
function getModelKey(profile: LlmProfile, model: LlmModelInfo): string {
  return `${profile.id}-${model.id}`;
}

function handleSelectModel(profile: LlmProfile, model: LlmModelInfo) {
  select({ profile, model });
}
function handleClose() {
  cancel();
  // 重置状态
  searchQuery.value = "";
  selectedCapabilities.value = [];
}

function clearPendingScroll() {
  if (scrollFrame !== null) {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  }
  if (scrollTimer) {
    clearTimeout(scrollTimer);
    scrollTimer = null;
  }
}

function applyInitialCapabilityFilters() {
  selectedCapabilities.value = Object.entries(initialCapabilities.value || {})
    .filter(([_, value]) => value === true)
    .map(([key, _]) => key);
}

// 滚动到当前选中的模型
async function scrollToCurrentModel() {
  if (!isDialogVisible.value || !currentSelection.value) return;

  await nextTick();
  if (!isDialogVisible.value || !currentSelection.value) return;

  const container = modelListWrapperRef.value;
  if (!container) return;

  const currentKey = getModelKey(
    currentSelection.value.profile,
    currentSelection.value.model
  );
  const currentElement = Array.from(
    container.querySelectorAll<HTMLElement>("[data-model-key]")
  ).find((element) => element.dataset.modelKey === currentKey);

  if (!currentElement) return;

  // 直接使用 offsetTop，因为 container 设置了 position: relative 作为 offsetParent
  const targetScrollTop =
    currentElement.offsetTop -
    container.clientHeight / 2 +
    currentElement.offsetHeight / 2;

  const target = Math.max(
    0,
    Math.min(targetScrollTop, container.scrollHeight - container.clientHeight)
  );
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    container.scrollTop = target;
    return;
  }

  // 先定位到目标附近，再用固定时长完成短距离滚动。
  const start = Math.max(0, target - 64);
  container.scrollTop = start;
  let startedAt: number | null = null;
  const animate = (now: number) => {
    startedAt ??= now;
    const progress = Math.min((now - startedAt) / 140, 1);
    container.scrollTop = start + (target - start) * (1 - (1 - progress) ** 3);
    scrollFrame = progress < 1 ? requestAnimationFrame(animate) : null;
  };
  scrollFrame = requestAnimationFrame(animate);
}

function queueScrollToCurrentModel() {
  clearPendingScroll();
  // 等待 BaseDialog 入场动画和异步组件布局稳定后再计算滚动位置。
  scrollTimer = setTimeout(() => {
    scrollTimer = null;
    void scrollToCurrentModel();
  }, 50);
}

// 弹窗现在按需异步挂载；挂载时 visible 已经可能为 true，因此需要 immediate。
watch(
  isDialogVisible,
  (visible) => {
    if (!visible) {
      clearPendingScroll();
      return;
    }

    applyInitialCapabilityFilters();
    queueScrollToCurrentModel();
  },
  { immediate: true }
);

watch(
  () => allModels.value.length,
  () => {
    if (isDialogVisible.value) queueScrollToCurrentModel();
  }
);
</script>

<template>
  <BaseDialog
    v-model="isDialogVisible"
    :dialog-class="dialogClass"
    title="搜索模型"
    width="700px"
    @close="handleClose"
  >
    <template #content>
      <div class="model-select-content">
        <div class="search-bar">
          <el-input
            v-model="searchQuery"
            placeholder="搜索模型名称、模型 ID 或渠道..."
            clearable
            class="search-input"
          />
          <el-select
            v-model="selectedCapabilities"
            multiple
            collapse-tags
            collapse-tags-tooltip
            placeholder="能力筛选"
            class="capability-select"
            clearable
          >
            <el-option
              v-for="cap in MODEL_CAPABILITIES"
              :key="cap.key"
              :label="cap.label"
              :value="cap.key"
            >
              <div style="display: flex; align-items: center">
                <el-icon
                  style="margin-right: 8px"
                  :style="{ color: cap.color }"
                >
                  <component :is="cap.icon" />
                </el-icon>
                <span>{{ cap.label }}</span>
              </div>
            </el-option>
          </el-select>
        </div>
        <div
          ref="modelListWrapperRef"
          class="model-list-wrapper"
          @wheel.passive="clearPendingScroll"
          @pointerdown="clearPendingScroll"
          @keydown="clearPendingScroll"
        >
          <div
            v-if="allModels.length > 0"
            :class="['model-list', { 'is-narrow': isNarrow }]"
          >
            <div
              v-for="group in modelGroups"
              :key="group.profile.id"
              class="model-group"
            >
              <h3 class="group-title">{{ group.profile.name }}</h3>
              <div
                v-for="model in group.models"
                :key="model.id"
                :data-model-key="getModelKey(group.profile, model)"
                :class="[
                  'model-item',
                  { 'is-current': isCurrentModel(group.profile, model) },
                ]"
                @click="handleSelectModel(group.profile, model)"
              >
                <div class="model-item-content">
                  <DynamicIcon
                    class="model-avatar"
                    :src="getModelIcon(model) || ''"
                    :alt="model.name"
                  />
                  <div class="model-info">
                    <div class="model-header">
                      <span class="model-name-text">{{ model.name }}</span>
                      <div class="model-capabilities">
                        <template
                          v-for="capability in getActiveCapabilities(model)"
                          :key="capability.key"
                        >
                          <el-tooltip
                            :content="capability.description"
                            placement="top"
                            :show-after="300"
                          >
                            <el-icon
                              class="capability-icon"
                              :class="capability.className"
                              :style="{ color: capability.color }"
                            >
                              <component :is="capability.icon" />
                            </el-icon>
                          </el-tooltip>
                        </template>
                      </div>
                    </div>
                    <div class="model-id-text">{{ model.id }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <el-empty v-else-if="filteredByUser" description="没有找到匹配的模型">
            <el-button
              @click="
                searchQuery = '';
                selectedCapabilities = [];
              "
              >清除筛选</el-button
            >
          </el-empty>
          <el-empty v-else :description="missingModels">
            <el-button
              v-if="!route.path.startsWith('/detached-')"
              type="primary"
              @click="configure"
              >{{ profiles.length ? "管理渠道" : "添加模型渠道" }}</el-button
            >
            <span v-else>请在主窗口打开「渠道与模型」</span>
          </el-empty>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>
<style scoped>
.model-select-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 300px;
  max-height: 60vh;
}

.search-bar {
  display: flex;
  gap: 12px;
  flex-shrink: 0;
}

.search-input {
  flex: 1;
}

.capability-select {
  width: 180px;
}

.model-list-wrapper {
  position: relative;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
}

.model-list {
  padding: 4px;
}

.model-group {
  margin-bottom: 20px;
}

.group-title {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 0 0 8px;
  padding: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  background: var(--el-bg-color);
  box-shadow: 0 1px 0 var(--el-border-color-lighter);
}

.model-item {
  padding: 12px;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s;
  margin-bottom: 4px;
  border: 2px solid transparent;
}

.model-item:hover {
  background-color: var(--el-fill-color-light);
}

.model-item.is-current {
  background-color: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-color: var(--primary-color);
}

.model-item.is-current:hover {
  background-color: color-mix(in srgb, var(--primary-color) 15%, transparent);
}

/* 暗色主题下的阴影效果 */
html.dark .model-item.is-current {
  box-shadow: 0 2px 8px rgba(64, 158, 255, 0.2);
}

/* 亮色主题下的阴影效果 */
html:not(.dark) .model-item.is-current {
  box-shadow: 0 2px 8px rgba(64, 158, 255, 0.15);
}

.model-item-content {
  display: flex;
  align-items: center;
  gap: 12px;
}

.model-avatar {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: 6px;
}

.model-info {
  flex: 1;
  min-width: 0;
}

.model-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 12px;
  margin-bottom: 4px;
}

.model-name-text {
  flex: 1;
  min-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.model-id-text {
  font-size: 12px;
  font-family: "Consolas", "Monaco", "Courier New", monospace;
  color: var(--el-text-color-regular);
}

.model-capabilities {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* 窄宽度下能力图标换行到名字下方，左对齐 */
.model-list.is-narrow .model-header {
  flex-wrap: wrap;
  gap: 6px;
}

.model-list.is-narrow .model-name-text {
  width: 100%;
  flex: none;
}

.model-list.is-narrow .model-capabilities {
  flex-shrink: 1;
  width: 100%;
  justify-content: flex-start;
}

.capability-icon {
  font-size: 16px;
  cursor: help;
  transition: transform 0.2s;
}

.capability-icon:hover {
  transform: scale(1.15);
}

/* 滚动条样式 */
.model-list-wrapper::-webkit-scrollbar {
  width: 6px;
}

.model-list-wrapper::-webkit-scrollbar-track {
  background: transparent;
}

.model-list-wrapper::-webkit-scrollbar-thumb {
  background: var(--el-border-color-light);
  border-radius: 3px;
}

.model-list-wrapper::-webkit-scrollbar-thumb:hover {
  background: var(--el-border-color);
}
</style>
