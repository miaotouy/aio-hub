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

<script
  setup
  lang="ts"
  generic="T extends { id: string; name: string; enabled: boolean }"
>
import { computed, watch, nextTick, ref } from "vue";
import { Plus } from "@element-plus/icons-vue";
import { GripVertical } from "lucide-vue-next";
import { VueDraggableNext } from "vue-draggable-next";

interface Props {
  title: string;
  profiles: T[];
  selectedId: string | null;
  sortable?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  sortable: true,
});

interface Emits {
  (e: "select", id: string): void;
  (e: "add"): void;
  (e: "toggle", profile: T): void;
  (e: "update:profiles", profiles: T[]): void;
}

const emit = defineEmits<Emits>();

const sidebarContentRef = ref<HTMLElement | null>(null);
/** 自动滚动到选中项 */
const scrollToSelected = () => {
  if (!props.selectedId) return;
  nextTick(() => {
    const activeItem = document.querySelector(".sidebar-item.active");
    const container = sidebarContentRef.value;
    if (activeItem && container) {
      // 计算目标元素相对于滚动容器的位置
      const itemRect = activeItem.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const offsetTop = itemRect.top - containerRect.top + container.scrollTop;

      // 如果目标元素在容器可视区域之外，则滚动到合适位置
      if (
        itemRect.top < containerRect.top ||
        itemRect.bottom > containerRect.bottom
      ) {
        // 使用 smooth 滚动
        container.scrollTo({
          top: offsetTop - container.clientHeight * 0.3, // 稍微向上偏移，使元素不在顶部边缘
          behavior: "smooth",
        });
      }
    } else if (activeItem) {
      // 回退到原来的 scrollIntoView
      activeItem.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
};

watch(
  () => props.selectedId,
  (newId) => {
    if (newId) {
      scrollToSelected();
    }
  }
);

const draggableProfiles = computed({
  get: () => props.profiles,
  set: (value) => emit("update:profiles", value),
});
</script>

<template>
  <div class="profile-sidebar">
    <div class="sidebar-header">
      <h3>{{ title }}</h3>
      <div class="header-actions">
        <slot name="header-actions"></slot>
        <slot name="add-button">
          <el-button
            type="primary"
            :icon="Plus"
            size="small"
            @click="emit('add')"
          >
            添加
          </el-button>
        </slot>
      </div>
    </div>

    <div class="sidebar-content" ref="sidebarContentRef">
      <VueDraggableNext
        v-model="draggableProfiles"
        item-key="id"
        handle=".drag-handle"
        :animation="200"
        ghost-class="ghost"
        :disabled="!sortable"
        :force-fallback="true"
        :fallback-tolerance="3"
      >
        <div
          v-for="profile in draggableProfiles"
          :key="profile.id"
          class="sidebar-item"
          :class="{ active: selectedId === profile.id }"
          @click="emit('select', profile.id)"
        >
          <div v-if="sortable" class="drag-handle" @click.stop>
            <GripVertical :size="14" class="icon" />
          </div>

          <!-- 自定义列表项内容插槽 -->
          <slot name="item" :profile="profile">
            <div class="item-info">
              <div class="item-name">{{ profile.name }}</div>
            </div>
          </slot>

          <div class="switch-container">
            <el-switch
              :model-value="profile.enabled"
              size="small"
              @click.stop
              @change="emit('toggle', profile)"
            />
          </div>
        </div>
      </VueDraggableNext>

      <div v-if="profiles.length === 0" class="sidebar-empty">
        <p>还没有配置</p>
        <p class="hint">点击上方"添加"按钮开始</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.profile-sidebar {
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  backdrop-filter: blur(var(--ui-blur));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  height: 100%;
}

.sidebar-header {
  padding: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  justify-content: space-between;
  align-items: center;
  overflow: hidden;
  gap: 12px;
}

.sidebar-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sidebar-content {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  overscroll-behavior: contain;
}

.sidebar-item {
  position: relative;
  padding: 10px 12px;
  border-radius: 12px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    transform 0.1s ease;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  user-select: none;
}

/* Win UI 风格的左侧指示条 */
.sidebar-item::before {
  content: "";
  position: absolute;

  top: 50%;
  transform: translateY(-50%) scaleY(0);
  width: 3px;
  height: 45%;
  background-color: var(--primary-color);

  transition: transform 0.2s cubic-bezier(0.1, 0.9, 0.2, 1);
  transform-origin: center;

  inset-inline-start: 4px;
  border-radius: 99px;
  pointer-events: none;
}

.drag-handle {
  cursor: grab;
  color: var(--text-color-secondary);
  display: flex;
  align-items: center;
  opacity: 0;
  transition: opacity 0.2s;
  margin-left: -4px;
}

.sidebar-item:hover .drag-handle {
  opacity: 1;
}

.drag-handle:active {
  cursor: grabbing;
}

.switch-container {
  margin-left: auto;
}

.sidebar-item:hover {
  background: rgba(255, 255, 255, 0.06);
}

/* 暗色/亮色主题自适应的 hover 背景 */
:deep(.dark) .sidebar-item:hover {
  background: rgba(255, 255, 255, 0.06);
}
:deep(.light) .sidebar-item:hover {
  background: rgba(0, 0, 0, 0.03);
}

.sidebar-item.active {
  background: rgba(var(--primary-color-rgb), 0.08);
}

.sidebar-item.active::before {
  transform: translateY(-50%) scaleY(1);
}

/* 轻微的按压反馈 */
.sidebar-item:active {
  transform: scale(0.985);
}

.ghost {
  opacity: 0.5;
  background: var(--bg-color);
  border: 1px dashed var(--border-color);
}

.item-info {
  flex: 1;
  min-width: 0;
}

.item-name {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-empty {
  text-align: center;
  padding: 40px 20px;
  color: var(--text-color-secondary);
}

.sidebar-empty .hint {
  font-size: 12px;
  margin-top: 8px;
}

.el-button + .el-button {
  margin-left: 2px;
}
</style>
