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
  <div class="macro-selector" :class="{ 'inline-panel': inline }">
    <InputPanelHeader
      ><div class="macro-selector-header" :class="{ compact: inline }">
        <span v-if="!inline" class="title">可用宏列表</span>
        <el-input
          v-model="searchText"
          placeholder="搜索宏..."
          size="small"
          clearable
          class="macro-search"
          aria-label="搜索宏"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input></div
    ></InputPanelHeader>

    <div class="macro-selector-body">
      <!-- 值替换类 -->
      <div
        v-if="filteredMacros.value && filteredMacros.value.length > 0"
        class="macro-group"
      >
        <div class="macro-group-title">值替换</div>
        <div class="macro-list">
          <el-tooltip
            v-for="macro in filteredMacros.value"
            :key="macro.name"
            :content="macro.description"
            placement="right"
            :show-after="300"
          >
            <div
              class="macro-item"
              role="button"
              tabindex="0"
              @click="handleInsertMacro(macro)"
              @keydown.enter.prevent="handleInsertMacro(macro)"
              @keydown.space.prevent="handleInsertMacro(macro)"
            >
              <span class="macro-name">{{ formatMacroName(macro.name) }}</span>
              <span v-if="macro.name === 'knowledge_list'" class="macro-note">
                只列目录，不检索
              </span>
              <el-icon class="insert-icon"><Plus /></el-icon>
            </div>
          </el-tooltip>
        </div>
      </div>

      <!-- 变量操作类 -->
      <div
        v-if="filteredMacros.variable && filteredMacros.variable.length > 0"
        class="macro-group"
      >
        <div class="macro-group-title">变量操作</div>
        <div class="macro-list">
          <el-tooltip
            v-for="macro in filteredMacros.variable"
            :key="macro.name"
            :content="macro.description"
            placement="right"
            :show-after="300"
          >
            <div
              class="macro-item"
              role="button"
              tabindex="0"
              @click="handleInsertMacro(macro)"
              @keydown.enter.prevent="handleInsertMacro(macro)"
              @keydown.space.prevent="handleInsertMacro(macro)"
            >
              <span class="macro-name">
                {{ macro.example || formatMacroName(macro.name) }}
              </span>
              <el-icon class="insert-icon"><Plus /></el-icon>
            </div>
          </el-tooltip>
        </div>
      </div>

      <!-- 动态函数类 -->
      <div
        v-if="filteredMacros.function && filteredMacros.function.length > 0"
        class="macro-group"
      >
        <div class="macro-group-title">动态函数</div>
        <div class="macro-list">
          <el-tooltip
            v-for="macro in filteredMacros.function"
            :key="macro.name"
            :content="macro.description"
            placement="right"
            :show-after="300"
          >
            <div
              class="macro-item"
              role="button"
              tabindex="0"
              @click="handleInsertMacro(macro)"
              @keydown.enter.prevent="handleInsertMacro(macro)"
              @keydown.space.prevent="handleInsertMacro(macro)"
            >
              <span class="macro-name">
                {{ macro.example || formatMacroName(macro.name) }}
              </span>
              <el-icon class="insert-icon"><Plus /></el-icon>
            </div>
          </el-tooltip>
        </div>
      </div>

      <!-- 无结果提示 -->
      <div v-if="Object.keys(filteredMacros).length === 0" class="no-results">
        未找到匹配的宏
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import InputPanelHeader from "@/components/common/input-panel/InputPanelHeader.vue";
import { ref, computed, onMounted } from "vue";
import { Search, Plus } from "@element-plus/icons-vue";
import {
  MacroRegistry,
  initializeMacroEngine,
  type MacroDefinition,
} from "@/tools/llm-chat/macro-engine";

interface Props {
  /**
   * 筛选条件
   * - 'all': 显示所有宏（默认）
   * - 'contextFree': 只显示不依赖上下文的宏
   */
  filter?: "all" | "contextFree";
  inline?: boolean;
}

interface Emits {
  (e: "insert", macro: MacroDefinition): void;
}

