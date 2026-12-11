<template>
  <div class="batch-result-toolbar">
    <div class="toolbar-heading">
      <div>
        <h3 class="toolbar-title">筛选与选择</h3>
        <!-- <p class="toolbar-subtitle">
          按色系和亮度筛选图片，再选择需要归档的项目
        </p> -->
      </div>
      <div class="toolbar-summary">
        <div class="stat-item" :class="{ 'is-selected': selectedCount > 0 }">
          <span class="stat-label">已选</span>
          <span class="stat-value">{{ selectedCount }}</span>
        </div>
        <div class="stat-divider"></div>
        <div
          class="stat-item"
          :class="{ 'is-highlight': filteredCount < totalCount }"
        >
          <span class="stat-label">筛选</span>
          <span class="stat-value">{{ filteredCount }}</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-label">总量</span>
          <span class="stat-value">{{ totalCount }}</span>
        </div>
      </div>
    </div>
    <div class="toolbar-control-row">
      <div class="toolbar-selection">
        <el-button-group size="small"
          ><el-button @click="$emit('select-filtered')">全选当前</el-button
          ><template v-if="selectedCount > 0"
            ><el-button @click="$emit('invert-selection')">反选当前</el-button
            ><el-button @click="$emit('clear-selection')"
              >清除选择</el-button
            ></template
          ></el-button-group
        ><el-dropdown trigger="click" size="small"
          ><el-button size="small"
            >导出报告<el-icon class="el-icon--right"
              ><ArrowDown /></el-icon></el-button
          ><template #dropdown
            ><el-dropdown-menu
              ><el-dropdown-item @click="$emit('export-csv')"
                ><el-icon><Document /></el-icon>导出 CSV</el-dropdown-item
              ><el-dropdown-item @click="$emit('export-json')"
                ><el-icon><Document /></el-icon>导出 JSON</el-dropdown-item
              ></el-dropdown-menu
            ></template
          ></el-dropdown
        ><el-button
          type="primary"
          size="small"
          :disabled="selectedCount === 0 && filteredCount === 0"
          @click="$emit('start-archive')"
          ><el-icon style="margin-right: 4px"><FolderOpened /></el-icon
          >开始归档</el-button
        ><el-button
          v-if="failedCount > 0"
          type="warning"
          size="small"
          @click="$emit('retry-failed')"
          >重试失败 ({{ failedCount }})</el-button
        >
      </div>
      <el-tooltip
        placement="bottom-start"
        :show-after="100"
        popper-class="filter-guide-tooltip"
        ><template #content
          ><div class="filter-guide-popover">
            <div class="guide-title">✨ 筛选快捷操作指南</div>
            <ul class="guide-list">
              <li><strong>普通点击</strong>：多选切换（加入/移除对应项）</li>
              <li>
                <strong>Alt / Ctrl + 点击</strong
                >：独选该项（再次点击还原为全部）
              </li>
              <li>
                <strong>按住滑动</strong>：按下鼠标左键在标签上拖动即可连选/连消
              </li>
              <li><strong>全部</strong>：快速清除对应维度的筛选</li>
            </ul>
          </div></template
        >
        <div class="filter-guide-trigger" title="操作帮助">
          <el-icon class="guide-icon"><InfoFilled /></el-icon
          ><span>筛选说明</span>
        </div></el-tooltip
      >
    </div>
    <div class="toolbar-filters">
      <div class="filter-method">
        <span class="filter-method-label">色彩依据</span>
        <el-tooltip
          :content="colorSourceDescription"
          placement="top"
          :show-after="300"
        >
          <el-segmented
            class="color-source-switch"
            size="small"
            :model-value="filter.colorSource"
            :options="colorSourceOptions"
            @update:model-value="updateColorSource"
          />
        </el-tooltip>
      </div>
      <div class="filter-section">
        <div class="filter-header">
          <el-icon class="header-icon"><ChromeFilled /></el-icon
          ><span class="header-title">色系</span
          ><button
            type="button"
            class="filter-chip all-chip"
            :class="{ active: filter.colorFamilies.length === 0 }"
            @click="clearColorFilter"
          >
            全部
          </button>
        </div>
        <div class="chips-container" @pointerleave="handlePointerLeave">
          <button
            v-for="family in colorFamilies"
            :key="family.id"
            type="button"
            class="filter-chip color-family-chip"
            :class="{ active: filter.colorFamilies.includes(family.id) }"
            :style="{
              '--chip-color': family.displayColor,
              '--chip-bg': `${family.displayColor}2e`,
            }"
            @pointerdown="handleColorPointerDown(family.id, $event)"
            @pointerenter="handleColorPointerEnter(family.id)"
            @click.prevent
          >
            <span
              class="chip-dot"
              :style="{ backgroundColor: family.displayColor }"
            ></span
            ><span class="chip-text">{{ family.name }}</span>
          </button>
        </div>
      </div>
      <div class="filter-divider"></div>
      <div class="filter-section">
        <div class="filter-header">
          <el-icon class="header-icon"><Sunny /></el-icon
          ><span class="header-title">亮度</span
          ><button
            type="button"
            class="filter-chip all-chip"
            :class="{ active: filter.brightnessLevels.length === 0 }"
            @click="clearBrightnessFilter"
          >
            全部
          </button>
        </div>
        <div class="chips-container" @pointerleave="handlePointerLeave">
          <button
            v-for="level in brightnessLevels"
            :key="level"
            type="button"
            class="filter-chip brightness-chip"
            :class="{ active: filter.brightnessLevels.includes(level) }"
            :style="{
              '--chip-color': BRIGHTNESS_LEVEL_STYLES[level].dot,
              '--chip-bg': BRIGHTNESS_LEVEL_STYLES[level].bg,
            }"
            @pointerdown="handleBrightnessPointerDown(level, $event)"
            @pointerenter="handleBrightnessPointerEnter(level)"
            @click.prevent
          >
            <span
              class="chip-dot"
              :style="{ backgroundColor: BRIGHTNESS_LEVEL_STYLES[level].dot }"
            ></span
            ><span class="chip-text">{{ level }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from "vue";
import {
  ChromeFilled,
  Sunny,
  ArrowDown,
  Document,
  FolderOpened,
  InfoFilled,
} from "@element-plus/icons-vue";
import {
  BATCH_COLOR_SOURCE_OPTIONS,
  type BatchFilterState,
  type BatchColorFamily,
  type BatchColorSource,
  type BatchBrightnessLevel,
} from "../batchColorOrganizer";

interface Props {
  brightnessLevels: readonly BatchBrightnessLevel[];
  filter: BatchFilterState;
  colorFamilies: readonly { id: string; name: string; displayColor: string }[];
  totalCount: number;
  filteredCount: number;
  selectedCount: number;
  failedCount: number;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: "update:filter", value: BatchFilterState): void;
  (e: "select-filtered"): void;
  (e: "invert-selection"): void;
  (e: "clear-selection"): void;
  (e: "export-csv"): void;
  (e: "export-json"): void;
  (e: "retry-failed"): void;
  (e: "start-archive"): void;
}>();

