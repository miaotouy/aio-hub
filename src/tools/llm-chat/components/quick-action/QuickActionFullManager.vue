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
import { ref, onMounted, watch, computed } from "vue";
import { useQuickActionStore } from "../../stores/quickActionStore";
import { importQuickActionSet } from "../../services/quickActionImportService";
import {
  exportQuickActionSet,
  exportQuickActionSetsBatch,
} from "../../services/quickActionExportService";
import { customMessage } from "@/utils/customMessage";
import {
  Zap,
  Trash2,
  Download,
  Upload,
  Plus,
  FileJson,
  ChevronRight,
  Pencil,
  Copy,
  CheckSquare,
  X,
} from "lucide-vue-next";
import DropZone from "@/components/common/DropZone.vue";
import QuickActionDetail from "./QuickActionDetail.vue";
import { useElementSize } from "@vueuse/core";
import { ElMessageBox } from "element-plus";
import { invoke } from "@/platform/native/core";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("QuickActionFullManager");
const quickActionStore = useQuickActionStore();
const selectedSetId = ref<string | null>(null);
const isSelectionMode = ref(false);
const selectedIds = ref<Set<string>>(new Set());
const containerRef = ref<HTMLElement | null>(null);
const { width } = useElementSize(containerRef);

const isWide = computed(() => width.value > 1280);

const allSelected = computed(() => {
  return (
    quickActionStore.quickActionSets.length > 0 &&
    selectedIds.value.size === quickActionStore.quickActionSets.length
  );
});

const isIndeterminate = computed(() => {
  return (
    selectedIds.value.size > 0 &&
    selectedIds.value.size < quickActionStore.quickActionSets.length
  );
});

onMounted(async () => {
  await quickActionStore.loadQuickActions().catch(() => {});
  if (quickActionStore.quickActionSets.length > 0 && !selectedSetId.value) {
    selectedSetId.value = quickActionStore.quickActionSets[0].id;
  }
});

watch(
  () => quickActionStore.quickActionSets.length,
  (newLen, oldLen) => {
    if (newLen > oldLen && !isSelectionMode.value) {
      selectedSetId.value =
        quickActionStore.quickActionSets[
          quickActionStore.quickActionSets.length - 1
        ].id;
    }
  }
);

const processImportFile = async (file: File) => {
  const id = await importQuickActionSet(file);
  if (id) {
    customMessage.success(
      `快捷操作组《${file.name.replace(/\.[^/.]+$/, "")}》导入成功`
    );
    selectedSetId.value = id;
  }
};

const handleImport = async () => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json";
  input.onchange = async (e: any) => {
    const file = e.target.files?.[0];
    if (file) await processImportFile(file);
  };
  input.click();
};

const handleFilesDrop = async (paths: string[]) => {
  const validExts = [".json"];
  for (const path of paths) {
    const ext = path.substring(path.lastIndexOf(".")).toLowerCase();
    if (validExts.includes(ext)) {
      try {
        const data = await invoke<number[]>("read_file_binary", { path });
        const fileName = path.split(/[/\\]/).pop() || "file";
        const file = new File([new Uint8Array(data)], fileName);
        await processImportFile(file);
      } catch (error) {
        errorHandler.error(error, "导入文件失败", { path });
      }
    }
  }
};

const handleDroppedFiles = async (files: File[]) => {
  for (const file of files) {
    if (file.name.toLowerCase().endsWith(".json")) {
      await processImportFile(file);
    }
  }
};

const handleCreate = async () => {
  try {
    const { value: name } = await ElMessageBox.prompt(
      "请输入快捷操作组名称",
      "新建组",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        inputPattern: /\S+/,
        inputErrorMessage: "名称不能为空",
        lockScroll: false,
      }
    );
    if (name) {
      const id = await quickActionStore.createQuickActionSet(name);
      selectedSetId.value = id;
      customMessage.success(`组《${name}》已创建`);
    }
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      customMessage.error(
        error instanceof Error ? error.message : "快捷操作保存失败"
      );
  }
};