const props = withDefaults(defineProps<Props>(), {
  filter: "all",
});

const emit = defineEmits<Emits>();

// 搜索文本
const searchText = ref("");

// 确保宏引擎已初始化（支持分离窗口场景）
onMounted(() => {
  const registry = MacroRegistry.getInstance();
  const macros = registry.getAllMacros();

  // 如果宏列表为空，说明宏引擎未初始化（可能在分离窗口中）
  if (macros.length === 0) {
    initializeMacroEngine();
  }
});

// 获取所有宏并按类型分组（只包含已支持的宏）
const groupedMacros = computed(() => {
  const registry = MacroRegistry.getInstance();
  const macros = registry.getAllMacros();

  // 只保留 supported 为 true 的宏
  let filteredMacros = macros.filter((macro) => macro.supported !== false);

  // 根据 filter prop 进一步筛选
  if (props.filter === "contextFree") {
    filteredMacros = filteredMacros.filter(
      (macro) => macro.contextFree === true
    );
  }

  return filteredMacros.reduce(
    (acc, macro) => {
      if (!acc[macro.type]) {
        acc[macro.type] = [];
      }
      acc[macro.type].push(macro);
      return acc;
    },
    {} as Record<string, MacroDefinition[]>
  );
});

// 过滤宏列表
const filteredMacros = computed(() => {
  if (!searchText.value.trim()) {
    return groupedMacros.value;
  }

  const searchLower = searchText.value.toLowerCase();
  const filtered: Record<string, MacroDefinition[]> = {};

  Object.entries(groupedMacros.value).forEach(([type, macros]) => {
    const matchedMacros = macros.filter(
      (macro) =>
        macro.name.toLowerCase().includes(searchLower) ||
        macro.description.toLowerCase().includes(searchLower)
    );

    if (matchedMacros.length > 0) {
      filtered[type] = matchedMacros;
    }
  });

  return filtered;
});

/**
 * 格式化宏名称
 */
function formatMacroName(name: string): string {
  return `{{${name}}}`;
}

/**
 * 插入宏
 */
function handleInsertMacro(macro: MacroDefinition) {
  emit("insert", macro);
}
</script>

<style scoped>
.macro-selector {
  display: flex;
  flex-direction: column;
  max-height: 500px;
}

.macro-selector-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  margin-bottom: 12px;
}

.macro-search {
  width: 200px;
}

.macro-selector-header .title {
  font-weight: 600;
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.macro-selector-body {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 200px;
}

.macro-group {
  margin-bottom: 16px;
}

.macro-group:last-child {
  margin-bottom: 0;
}

.macro-group-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
  padding-left: 4px;
}

.macro-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.macro-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border-radius: 6px;
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  background-color: var(--el-fill-color-light);
}

.macro-item:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary-light-5) 20%,
    transparent
  );
}

.macro-item:hover .insert-icon {
  opacity: 1;
}

.macro-name {
  font-family: "Consolas", "Monaco", "Courier New", monospace;
  font-size: 13px;
  color: var(--el-text-color-primary);
  flex: 1;
}

.macro-note {
  margin-right: 8px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  white-space: nowrap;
}

.insert-icon {
  opacity: 0;
  transition: opacity 0.2s;
  color: var(--el-color-primary);
  font-size: 16px;
}

.no-results {
  text-align: center;
  padding: 40px 20px;
  color: var(--el-text-color-secondary);
  font-size: 14px;
}
.inline-panel {
  min-height: 0;
  max-height: none;
  overflow: hidden;
}
.macro-selector-header.compact {
  flex-shrink: 0;
  padding: 0;
  margin: 0;
  border: 0;
}
.compact .macro-search {
  width: auto;
  flex: 1;
  min-width: 0;
}
.inline-panel .macro-selector-body {
  min-height: 0;
}
.inline-panel .macro-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
}
.macro-selector-header.compact {
  gap: 12px;
  flex-wrap: wrap;
}
.macro-item:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
</style>