const colorSourceOptions = BATCH_COLOR_SOURCE_OPTIONS.map(
  ({ value, label }) => ({
    value,
    label,
  })
);
const colorSourceDescription = computed(
  () =>
    BATCH_COLOR_SOURCE_OPTIONS.find(
      (option) => option.value === props.filter.colorSource
    )?.description ?? "选择用于色系和亮度筛选的代表色。"
);

function updateColorSource(value: string | number | boolean) {
  if (
    typeof value !== "string" ||
    !BATCH_COLOR_SOURCE_OPTIONS.some((option) => option.value === value)
  )
    return;
  emit("update:filter", {
    ...props.filter,
    colorSource: value as BatchColorSource,
  });
}

// 亮度等级视觉配置
const BRIGHTNESS_LEVEL_STYLES: Record<
  BatchBrightnessLevel,
  { dot: string; bg: string }
> = {
  极暗: { dot: "#334155", bg: "rgba(51, 65, 85, 0.25)" },
  偏暗: { dot: "#64748b", bg: "rgba(100, 116, 139, 0.25)" },
  中等: { dot: "#94a3b8", bg: "rgba(148, 163, 184, 0.25)" },
  偏亮: { dot: "#cbd5e1", bg: "rgba(203, 213, 225, 0.25)" },
  明亮: { dot: "#f8fafc", bg: "rgba(248, 250, 252, 0.35)" },
};