const handleRename = async () => {
  if (!selectedSetId.value) return;
  const set = quickActionStore.quickActionSets.find(
    (s) => s.id === selectedSetId.value
  );
  if (!set) return;
  const original = await quickActionStore.getQuickActionSet(set.id);
  if (!original) return;

  try {
    const { value: newName } = await ElMessageBox.prompt(
      "请输入新的名称",
      "重命名组",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        inputValue: set.name,
        inputPattern: /\S+/,
        inputErrorMessage: "名称不能为空",
        lockScroll: false,
      }
    );
    if (newName && newName !== set.name) {
      await quickActionStore.renameQuickActionSet(set.id, newName, original);
      customMessage.success("已重命名");
    }
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      customMessage.error(
        error instanceof Error ? error.message : "快捷操作保存失败"
      );
  }
};

const handleDuplicate = async () => {
  if (!selectedSetId.value) return;
  try {
    const newId = await quickActionStore.duplicateQuickActionSet(
      selectedSetId.value
    );
    if (newId) {
      selectedSetId.value = newId;
      customMessage.success("已克隆快捷操作组");
    }
  } catch (error) {
    customMessage.error("克隆失败");
  }
};

const handleDelete = async () => {
  if (!selectedSetId.value) return;
  try {
    const id = selectedSetId.value;
    await quickActionStore.deleteQuickActionSet(id);
    customMessage.success("组已删除");
    selectedSetId.value =
      quickActionStore.quickActionSets.length > 0
        ? quickActionStore.quickActionSets[0].id
        : null;
  } catch (error) {
    customMessage.error("删除失败");
  }
};

const handleExport = async () => {
  if (!selectedSetId.value) return;
  await exportQuickActionSet(selectedSetId.value);
};

const toggleSelectionMode = () => {
  isSelectionMode.value = !isSelectionMode.value;
  selectedIds.value.clear();
  if (
    !isSelectionMode.value &&
    quickActionStore.quickActionSets.length > 0 &&
    !selectedSetId.value
  ) {
    selectedSetId.value = quickActionStore.quickActionSets[0].id;
  }
};

const toggleSelection = (id: string) => {
  if (selectedIds.value.has(id)) {
    selectedIds.value.delete(id);
  } else {
    selectedIds.value.add(id);
  }
};

const handleSelectAll = (val: any) => {
  if (val) {
    quickActionStore.quickActionSets.forEach((s) =>
      selectedIds.value.add(s.id)
    );
  } else {
    selectedIds.value.clear();
  }
};

