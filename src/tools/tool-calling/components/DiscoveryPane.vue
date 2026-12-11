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
import {
  Search,
  ChevronRight,
  Package,
  Box,
  RefreshCw,
  ArrowDownAZ,
  Hash,
  Filter,
  FilterX,
  Clock,
  Zap,
  Factory,
} from "lucide-vue-next";

const props = defineProps<{
  groups: any[];
}>();

const emit = defineEmits<{
  (e: "refresh"): void;
  (e: "load", group: any, method: any): void;
}>();

const selectedToolId = ref<string | null>(null);
const searchQuery = ref("");
const excludeQuery = ref("");
const sortBy = ref<"name" | "count">("name");
const filterExecutionMode = ref<"all" | "sync" | "async">("all");
const filterFactoryId = ref<string>("");
const showFilterPanel = ref(false);

const factories = computed(() => {
  const ids = new Set<string>();
  props.groups.forEach((g) => {
    if (g.factoryId) ids.add(g.factoryId);
  });
  return Array.from(ids).sort();
});

const filteredGroups = computed(() => {
  let result = props.groups.map((g) => ({
    ...g,
    // 预克隆方法列表，因为我们要对方法进行过滤
    methods: [...g.methods],
  }));

  // 1. 搜索过滤 (包含)
  if (searchQuery.value.trim()) {
    const query = searchQuery.value.toLowerCase();
    result = result.filter(
      (g) =>
        g.toolName.toLowerCase().includes(query) ||
        g.toolId.toLowerCase().includes(query) ||
        g.methods.some((m: any) => m.name.toLowerCase().includes(query))
    );
  }

  // 2. 排除过滤
  if (excludeQuery.value.trim()) {
    const query = excludeQuery.value.toLowerCase();
    result = result.filter(
      (g) =>
        !g.toolName.toLowerCase().includes(query) &&
        !g.toolId.toLowerCase().includes(query) &&
        !g.methods.some((m: any) => m.name.toLowerCase().includes(query))
    );
  }

  // 3. 工厂过滤
  if (filterFactoryId.value) {
    if (filterFactoryId.value === "__none__") {
      result = result.filter((g) => !g.factoryId);
    } else {
      result = result.filter((g) => g.factoryId === filterFactoryId.value);
    }
  }

  // 4. 执行模式过滤 (过滤方法，如果组内无方法则过滤组)
  if (filterExecutionMode.value !== "all") {
    result = result
      .map((g) => ({
        ...g,
        methods: g.methods.filter((m: any) => {
          const mode = m.executionMode || "sync";
          return mode === filterExecutionMode.value;
        }),
      }))
      .filter((g) => g.methods.length > 0);
  }

  // 排序
  result.sort((a, b) => {
    if (sortBy.value === "name") {
      return a.toolName.localeCompare(b.toolName);
    } else if (sortBy.value === "count") {
      return b.methods.length - a.methods.length;
    }
    return 0;
  });

  return result;
});

const selectedGroup = computed(() => {
  if (!selectedToolId.value) return null;
  return props.groups.find((g) => g.toolId === selectedToolId.value) || null;
});

const selectTool = (toolId: string) => {
  if (selectedToolId.value === toolId) {
    selectedToolId.value = null;
  } else {
    selectedToolId.value = toolId;
  }
};

const toggleSort = () => {
  sortBy.value = sortBy.value === "name" ? "count" : "name";
};
</script>