// 拖拽多选状态
type DragTarget = "color" | "brightness" | null;
type DragMode = "add" | "remove";

const isDragging = ref(false);
const dragTarget = ref<DragTarget>(null);
const dragMode = ref<DragMode>("add");
const visitedItems = new Set<string>();

function clearColorFilter() {
  emit("update:filter", { ...props.filter, colorFamilies: [] });
}

function clearBrightnessFilter() {
  emit("update:filter", { ...props.filter, brightnessLevels: [] });
}

// 独选或普通切换色系
function handleColorPointerDown(family: BatchColorFamily, event: PointerEvent) {
  if (event.button !== 0) return;

  const isSolo = event.altKey || event.ctrlKey || event.metaKey;
  const currentList = [...props.filter.colorFamilies];
  const isSelected = currentList.includes(family);

  if (isSolo) {
    // 独选模式
    if (isSelected && currentList.length === 1) {
      emit("update:filter", { ...props.filter, colorFamilies: [] });
    } else {
      emit("update:filter", {
        ...props.filter,
        colorFamilies: [family],
      });
    }
    return;
  }

  // 正常点击与拖拽起始
  isDragging.value = true;
  dragTarget.value = "color";
  dragMode.value = isSelected ? "remove" : "add";
  visitedItems.clear();
  visitedItems.add(family);

  let updatedList: BatchColorFamily[];
  if (isSelected) {
    updatedList = currentList.filter((f) => f !== family);
  } else {
    updatedList = [...currentList, family];
  }
  emit("update:filter", {
    ...props.filter,
    colorFamilies: updatedList,
  });
}

function handleColorPointerEnter(family: BatchColorFamily) {
  if (
    !isDragging.value ||
    dragTarget.value !== "color" ||
    visitedItems.has(family)
  ) {
    return;
  }
  visitedItems.add(family);
  const currentList = [...props.filter.colorFamilies];
  let updatedList: BatchColorFamily[];

  if (dragMode.value === "add") {
    if (!currentList.includes(family)) {
      updatedList = [...currentList, family];
      emit("update:filter", {
        ...props.filter,
        colorFamilies: updatedList,
      });
    }
  } else {
    if (currentList.includes(family)) {
      updatedList = currentList.filter((f) => f !== family);
      emit("update:filter", {
        ...props.filter,
        colorFamilies: updatedList,
      });
    }
  }
}

// 独选或普通切换亮度
function handleBrightnessPointerDown(
  level: BatchBrightnessLevel,
  event: PointerEvent
) {
  if (event.button !== 0) return;

  const isSolo = event.altKey || event.ctrlKey || event.metaKey;
  const currentList = [...props.filter.brightnessLevels];
  const isSelected = currentList.includes(level);

  if (isSolo) {
    // 独选模式
    if (isSelected && currentList.length === 1) {
      emit("update:filter", {
        ...props.filter,
        brightnessLevels: [],
      });
    } else {
      emit("update:filter", {
        ...props.filter,
        brightnessLevels: [level],
      });
    }
    return;
  }

  // 正常点击与拖拽起始
  isDragging.value = true;
  dragTarget.value = "brightness";
  dragMode.value = isSelected ? "remove" : "add";
  visitedItems.clear();
  visitedItems.add(level);

  let updatedList: BatchBrightnessLevel[];
  if (isSelected) {
    updatedList = currentList.filter((l) => l !== level);
  } else {
    updatedList = [...currentList, level];
  }
  emit("update:filter", {
    ...props.filter,
    brightnessLevels: updatedList,
  });
}

function handleBrightnessPointerEnter(level: BatchBrightnessLevel) {
  if (
    !isDragging.value ||
    dragTarget.value !== "brightness" ||
    visitedItems.has(level)
  ) {
    return;
  }
  visitedItems.add(level);
  const currentList = [...props.filter.brightnessLevels];
  let updatedList: BatchBrightnessLevel[];

  if (dragMode.value === "add") {
    if (!currentList.includes(level)) {
      updatedList = [...currentList, level];
      emit("update:filter", {
        ...props.filter,
        brightnessLevels: updatedList,
      });
    }
  } else {
    if (currentList.includes(level)) {
      updatedList = currentList.filter((l) => l !== level);
      emit("update:filter", {
        ...props.filter,
        brightnessLevels: updatedList,
      });
    }
  }
}