const handleBatchDelete = async () => {
  if (selectedIds.value.size === 0) return;
  try {
    const idsToDelete = Array.from(selectedIds.value);
    const targets = (
      await Promise.all(
        idsToDelete.map((id) => quickActionStore.getQuickActionSet(id))
      )
    ).filter((set): set is NonNullable<typeof set> => !!set);
    await ElMessageBox.confirm(
      `确定要删除选中的 ${idsToDelete.length} 个快捷操作组吗？此操作不可恢复。`,
      "批量删除",
      {
        confirmButtonText: "删除",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );

    await quickActionStore.deleteQuickActionSets(idsToDelete, targets);

    selectedIds.value.clear();
    customMessage.success("批量删除成功");

    if (selectedSetId.value && idsToDelete.includes(selectedSetId.value)) {
      selectedSetId.value =
        quickActionStore.quickActionSets.length > 0
          ? quickActionStore.quickActionSets[0].id
          : null;
    }
  } catch (error) {
    // 取消
  }
};

const handleBatchExport = async () => {
  if (selectedIds.value.size === 0) return;
  const ids = Array.from(selectedIds.value);
  await exportQuickActionSetsBatch(ids);
  isSelectionMode.value = false;
  selectedIds.value.clear();
};
</script>

<template>
  <div
    class="quick-action-full-manager"
    ref="containerRef"
    :class="{ 'is-narrow': !isWide }"
  >
    <div class="manager-header" :class="{ 'selection-mode': isSelectionMode }">
      <template v-if="!isSelectionMode">
        <div v-if="!isWide" class="selector-section">
          <el-select
            v-model="selectedSetId"
            placeholder="切换快捷操作组..."
            class="qa-selector"
            filterable
          >
            <template #prefix>
              <el-icon><Zap /></el-icon>
            </template>
            <el-option
              v-for="set in quickActionStore.quickActionSets"
              :key="set.id"
              :label="set.name"
              :value="set.id"
            />
          </el-select>
        </div>
        <div v-else class="header-title">
          <Zap :size="20" />
          <span>快捷操作管理</span>
        </div>

        <div class="actions-section">
          <el-button-group>
            <el-button :icon="CheckSquare" @click="toggleSelectionMode"
              >批量管理</el-button
            >
            <el-button :icon="Plus" @click="handleCreate">新建组</el-button>
            <el-button :icon="Upload" @click="handleImport">导入</el-button>
            <el-button
              :icon="Download"
              :disabled="!selectedSetId"
              @click="handleExport"
              >导出</el-button
            >
          </el-button-group>
        </div>
      </template>

      <template v-else>
        <div class="batch-bar">
          <div class="batch-info">
            <el-checkbox
              :model-value="allSelected"
              :indeterminate="isIndeterminate"
              @change="handleSelectAll"
            >
              全选
            </el-checkbox>
            <span class="count">已选 {{ selectedIds.size }} 项</span>
          </div>
          <div class="batch-ops">
            <el-button
              :icon="Download"
              :disabled="selectedIds.size === 0"
              @click="handleBatchExport"
              >导出</el-button
            >
            <el-button
              :icon="Trash2"
              type="danger"
              plain
              :disabled="selectedIds.size === 0"
              @click="handleBatchDelete"
              >删除</el-button
            >
            <el-button :icon="X" @click="toggleSelectionMode">退出</el-button>
          </div>
        </div>
      </template>
    </div>

    <el-alert
      v-if="quickActionStore.error"
      :title="quickActionStore.error"
      type="error"
      :closable="false"
      show-icon
    />
    <div class="manager-content">
      <aside v-if="isWide" class="qa-list-sidebar">
        <div class="sidebar-top">
          <span class="title">快捷操作库</span>
        </div>

        <div class="qa-items custom-scrollbar">
          <div
            v-for="set in quickActionStore.quickActionSets"
            :key="set.id"
            class="qa-item"
            :class="{
              active: !isSelectionMode && selectedSetId === set.id,
              'is-selecting': isSelectionMode,
            }"
            @click="
              isSelectionMode
                ? toggleSelection(set.id)
                : (selectedSetId = set.id)
            "
          >
            <div class="qa-item-icon" v-if="!isSelectionMode">
              <FileJson :size="18" />
            </div>
            <div class="qa-checkbox" v-else>
              <el-checkbox
                :model-value="selectedIds.has(set.id)"
                @change="toggleSelection(set.id)"
                @click.stop
              />
            </div>

            <div class="qa-item-info">
              <div class="qa-name">{{ set.name }}</div>
              <div class="qa-meta">{{ set.actionCount }} 个操作</div>
            </div>
            <ChevronRight v-if="!isSelectionMode" class="arrow" :size="16" />
          </div>

          <div
            v-if="quickActionStore.quickActionSets.length === 0"
            class="empty-state"
          >
            <el-button type="primary" link @click="handleCreate"
              >新建第一个快捷操作组</el-button
            >
          </div>
        </div>

        <div class="sidebar-footer" v-if="!isSelectionMode && selectedSetId">
          <el-button-group class="full-width">
            <el-button :icon="Pencil" @click="handleRename" title="重命名" />
            <el-button :icon="Copy" @click="handleDuplicate" title="克隆" />
            <el-button :icon="Download" @click="handleExport" title="导出" />
            <el-popconfirm title="确定删除？" @confirm="handleDelete">
              <template #reference>
                <el-button :icon="Trash2" type="danger" plain title="删除" />
              </template>
            </el-popconfirm>
          </el-button-group>
        </div>
      </aside>

      <div
        v-if="!isWide && isSelectionMode"
        class="narrow-selection-list custom-scrollbar"
      >
        <div
          v-for="set in quickActionStore.quickActionSets"
          :key="set.id"
          class="qa-item"
          @click="toggleSelection(set.id)"
        >
          <div class="qa-checkbox">
            <el-checkbox
              :model-value="selectedIds.has(set.id)"
              @change="toggleSelection(set.id)"
              @click.stop
            />
          </div>
          <div class="qa-item-info">
            <div class="qa-name">{{ set.name }}</div>
            <div class="qa-meta">{{ set.actionCount }} 个操作</div>
          </div>
        </div>
      </div>

      <main v-if="!isSelectionMode || isWide" class="manager-main">
        <DropZone
          v-if="!selectedSetId"
          clickable
          click-zone
          emit-files
          @drop="handleFilesDrop"
          @files-dropped="handleDroppedFiles"
          :accept="['.json']"
          placeholder="拖拽或点击导入快捷操作 JSON 文件"
          class="empty-drop-zone"
        >
          <el-empty description="请选择或导入一个快捷操作组">
            <el-button type="primary" :icon="Upload">立即导入</el-button>
            <el-button :icon="Plus" @click.stop="handleCreate"
              >新建组</el-button
            >
          </el-empty>
        </DropZone>
        <QuickActionDetail
          v-else
          :id="selectedSetId"
          :key="selectedSetId"
          class="detail-view"
        />
      </main>
    </div>
  </div>
