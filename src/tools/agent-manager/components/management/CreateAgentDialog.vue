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
import { ref, computed } from "vue";
import { Search } from "lucide-vue-next";
import { useAgentPresets } from "@/composables/useAgentPresets";
import Avatar from "@/components/common/Avatar.vue";
import type { AgentPreset } from "@/shared/agents/types";
import { AgentCategory, AgentCategoryLabels } from "@/shared/agents/types";
import { prepareAgentPreset } from "../../services/prepareAgentPreset";
import { createModuleErrorHandler } from "@/utils/errorHandler";

// 事件
interface Emits {
  (e: "update:visible", value: boolean): void;
  (e: "create-from-preset", preset: AgentPreset): void;
  (e: "create-from-blank"): void;
}

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<Emits>();
const { presets, allCategories } = useAgentPresets();
const selectedCategory = ref<string | "all">("all");
const searchQuery = ref("");
const preparing = ref(false);
const errorHandler = createModuleErrorHandler("agent-manager/presets");

// 根据分类和搜索词过滤预设
const filteredPresets = computed(() => {
  let result = presets.value;

  // 1. 分类过滤
  if (selectedCategory.value !== "all") {
    result = result.filter((p) => p.category === selectedCategory.value);
  }
  // 2. 搜索过滤
  if (searchQuery.value.trim()) {
    const query = searchQuery.value.toLowerCase();
    result = result.filter((p) => {
      const categoryLabel = p.category
        ? AgentCategoryLabels[p.category as AgentCategory] || p.category
        : "";
      return (
        p.name.toLowerCase().includes(query) ||
        p.displayName?.toLowerCase().includes(query) ||
        p.description?.toLowerCase().includes(query) ||
        p.category?.toLowerCase().includes(query) ||
        categoryLabel.toLowerCase().includes(query) ||
        p.tags?.some((tag) => tag.toLowerCase().includes(query))
      );
    });
  }

  return result;
});

// 从预设创建
const handleCreateFromPreset = async (preset: AgentPreset) => {
  if (preparing.value) return;
  preparing.value = true;
  try {
    await prepareAgentPreset(preset);
    if (!props.visible) return;
    emit("create-from-preset", preset);
    emit("update:visible", false);
  } catch (error) {
    errorHandler.error(error, "准备预设资料失败");
  } finally {
    preparing.value = false;
  }
};

// 从空白创建
const handleCreateFromBlank = () => {
  emit("create-from-blank");
  emit("update:visible", false);
};

const getCategoryLabel = (category: string | "all") => {
  if (category === "all") return "全部";
  return AgentCategoryLabels[category as AgentCategory] || category;
};
</script>

<template>
  <BaseDialog
    :modelValue="visible"
    @update:modelValue="(val: boolean) => emit('update:visible', val)"
    title="创建新智能体"
    width="80%"
    height="75vh"
  >
    <template #content>
      <div
        v-loading="preparing"
        element-loading-text="正在准备使用手册…"
        class="preset-options"
      >
        <div class="preset-section">
          <h4>从预设模板创建</h4>
          <p class="preset-section-desc">
            选择一个预设模板，快速开始你的对话。
          </p>

          <!-- 搜索框 -->
          <div class="search-bar">
            <el-input
              v-model="searchQuery"
              placeholder="搜索预设名称、描述或标签..."
              :prefix-icon="Search"
              clearable
            />
          </div>

          <!-- 分类标签 -->
          <div class="category-tabs" v-if="allCategories.length > 0">
            <button
              @click="selectedCategory = 'all'"
              :class="{ active: selectedCategory === 'all' }"
              class="category-tab"
            >
              全部
            </button>
            <button
              v-for="cat in allCategories"
              :key="cat"
              @click="selectedCategory = cat"
              :class="{ active: selectedCategory === cat }"
              class="category-tab"
            >
              {{ getCategoryLabel(cat) }}
            </button>
          </div>

          <!-- 预设网格 -->
          <div class="presets-scroll-area">
            <div class="preset-grid">
              <div
                v-for="preset in filteredPresets"
                :key="preset.id"
                class="preset-card"
                @click="handleCreateFromPreset(preset)"
              >
                <Avatar
                  :src="preset.icon"
                  :alt="preset.name"
                  :size="40"
                  shape="square"
                  :radius="6"
                />
                <div class="preset-info">
                  <div class="preset-name">
                    {{ preset.displayName || preset.name }}
                  </div>
                  <el-tooltip
                    :content="preset.description"
                    placement="top"
                    :show-after="500"
                  >
                    <div class="preset-desc">{{ preset.description }}</div>
                  </el-tooltip>
                </div>
              </div>
            </div>
          </div>
        </div>

        <el-divider />

        <div class="preset-section">
          <h4>自定义配置</h4>
          <el-button style="width: 100%" @click="handleCreateFromBlank">
            从空白创建
          </el-button>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
/* 样式与 CreateProfileDialog.vue 保持一致 */
.preset-options {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.preset-section {
  margin-bottom: 20px;
}
.preset-section:first-child {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.preset-section h4 {
  margin: 0 0 8px 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-color);
}
.preset-section-desc {
  margin: 0 0 16px 0;
  font-size: 13px;
  color: var(--text-color-secondary);
}
.search-bar {
  margin-bottom: 16px;
}
.category-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 1rem;
  flex-shrink: 0;
}
.category-tab {
  padding: 0.5rem 1rem;
  background: var(--card-bg);
  color: var(--text-color);
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85rem;
  transition: all 0.2s;
}
.category-tab:hover {
  border-color: var(--primary-color);
  background: var(--input-bg);
}
.category-tab.active {
  background: var(--primary-color);
  color: white;
  border-color: var(--primary-color);
}
.presets-scroll-area {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
}
.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
  padding: 2px;
}
.preset-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  background: var(--card-bg);
}
.preset-card:hover {
  border-color: var(--primary-color);
  background: rgba(var(--primary-color-rgb), 0.05);
}

.preset-info {
  flex: 1;
  min-width: 0;
}
.preset-name {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  margin-bottom: 4px;
}
.preset-desc {
  font-size: 12px;
  color: var(--text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  line-height: 1.4;
  max-height: calc(1.4em * 2);
}
</style>
