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
import { InfoFilled, Rank } from "@element-plus/icons-vue";
import type { ToolConfig } from "@/presentation/tools";
import { useToolsStore } from "@/stores/tools";
import { VueDraggableNext } from "vue-draggable-next";
import { ref, onMounted, computed } from "vue";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

// 定义 props 和 emits
interface ToolsVisible {
  [key: string]: boolean;
}
const toolsVisible = defineModel<ToolsVisible>("toolsVisible", {
  required: true,
});
const toolsStore = useToolsStore();
const appSettingsStore = useAppSettingsStore();
const errorHandler = createModuleErrorHandler("Settings/ToolsSettings");

// 从路径提取工具ID
const getToolIdFromPath = (path: string): string => {
  // 从 /regex-applier 转换为 regexApply
  return path
    .substring(1)
    .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
};

// 可排序的工具列表（使用 ref 而不是 computed）
// 初始化时从 store 的 orderedTools 获取，确保与侧边栏顺序一致
const sortedTools = ref<ToolConfig[]>([]);

// 用于记录拖拽前的顺序
const orderBeforeDrag = ref<string[]>([]);

// 组件挂载时初始化
onMounted(() => {
  // 从 store 获取排序后的工具列表
  sortedTools.value = [...toolsStore.orderedTools];

  // 确保所有工具都有明确的可见性值
  // 对于未设置的工具，默认设置为 true（显示）
  if (toolsVisible.value) {
    // 检查是否有未定义的工具
    const hasUndefined = sortedTools.value.some((tool) => {
      const toolId = getToolIdFromPath(tool.path);
      return toolsVisible.value![toolId] === undefined;
    });

    // 如果有未定义的工具，创建新对象以触发响应式更新
    if (hasUndefined) {
      const updated = { ...toolsVisible.value };
      sortedTools.value.forEach((tool) => {
        const toolId = getToolIdFromPath(tool.path);
        if (updated[toolId] === undefined) {
          updated[toolId] = true;
        }
      });
      // 通过赋值新对象来触发 defineModel 的更新
      toolsVisible.value = updated;
    }
  }
});

// 更新工具可见性时创建新对象，确保 defineModel 向父组件发出更新事件。
// 直接修改 toolsVisible.value 的嵌套属性只会改变同一个对象，无法触发父组件的
// update:tools-visible，从而导致设置未进入 appSettingsStore 的持久化流程。
const updateToolVisibility = (toolId: string, visible: boolean): void => {
  toolsVisible.value = {
    ...(toolsVisible.value ?? {}),
    [toolId]: visible,
  };
};

const setAllToolsVisibility = (visible: boolean): void => {
  const updated = { ...(toolsVisible.value ?? {}) };
  sortedTools.value.forEach((tool) => {
    updated[getToolIdFromPath(tool.path)] = visible;
  });
  toolsVisible.value = updated;
};

// 拖拽开始时记录当前顺序
const onDragStart = () => {
  orderBeforeDrag.value = sortedTools.value.map((tool) => tool.path);
};

// 拖拽结束时的处理函数
const onDragEnd = () => {
  const newOrder = sortedTools.value.map((tool) => tool.path);

  // 检查顺序是否真的发生了变化
  const hasChanged = !orderBeforeDrag.value.every(
    (path, index) => path === newOrder[index]
  );

  if (!hasChanged) {
    // 顺序没有变化，可能只是点击，不执行保存
    return;
  }

  try {
    appSettingsStore.update({ toolsOrder: newOrder });
    // 同步更新 store 中的顺序状态，使其他组件立即响应
    toolsStore.updateOrder(newOrder);
    customMessage.success("工具顺序已更新");
  } catch (error) {
    errorHandler.error(error, "保存工具顺序失败");
  }
};

// 重置顺序功能
const resetOrder = () => {
  try {
    // 清除保存的顺序设置
    appSettingsStore.update({ toolsOrder: [] });
    // 同步更新 store 中的顺序状态
    toolsStore.updateOrder([]);
    // 重置为原始顺序（此时 store 的 orderedTools 会自动返回未排序的列表）
    sortedTools.value = [...toolsStore.orderedTools];
    customMessage.success("工具顺序已重置为默认");
  } catch (error) {
    errorHandler.error(error, "重置工具顺序失败");
  }
};

// 数量统计
const totalToolsCount = computed(() => sortedTools.value.length);
const enabledToolsCount = computed(() => {
  if (!toolsVisible.value) return 0;
  return sortedTools.value.filter((tool) => {
    const toolId = getToolIdFromPath(tool.path);
    return toolsVisible.value[toolId] === true;
  }).length;
});
</script>