</template>

<style scoped>
.quick-action-full-manager {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 500px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
  overflow: hidden;
  border: var(--border-width) solid var(--border-color);
  box-sizing: border-box;
}

.manager-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background-color: var(--sidebar-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
  gap: 16px;
}

.manager-header.selection-mode {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 90%
  );
}

.header-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 16px;
}

.batch-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  gap: 16px;
}

.batch-info {
  display: flex;
  align-items: center;
  gap: 16px;
}

.batch-info .count {
  color: var(--el-text-color-secondary);
  font-size: 14px;
}

.batch-ops {
  display: flex;
  gap: 8px;
}

.manager-content {
  flex: 1;
  display: flex;
  overflow: hidden;
  min-height: 0;
}

.qa-list-sidebar {
  width: 240px;
  flex-shrink: 0;
  border-right: var(--border-width) solid var(--border-color);
  background-color: var(--sidebar-bg);
  display: flex;
  flex-direction: column;
}

.sidebar-top {
  padding: 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: var(--border-width) solid var(--border-color);
}

.sidebar-top .title {
  font-weight: 600;
  font-size: 14px;
}

.qa-items {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.qa-item {
  display: flex;
  align-items: center;
  padding: 10px 12px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s;
  margin-bottom: 4px;
  gap: 12px;
}

.qa-item:hover {
  background-color: var(--el-fill-color-light);
}

.qa-item.active {
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  color: var(--el-color-primary);
}

.qa-item.active .qa-item-icon {
  color: var(--el-color-primary);
}

.qa-item-icon {
  color: var(--el-text-color-secondary);
}

.qa-checkbox {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
}

.qa-item-info {
  flex: 1;
  min-width: 0;
}

.qa-name {
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.qa-meta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}

.arrow {
  opacity: 0;
  transition: opacity 0.2s;
}

.qa-item:hover .arrow,
.qa-item.active .arrow {
  opacity: 1;
}

.sidebar-footer {
  padding: 12px;
  border-top: var(--border-width) solid var(--border-color);
}

.full-width {
  width: 100%;
  display: flex;
}

.full-width :deep(.el-button) {
  flex: 1;
}

.manager-main {
  flex: 1;
  min-width: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}

.selector-section {
  flex: 1;
  max-width: 400px;
}

.qa-selector {
  width: 100%;
}

.empty-drop-zone {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.detail-view {
  flex: 1;
  height: 100%;
}

.empty-state {
  padding: 20px;
  text-align: center;
}

.narrow-selection-list {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
}

.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 2px;
}
</style>