<template>
  <div class="pane discovery-pane">
    <div class="pane-header">
      <div class="header-left">
        <el-input
          v-model="searchQuery"
          placeholder="搜索工具或方法..."
          clearable
          class="search-input"
        >
          <template #prefix>
            <Search :size="14" />
          </template>
        </el-input>
      </div>

      <div class="header-actions">
        <el-button-group>
          <el-tooltip
            :content="
              sortBy === 'name' ? '当前按名称排序' : '当前按方法数量排序'
            "
            placement="top"
            :show-after="500"
          >
            <el-button @click="toggleSort">
              <template #icon>
                <ArrowDownAZ v-if="sortBy === 'name'" :size="16" />
                <Hash v-else :size="16" />
              </template>
              {{ sortBy === "name" ? "名称" : "数量" }}
            </el-button>
          </el-tooltip>
          <el-button
            :type="showFilterPanel ? 'primary' : ''"
            @click="showFilterPanel = !showFilterPanel"
          >
            <template #icon>
              <Filter :size="16" />
            </template>
            筛选
          </el-button>
        </el-button-group>
        <el-button :icon="RefreshCw" @click="emit('refresh')">刷新库</el-button>
      </div>
    </div>

    <!-- 筛选面板 -->
    <el-collapse-transition>
      <div v-if="showFilterPanel" class="filter-panel">
        <div class="filter-row">
          <div class="filter-item">
            <span class="filter-label">执行模式:</span>
            <el-radio-group v-model="filterExecutionMode" size="small">
              <el-radio-button label="all">全部</el-radio-button>
              <el-radio-button label="sync">
                <div class="radio-content">
                  <Zap :size="12" />
                  <span>同步</span>
                </div>
              </el-radio-button>
              <el-radio-button label="async">
                <div class="radio-content">
                  <Clock :size="12" />
                  <span>异步</span>
                </div>
              </el-radio-button>
            </el-radio-group>
          </div>

          <div v-if="factories.length > 0" class="filter-item">
            <span class="filter-label">工厂类:</span>
            <el-select
              v-model="filterFactoryId"
              placeholder="选择工厂"
              size="small"
              clearable
              style="width: 160px"
            >
              <template #prefix>
                <Factory :size="14" />
              </template>
              <el-option label="非工厂类" value="__none__" />
              <el-option
                v-for="fid in factories"
                :key="fid"
                :label="fid"
                :value="fid"
              />
            </el-select>
          </div>

          <div class="filter-item">
            <span class="filter-label">排除词:</span>
            <el-input
              v-model="excludeQuery"
              placeholder="排除名称或ID..."
              size="small"
              clearable
              style="width: 180px"
            >
              <template #prefix>
                <FilterX :size="14" />
              </template>
            </el-input>
          </div>

          <div class="filter-actions">
            <el-button
              link
              size="small"
              @click="
                filterExecutionMode = 'all';
                filterFactoryId = '';
                excludeQuery = '';
              "
            >
              重置筛选
            </el-button>
          </div>
        </div>
      </div>
    </el-collapse-transition>

    <div class="pane-content">
      <!-- 左侧网格区域 -->
      <div class="grid-area scrollbar-styled">
        <div v-if="filteredGroups.length === 0" class="empty-state">
          <Search :size="48" class="empty-icon" />
          <p>未找到匹配的工具</p>
          <el-button
            v-if="
              searchQuery ||
              excludeQuery ||
              filterFactoryId ||
              filterExecutionMode !== 'all'
            "
            link
            type="primary"
            @click="
              searchQuery = '';
              excludeQuery = '';
              filterFactoryId = '';
              filterExecutionMode = 'all';
            "
          >
            清空所有筛选条件
          </el-button>
        </div>

        <div v-else class="tool-grid">
          <div
            v-for="group in filteredGroups"
            :key="group.toolId"
            class="tool-card"
            :class="{ active: selectedToolId === group.toolId }"
            @click="selectTool(group.toolId)"
          >
            <div class="card-body">
              <div class="tool-icon">
                <span class="icon-inner">
                  <component :is="group.icon" v-if="group.icon" :size="20" />
                  <Package v-else :size="20" />
                </span>
              </div>
              <div class="tool-info">
                <div class="tool-name">
                  {{ group.toolName }}
                  <el-tooltip
                    v-if="group.factoryId"
                    :content="`工厂: ${group.factoryId}`"
                    placement="top"
                    :show-after="300"
                  >
                    <Factory :size="12" class="factory-badge" />
                  </el-tooltip>
                </div>
                <div class="tool-id-row">
                  <span class="tool-id">{{ group.toolId }}</span>
                  <span v-if="group.version" class="tool-version-badge"
                    >v{{ group.version }}</span
                  >
                </div>
              </div>
              <div class="method-count">
                <el-tag size="small" effect="plain" round>{{
                  group.methods.length
                }}</el-tag>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 右侧详情侧栏 -->
      <Transition name="slide">
        <div v-if="selectedGroup" class="detail-sidebar scrollbar-styled">
          <div class="sidebar-header">
            <div class="sidebar-title">
              <span class="sidebar-icon-wrapper">
                <component
                  :is="selectedGroup.icon"
                  v-if="selectedGroup.icon"
                  :size="18"
                />
                <Box v-else :size="18" />
              </span>
              <span>{{ selectedGroup.toolName }}</span>
              <span v-if="selectedGroup.version" class="tool-version-badge"
                >v{{ selectedGroup.version }}</span
              >
            </div>
            <div class="sidebar-id">{{ selectedGroup.toolId }}</div>
          </div>

          <div class="method-list">
            <div
              v-for="method in selectedGroup.methods"
              :key="method.name"
              class="method-item"
            >
              <div class="method-header">
                <div class="method-name-wrapper">
                  <code class="method-name">{{ method.name }}</code>
                  <el-tooltip
                    :content="
                      method.executionMode === 'async' ? '异步方法' : '同步方法'
                    "
                    placement="top"
                    :show-after="300"
                  >
                    <Clock
                      v-if="method.executionMode === 'async'"
                      :size="14"
                      class="mode-icon async"
                    />
                    <Zap v-else :size="14" class="mode-icon sync" />
                  </el-tooltip>
                </div>
                <el-button
                  class="load-btn"
                  size="small"
                  type="primary"
                  link
                  @click="emit('load', selectedGroup, method)"
                >
                  加载至执行沙盒
                  <ChevronRight :size="14" />
                </el-button>
              </div>
              <div class="method-desc">
                {{ method.description || "暂无描述" }}
              </div>

              <div v-if="method.parameters?.length" class="param-section">
                <div class="param-title">参数列表</div>
                <div class="param-list">
                  <div
                    v-for="p in method.parameters"
                    :key="p.name"
                    class="param-row"
                  >
                    <span class="p-name">{{ p.name }}</span>
                    <span class="p-sep">:</span>
                    <span class="p-type">{{ p.type }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.pane {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pane-header {
  backdrop-filter: blur(var(--ui-blur));
  padding: 10px 20px;
  background-color: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 20px;
  z-index: 20;
}

.filter-panel {
  backdrop-filter: blur(var(--ui-blur));
  padding: 12px 20px;
  background-color: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
  z-index: 15;
}

.filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 24px;
}

.filter-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.filter-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-color-secondary);
  white-space: nowrap;
}