function stopDragging() {
  isDragging.value = false;
  dragTarget.value = null;
  visitedItems.clear();
}

function handlePointerLeave() {
  // 如果离开容器也可根据需要在 pointerup 时统一处理
}

onMounted(() => {
  window.addEventListener("pointerup", stopDragging);
  window.addEventListener("pointercancel", stopDragging);
});

onUnmounted(() => {
  window.removeEventListener("pointerup", stopDragging);
  window.removeEventListener("pointercancel", stopDragging);
});
</script>
<style scoped>
.batch-result-toolbar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  user-select: none;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.toolbar-heading,
.toolbar-control-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.toolbar-title {
  margin: 0;
  color: var(--text-color);
  font-size: 15px;
}
.toolbar-subtitle {
  margin: 3px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.toolbar-summary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 10px;
  border-radius: 6px;
  background: rgba(var(--el-fill-color-light-rgb, 120, 120, 120), 0.12);
  border: 1px solid var(--border-color);
  user-select: none;
}
.stat-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.stat-label {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}
.stat-value {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-color);
  font-variant-numeric: tabular-nums;
}
.stat-item.is-highlight .stat-value {
  color: var(--el-color-warning, #e6a23c);
}
.stat-item.is-selected .stat-value {
  color: var(--el-color-primary, #409eff);
}
.stat-divider {
  width: 1px;
  height: 12px;
  background: var(--border-color);
  opacity: 0.8;
}
.toolbar-selection {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1;
}
.filter-guide-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 8px;
  border-radius: 5px;
  color: var(--el-text-color-secondary);
  cursor: help;
  background: rgba(var(--el-fill-color-light-rgb, 120, 120, 120), 0.15);
  font-size: 12px;
}
.filter-method {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: rgba(var(--el-fill-color-light-rgb, 120, 120, 120), 0.1);
}
.filter-method-label {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  white-space: nowrap;
}
.color-source-switch {
  --el-segmented-bg-color: transparent;
}
.toolbar-filters {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
}
.filter-section {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex: 1 1 360px;
  min-width: 280px;
}
.filter-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
  white-space: nowrap;
}
.header-icon {
  font-size: 14px;
  color: var(--el-text-color-secondary);
}
.filter-divider {
  width: 1px;
  min-height: 24px;
  align-self: stretch;
  background: var(--border-color);
}
.chips-container {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  height: 24px;
  font-size: 12px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: rgba(var(--el-fill-color-light-rgb, 120, 120, 120), 0.1);
  color: var(--el-text-color-regular);
  cursor: pointer;
  touch-action: none;
}
.filter-chip.all-chip {
  padding: 1px 6px;
  height: 20px;
  font-size: 11px;
  border-radius: 4px;
  background: transparent;
}
.filter-chip.all-chip.active {
  background: rgba(var(--el-color-primary-rgb), 0.15);
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
}
.filter-chip.active {
  border-color: var(--chip-color, var(--el-color-primary));
  background: var(--chip-bg, rgba(var(--el-color-primary-rgb), 0.15));
  font-weight: 600;
  box-shadow: 0 0 0 1px var(--chip-color, var(--el-color-primary));
}
.chip-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.4);
}
.chip-text {
  line-height: 1;
}
@media (max-width: 720px) {
  .toolbar-heading,
  .toolbar-control-row {
    align-items: flex-start;
    flex-direction: column;
  }
  .toolbar-summary,
  .toolbar-selection {
    width: 100%;
  }
  .filter-divider {
    display: none;
  }
  .filter-section {
    flex-basis: 100%;
    min-width: 0;
  }
}
</style>
<style>
.filter-guide-popover {
  font-size: 12px;
  line-height: 1.6;
  max-width: 250px;
  padding: 2px 0;
}
.filter-guide-popover .guide-title {
  font-weight: 600;
  margin-bottom: 6px;
  color: var(--el-color-primary-light-3, #409eff);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  padding-bottom: 4px;
}
.filter-guide-popover .guide-list {
  margin: 0;
  padding-left: 14px;
}
.filter-guide-popover .guide-list li {
  margin-bottom: 4px;
}
</style>