<template>
  <div class="tools-settings">
    <div class="setting-item">
      <div class="setting-label">
        <span class="label-text">工具模块显示</span>
        <span class="count-badge"
          >{{ enabledToolsCount }}/{{ totalToolsCount }}</span
        >
        <el-tooltip
          content="选择要在主页显示的工具模块"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <div class="batch-actions">
        <el-button size="small" @click="setAllToolsVisibility(true)">
          全选
        </el-button>
        <el-button size="small" @click="setAllToolsVisibility(false)">
          全不选
        </el-button>
        <el-button size="small" @click="resetOrder"> 重置顺序 </el-button>
      </div>
    </div>

    <VueDraggableNext
      v-model="sortedTools"
      item-key="path"
      class="tools-list"
      handle=".drag-handle"
      @start="onDragStart"
      @end="onDragEnd"
      ghost-class="ghost"
      drag-class="sortable-drag"
      chosen-class="chosen"
      :force-fallback="true"
      :fallback-tolerance="3"
      :animation="200"
    >
      <div
        v-for="tool in sortedTools"
        :key="tool.path"
        class="tool-item"
        :class="{
          'is-active':
            toolsVisible && toolsVisible[getToolIdFromPath(tool.path)],
        }"
      >
        <el-checkbox
          v-if="toolsVisible"
          :model-value="toolsVisible[getToolIdFromPath(tool.path)] === true"
          @update:model-value="
            (value: boolean) =>
              updateToolVisibility(getToolIdFromPath(tool.path), value === true)
          "
        >
          <div class="tool-checkbox-content">
            <div class="icon-column">
              <span class="icon-wrapper">
                <component :is="tool.icon" />
              </span>
              <el-icon class="drag-handle">
                <Rank />
              </el-icon>
            </div>
            <div class="tool-info">
              <div class="tool-title-row">
                <span class="tool-name">{{ tool.name }}</span>
                <span v-if="tool.version" class="tool-version"
                  >v{{ tool.version }}</span
                >
              </div>
              <span v-if="tool.description" class="tool-description">{{
                tool.description
              }}</span>
            </div>
          </div>
        </el-checkbox>
      </div>
    </VueDraggableNext>
  </div>
</template>

<style scoped>
.tools-settings {
  padding: 0;
}

.setting-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  border-radius: 8px;
  backdrop-filter: blur(var(--ui-blur));
}

.setting-item:not(:last-child) {
  border-bottom: var(--border-width) solid var(--border-color);
}

.setting-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--text-color);
}

.count-badge {
  font-size: 12px;
  padding: 2px 6px;
  border-radius: 10px;
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  color: var(--el-color-primary);
  font-weight: 600;
  font-family: var(--el-font-family-mono, monospace);
}

.info-icon {
  color: var(--text-color-secondary);
  cursor: help;
}

.tools-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
  margin-top: 16px;
}

.tool-item {
  padding: 12px;
  overflow: hidden;
  border-radius: 12px;
  backdrop-filter: blur(var(--ui-blur));
  user-select: none;
  border: 2px solid transparent;
  background-color: var(--card-bg);
  transition: all 0.3s ease;
  cursor: pointer;
  position: relative;
}

.tool-item:hover {
  background-color: rgba(var(--el-color-primary-rgb), 0.05);
}

.tool-item.is-active {
  border-color: var(--el-color-primary);
  background-color: rgba(var(--el-color-primary-rgb), 0.08);
}

.icon-column {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: 32px;
  flex-shrink: 0;
  padding-top: 4px;
}

/* 拖拽手柄样式 */
.drag-handle {
  color: var(--text-color-secondary);
  cursor: grab;
  font-size: 18px;
  opacity: 0;
  transition: all 0.2s ease;
  margin-top: 2px;
}

.tool-item:hover .drag-handle {
  opacity: 1;
}

.drag-handle:active {
  cursor: grabbing;
}

/* 拖拽时的占位符样式 */
.ghost {
  opacity: 0.5;
  background: var(--bg-color-page);
}

/* 被选中拖拽项的样式 */
.chosen {
  transform: rotate(3deg);
}

.sortable-drag {
  opacity: 0.8;
  transform: rotate(3deg);
  box-shadow: 0 5px 15px rgba(0, 0, 0, 0.3);
  transition: none !important;
  background: var(--container-bg);
  z-index: 9999;
}

/* 覆盖 element-plus checkbox 样式 */
.tool-item :deep(.el-checkbox) {
  height: auto;
  width: 100%;
  margin-right: 0;
  display: flex;
  align-items: flex-start;
}

.tool-item :deep(.el-checkbox__input) {
  display: none; /* 隐藏原生勾选框 */
}

.tool-item :deep(.el-checkbox__label) {
  white-space: normal;
  padding-left: 0;
  width: 100%;
}

.tool-checkbox-content {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
}

/* 统一的图标容器样式 */
.icon-wrapper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  font-size: 24px;
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.tool-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
  overflow: hidden;
}

.tool-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.tool-name {
  font-size: 14px;
  color: var(--text-color);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tool-version {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 4px;
  background-color: rgba(var(--el-color-info-rgb), 0.1);
  color: var(--text-color-secondary);
  font-family: var(--el-font-family-mono, monospace);
  font-weight: 600;
  flex-shrink: 0;
}

.tool-description {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.4;
  word-wrap: break-word;
  overflow-wrap: break-word;
  hyphens: auto;
}

/* 批量操作按钮 */
.batch-actions {
  display: flex;
  gap: 8px;
}
</style>