.radio-content {
  display: flex;
  align-items: center;
  gap: 4px;
}

.filter-actions {
  margin-left: auto;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 16px;
  flex: 1;
}

.search-input {
  max-width: 360px;
}

.header-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-color-secondary);
  white-space: nowrap;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pane-content {
  flex: 1;
  display: flex;
  overflow: hidden;
  position: relative;
}

.grid-area {
  flex: 1;
  padding: 20px;
  overflow-y: auto;
  min-width: 0;
}

.tool-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
  align-content: start;
}

.tool-card {
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background-color: var(--card-bg);
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  user-select: none;
}

.tool-card:hover {
  border-color: var(--el-color-primary-light-5);
  background-color: rgba(var(--el-color-primary-rgb), 0.02);
}

.tool-card.active {
  border-color: var(--el-color-primary);
  background-color: rgba(var(--el-color-primary-rgb), 0.05);
  box-shadow: 0 0 0 1px var(--el-color-primary);
}

.card-body {
  padding: 12px;
  display: flex;
  align-items: center;
  gap: 12px;
}

.tool-icon {
  width: 36px;
  height: 36px;
  border-radius: 6px;
  background-color: var(--input-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--el-color-primary);
  flex-shrink: 0;
  overflow: hidden;
}

.icon-inner {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  font-size: 20px;
  line-height: 1;
}

.icon-inner :deep(svg),
.icon-inner :deep(img) {
  width: 1em;
  height: 1em;
}

.tool-info {
  flex: 1;
  min-width: 0;
}

.tool-name {
  font-weight: 600;
  font-size: 14px;
  color: var(--text-color);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  gap: 6px;
}

.factory-badge {
  color: var(--el-color-info);
  opacity: 0.6;
}

.tool-id-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.tool-id {
  font-size: 11px;
  color: var(--text-color-secondary);
  font-family: var(--el-font-family-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tool-version-badge {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 4px;
  background-color: rgba(var(--el-color-info-rgb), 0.1);
  color: var(--text-color-secondary);
  font-family: var(--el-font-family-mono, monospace);
  font-weight: 600;
  flex-shrink: 0;
  white-space: nowrap;
}

/* 详情侧栏 */
.detail-sidebar {
  backdrop-filter: blur(var(--ui-blur));
  width: 340px;
  flex-shrink: 0;
  border-left: var(--border-width) solid var(--border-color);
  background-color: var(--card-bg);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  z-index: 10;
}

.sidebar-header {
  padding: 20px;
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: rgba(var(--text-color-rgb), 0.01);
}

.sidebar-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 16px;
  color: var(--el-color-primary);
  margin-bottom: 4px;
}

.sidebar-icon-wrapper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  font-size: 18px;
  line-height: 1;
}

.sidebar-icon-wrapper :deep(svg),
.sidebar-icon-wrapper :deep(img) {
  width: 1em;
  height: 1em;
}

.sidebar-id {
  font-size: 12px;
  color: var(--text-color-secondary);
  font-family: var(--el-font-family-mono);
}

.method-list {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.method-item {
  padding: 12px;
  border-radius: 8px;
  background-color: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
}

.method-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.method-name-wrapper {
  display: flex;
  align-items: center;
  gap: 8px;
}

.method-name {
  font-weight: 700;
  font-size: 13px;
  color: var(--text-color);
  font-family: var(--el-font-family-mono);
}

.mode-icon {
  opacity: 0.7;
}

.mode-icon.async {
  color: var(--el-color-warning);
}

.mode-icon.sync {
  color: var(--el-color-success);
}

.method-desc {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.5;
  margin-bottom: 12px;
}

.param-section {
  border-top: 1px dashed var(--border-color);
  padding-top: 10px;
}

.param-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-color-secondary);
  margin-bottom: 6px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.param-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.param-row {
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-size: 12px;
  font-family: var(--el-font-family-mono);
}

.p-name {
  color: var(--el-color-primary);
  font-weight: 500;
}

.p-sep {
  color: var(--text-color-secondary);
  opacity: 0.5;
}

.p-type {
  color: var(--el-color-info);
}

/* 动画 */
.slide-enter-active,
.slide-leave-active {
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.slide-enter-from,
.slide-leave-to {
  transform: translateX(100%);
  width: 0;
  opacity: 0;
}

.scrollbar-styled::-webkit-scrollbar {
  width: 5px;
}

.scrollbar-styled::-webkit-scrollbar-thumb {
  background: rgba(var(--el-color-info-rgb), 0.2);
  border-radius: 10px;
}

.empty-state {
  border-radius: 8px;
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--text-color-secondary);
  padding: 24px;
  text-align: center;
}

.empty-icon {
  opacity: 0.2;
  margin-bottom: 16px;
}

.empty-state p {
  font-size: 14px;
  margin-bottom: 12px;
}
</style>
