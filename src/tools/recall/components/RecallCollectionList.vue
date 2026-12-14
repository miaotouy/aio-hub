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
import { usePageOverlay } from "@/composables/usePageOverlay";
import { ref, computed, watch } from "vue";
import { useRecallCollectionStore } from "../stores/recallCollectionStore";
import { search as searchRecall } from "../services/api";
import { useRecallCollection } from "../composables/useRecallCollection";
import { useKnowledgeBackup } from "../composables/useKnowledgeBackup";
import KnowledgeBackupDialog from "./KnowledgeBackupDialog.vue";
import { createModuleLogger } from "@/utils/logger";
import {
  Pencil,
  Copy,
  Download,
  Trash2,
  Plus,
  Search,
  MoreVertical,
  Settings2,
  CheckSquare,
  X,
  RefreshCw,
  ArrowUpDown,
  Check,
  Tags,
  Upload,
} from "lucide-vue-next";
import { RecallIcon } from "@aiohub/tool-icons";
import { ElMessageBox } from "element-plus";
import { customMessage } from "@/utils/customMessage";

const emit = defineEmits<{
  (e: "manage", id: string): void;
}>();

const recallStore = useRecallCollectionStore();
const logger = createModuleLogger("recall/RecallCollectionList");
const {
  switchBase,
  createBase,
  updateBaseMeta,
  cloneBase,
  deleteBase,
  updateVectors,
  batchVectorizeTags,
} = useRecallCollection();
const backup = useKnowledgeBackup();
const showCreateDialog = ref(false);
const { visible: pageShowCreateDialog } = usePageOverlay(showCreateDialog);
const searchQuery = ref("");
const contentMatchedRecallIds = ref<Set<string>>(new Set());
const isSearchingContent = ref(false);

const isBatchMode = ref(false);
const selectedIds = ref<Set<string>>(new Set());

const localMatchedBases = computed(() => {
  if (!searchQuery.value.trim()) return [];
  const q = searchQuery.value.toLowerCase();
  return recallStore.sortedBases.filter(
    (b) =>
      b.name.toLowerCase().includes(q) ||
      (b.description || "").toLowerCase().includes(q)
  );
});

const filteredBases = computed(() => {
  if (!searchQuery.value.trim()) return recallStore.sortedBases;

  // 合并本地匹配和内容匹配
  const matchedIds = new Set(localMatchedBases.value.map((b) => b.id));
  contentMatchedRecallIds.value.forEach((id) => matchedIds.add(id));

  return recallStore.sortedBases.filter((b) => matchedIds.has(b.id));
});

// 全局内容搜索防抖
let searchTimer: any = null;
let currentSearchId = 0;
watch(searchQuery, (val) => {
  if (searchTimer) clearTimeout(searchTimer);

  const trimmed = val.trim();
  if (!trimmed) {
    contentMatchedRecallIds.value.clear();
    isSearchingContent.value = false;
    return;
  }

  // 立即进入搜索状态，避免防抖期间显示“无结果”
  isSearchingContent.value = true;
  // 立即清空旧的内容匹配结果，确保 filteredBases 此时只包含本地匹配
  contentMatchedRecallIds.value.clear();

  const searchId = ++currentSearchId;

  searchTimer = setTimeout(async () => {
    try {
      const results = await searchRecall({
        query: trimmed,
        recallIds: recallStore.bases.map((base) => base.id),
        presetId: "algorithmic",
        limit: 100,
      });

      // 如果已经发起了新的搜索，则丢弃本次结果
      if (searchId !== currentSearchId) return;

      const matchedIds = new Set<string>();
      results.forEach((r) => {
        if (r.recallId) matchedIds.add(r.recallId);
      });
      contentMatchedRecallIds.value = matchedIds;
      logger.info("全局内容检索完成", {
        query: trimmed,
        matchedCount: matchedIds.size,
      });
    } catch (error) {
      if (searchId === currentSearchId) {
        logger.error("全局内容检索失败", error, { query: trimmed });
      }
    } finally {
      if (searchId === currentSearchId) {
        isSearchingContent.value = false;
      }
    }
  }, 500);
});

const newBaseForm = ref({
  name: "",
  description: "",
});

const handleCreate = async () => {
  if (!newBaseForm.value.name) return;
  await createBase(newBaseForm.value.name, newBaseForm.value.description);
  showCreateDialog.value = false;
  newBaseForm.value = { name: "", description: "" };
};

const handleSelect = (id: string) => {
  if (isBatchMode.value) {
    const newSelected = new Set(selectedIds.value);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    selectedIds.value = newSelected;
  } else {
    switchBase(id);
  }
};

const toggleBatchMode = () => {
  isBatchMode.value = !isBatchMode.value;
  selectedIds.value.clear();
};

const isAllSelected = computed(() => {
  if (filteredBases.value.length === 0) return false;
  return filteredBases.value.every((b) => selectedIds.value.has(b.id));
});

const toggleSelectAll = () => {
  if (isAllSelected.value) {
    const newSelected = new Set(selectedIds.value);
    filteredBases.value.forEach((b) => newSelected.delete(b.id));
    selectedIds.value = newSelected;
  } else {
    const newSelected = new Set(selectedIds.value);
    filteredBases.value.forEach((b) => newSelected.add(b.id));
    selectedIds.value = newSelected;
  }
};

const handleBatchDelete = async () => {
  if (selectedIds.value.size === 0) return;
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${selectedIds.value.size} 个思绪集吗？此操作不可恢复。`,
      "批量删除确认",
      {
        type: "warning",
        confirmButtonText: "确定删除",
        cancelButtonText: "取消",
        confirmButtonClass: "el-button--danger",
        lockScroll: false,
      }
    );
    for (const id of Array.from(selectedIds.value)) {
      await deleteBase(id);
    }
    isBatchMode.value = false;
  } catch (error) {}
};

const handleBatchUpdateVectors = async () => {
  if (selectedIds.value.size === 0) return;
  await updateVectors(Array.from(selectedIds.value));
  isBatchMode.value = false;
};

const handleBatchVectorizeTags = async () => {
  if (selectedIds.value.size === 0) return;
  await batchVectorizeTags(Array.from(selectedIds.value));
  isBatchMode.value = false;
};

const handleBatchExport = async () => {
  if (selectedIds.value.size === 0) return;
  await backup.exportMany(Array.from(selectedIds.value));
};

const handleManage = (id: string) => {
  switchBase(id);
  emit("manage", id);
};

const handleRename = async (id?: string) => {
  const targetId = id || recallStore.activeBaseId;
  if (!targetId) return;

  const base = recallStore.bases.find((b) => b.id === targetId);
  const currentName = base?.name || "";

  try {
    const { value: newName } = await ElMessageBox.prompt(
      "请输入新的名称",
      "重命名思绪集",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        inputValue: currentName,
        inputPattern: /\S+/,
        inputErrorMessage: "名称不能为空",
        lockScroll: false,
      }
    );

    if (newName && newName !== currentName) {
      await updateBaseMeta(targetId, { name: newName });
      customMessage.success("重命名成功");
    }
  } catch (error) {
    // 用户取消
  }
};

const handleDelete = async (id?: string) => {
  const targetId = id || recallStore.activeBaseId;
  if (!targetId) return;
  try {
    await ElMessageBox.confirm(
      "确定删除该思绪集吗？此操作不可恢复。",
      "删除确认",
      {
        type: "warning",
        confirmButtonText: "确定删除",
        cancelButtonText: "取消",
        confirmButtonClass: "el-button--danger",
        lockScroll: false,
      }
    );
    await deleteBase(targetId);
  } catch (error) {}
};

const handleClone = (id: string) => {
  cloneBase(id);
};

const handleExport = (id: string) => {
  backup.exportSingle(id);
};

const formatTokens = (num: number) => {
  if (num < 1000) return num.toString();
  if (num < 1000000) return (num / 1000).toFixed(1) + "k";
  return (num / 1000000).toFixed(1) + "m";
};
</script>

<template>
  <div class="recall-list-container">
    <!-- 头部区域 -->
    <div class="sidebar-top">
      <div class="header-row" v-if="!isBatchMode">
        <el-input
          v-model="searchQuery"
          placeholder="搜索思绪集..."
          clearable
          size="small"
          class="search-input"
        >
          <template #prefix>
            <el-icon v-if="isSearchingContent" class="is-loading">
              <RefreshCw :size="14" />
            </el-icon>
            <Search v-else :size="14" />
          </template>
        </el-input>

        <div class="toolbar-group">
          <el-dropdown trigger="click" size="small">
            <div>
              <el-tooltip content="排序方式" placement="top" :show-after="500">
                <el-button size="small" circle>
                  <template #icon><ArrowUpDown :size="14" /></template>
                </el-button>
              </el-tooltip>
            </div>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="item in [
                    { label: '名称', value: 'name' },
                    { label: '更新时间', value: 'updatedAt' },
                    { label: '条目数', value: 'entryCount' },
                  ]"
                  :key="item.value"
                  @click="recallStore.baseSort.field = item.value as any"
                >
                  <div class="sort-menu-item">
                    <span>{{ item.label }}</span>
                    <Check
                      v-if="recallStore.baseSort.field === item.value"
                      :size="14"
                    />
                  </div>
                </el-dropdown-item>
                <el-dropdown-item
                  divided
                  @click="recallStore.baseSort.order = 'asc'"
                >
                  <div class="sort-menu-item">
                    <span>升序</span>
                    <Check
                      v-if="recallStore.baseSort.order === 'asc'"
                      :size="14"
                    />
                  </div>
                </el-dropdown-item>
                <el-dropdown-item @click="recallStore.baseSort.order = 'desc'">
                  <div class="sort-menu-item">
                    <span>降序</span>
                    <Check
                      v-if="recallStore.baseSort.order === 'desc'"
                      :size="14"
                    />
                  </div>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>

        <div class="toolbar-group">
          <el-tooltip
            content="导入思绪集备份"
            placement="top"
            :show-after="500"
          >
            <el-button size="small" circle @click="backup.importBackups">
              <template #icon><Upload :size="14" /></template>
            </el-button>
          </el-tooltip>
          <el-tooltip content="批量管理" placement="top" :show-after="500">
            <el-button size="small" circle @click="toggleBatchMode">
              <template #icon><CheckSquare :size="14" /></template>
            </el-button>
          </el-tooltip>
          <el-tooltip content="创建思绪集" placement="top" :show-after="500">
            <el-button
              type="primary"
              circle
              size="small"
              data-testid="recall-create-collection"
              @click="showCreateDialog = true"
            >
              <template #icon><Plus :size="14" /></template>
            </el-button>
          </el-tooltip>
        </div>
      </div>

      <!-- 批量管理头部 -->
      <div class="header-row batch-header" v-else>
        <div class="batch-info">
          <el-tooltip
            :content="isAllSelected ? '取消全选' : '全选'"
            placement="top"
            :show-after="500"
          >
            <div class="batch-select-all-btn" @click="toggleSelectAll">
              <CheckSquare :size="14" class="batch-icon" />
            </div>
          </el-tooltip>
          <span class="batch-count">已选 {{ selectedIds.size }}</span>
        </div>
        <div class="batch-actions">
          <el-tooltip content="导出选中思绪集" :show-after="500">
            <el-button
              size="small"
              circle
              plain
              @click="handleBatchExport"
              :disabled="selectedIds.size === 0"
            >
              <Download :size="14" />
            </el-button>
          </el-tooltip>
          <el-tooltip content="批量向量化标签 (仅同步标签池)" :show-after="500">
            <el-button
              size="small"
              circle
              type="success"
              plain
              @click="handleBatchVectorizeTags"
              :disabled="selectedIds.size === 0"
            >
              <Tags :size="14" />
            </el-button>
          </el-tooltip>
          <el-tooltip content="批量同步条目向量 (全文)" :show-after="500">
            <el-button
              size="small"
              circle
              type="primary"
              plain
              @click="handleBatchUpdateVectors"
              :disabled="selectedIds.size === 0"
            >
              <RefreshCw :size="14" />
            </el-button>
          </el-tooltip>
          <el-tooltip content="批量删除" :show-after="500">
            <el-button
              size="small"
              circle
              type="danger"
              plain
              @click="handleBatchDelete"
              :disabled="selectedIds.size === 0"
            >
              <Trash2 :size="14" />
            </el-button>
          </el-tooltip>
          <el-button size="small" circle @click="toggleBatchMode">
            <X :size="14" />
          </el-button>
        </div>
      </div>
    </div>

    <!-- 列表区域 -->
    <div class="list-content custom-scrollbar">
      <div
        v-for="base in filteredBases"
        :key="base.id"
        class="recall-item"
        data-testid="recall-collection-row"
        :data-recall-id="base.id"
        :class="{
          active: !isBatchMode && recallStore.activeBaseId === base.id,
          'is-selecting': isBatchMode,
        }"
        @click="handleSelect(base.id)"
      >
        <!-- 基本信息 -->
        <div class="info">
          <div class="name-row">
            <!-- 选择模式下的勾选框 -->
            <el-checkbox
              v-if="isBatchMode"
              :model-value="selectedIds.has(base.id)"
              class="recall-checkbox"
              pointer-events-none
            />
            <RecallIcon :size="16" class="recall-icon" v-else />
            <div class="name">{{ base.name }}</div>
          </div>
          <div class="description" v-if="base.description">
            {{ base.description }}
          </div>
          <div class="meta">
            {{ base.entryCount }} 条目
            <template v-if="base.totalTokens">
              · {{ formatTokens(base.totalTokens) }} Tokens
            </template>
          </div>
        </div>

        <!-- 条目操作菜单 -->
        <div class="item-actions" v-if="!isBatchMode" @click.stop>
          <el-dropdown
            :persistent="false"
            trigger="click"
            placement="bottom-end"
          >
            <div class="more-btn">
              <MoreVertical :size="14" />
            </div>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item @click="handleManage(base.id)">
                  <Settings2 :size="14" class="menu-icon" /> 管理与统计
                </el-dropdown-item>
                <el-dropdown-item @click="handleRename(base.id)" divided>
                  <Pencil :size="14" class="menu-icon" /> 重命名
                </el-dropdown-item>
                <el-dropdown-item @click="handleClone(base.id)">
                  <Copy :size="14" class="menu-icon" /> 克隆
                </el-dropdown-item>
                <el-dropdown-item @click="handleExport(base.id)">
                  <Download :size="14" class="menu-icon" /> 导出备份
                </el-dropdown-item>
                <el-dropdown-item
                  divided
                  @click="handleDelete(base.id)"
                  style="color: var(--el-color-danger)"
                >
                  <Trash2 :size="14" class="menu-icon" /> 删除
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <!-- 空状态 -->
      <div v-if="filteredBases.length === 0" class="empty-state">
        <template v-if="searchQuery">
          <div class="empty-text" v-if="isSearchingContent">
            <el-icon
              class="is-loading"
              style="margin-bottom: 8px; font-size: 20px"
            >
              <RefreshCw />
            </el-icon>
            <div>正在深度检索内容...</div>
          </div>
          <div class="empty-text" v-else>未找到相关思绪集</div>
        </template>
        <template v-else>
          <el-button type="primary" link @click="showCreateDialog = true">
            创建第一个思绪集
          </el-button>
        </template>
      </div>
    </div>

    <!-- 创建对话框 -->
    <el-dialog
      v-model="pageShowCreateDialog"
      title="创建思绪集"
      width="400px"
      append-to-body
    >
      <el-form label-position="top">
        <el-form-item label="名称">
          <el-input v-model="newBaseForm.name" placeholder="请输入思绪集名称" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input
            v-model="newBaseForm.description"
            type="textarea"
            placeholder="可选描述"
            :rows="3"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreateDialog = false">取消</el-button>
        <el-button
          type="primary"
          @click="handleCreate"
          :disabled="!newBaseForm.name"
        >
          创建
        </el-button>
      </template>
    </el-dialog>

    <KnowledgeBackupDialog
      v-model="backup.dialogVisible.value"
      :running="backup.running.value"
      :operation="backup.operation.value"
      :current="backup.current.value"
      :total="backup.total.value"
      :failed="backup.failed.value"
      :current-name="backup.currentName.value"
      :progress="backup.progress.value"
      :cancel-requested="backup.cancelRequested.value"
      :items="backup.items.value"
      @cancel="backup.requestCancel"
    />
  </div>
</template>

<style scoped>
.recall-list-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  background-color: transparent;
}

/* 头部样式 */
.sidebar-top {
  padding: 8px 12px;
  background-color: transparent;
}

.header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 4px;
  height: 32px;
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.header-row :deep(.el-button) {
  margin-left: 0 !important;
}

.batch-header {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 90%
  );
  margin: -4px;
  padding: 4px 12px;
  border-radius: 6px;
}

.batch-info {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-color-primary);
  font-weight: 600;
  font-size: 13px;
}

.batch-select-all-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  margin: -4px;
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s;
  color: var(--el-color-primary);
}

.batch-select-all-btn:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 80%
  );
}

.batch-icon {
  transition: transform 0.2s;
}

.batch-select-all-btn:active .batch-icon {
  transform: scale(0.9);
}

.batch-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.batch-actions :deep(.el-button) {
  margin-left: 0 !important;
}

.search-input {
  flex: 1;
}

.search-input :deep(.el-input__wrapper) {
  background-color: var(--input-bg);
  box-shadow: none;
  border: var(--border-width) solid var(--border-color);
  transition: all 0.2s;
  padding: 0 8px;
}

.search-input :deep(.el-input__wrapper.is-focus) {
  border-color: var(--el-color-primary);
  background-color: var(--el-bg-color);
  box-shadow: 0 0 0 1px var(--el-color-primary) inset;
}

/* 列表样式 */
.list-content {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.recall-item {
  display: flex;
  align-items: flex-start;
  padding: 12px 14px;
  border-radius: 10px;
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  margin-bottom: 4px;
  gap: 10px;
  position: relative;
  border: 1px solid transparent;
}

.recall-item:hover {
  background-color: var(--el-fill-color-light);
}

.recall-item.active {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 90%
  );
}

.recall-item.active::before {
  content: "";
  position: absolute;
  inset-inline-start: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 22px;
  max-height: 50%;
  border-radius: 99px;
  background: var(--primary-color);
  pointer-events: none;
}

.recall-item.active .name,
.recall-item.active .recall-icon {
  color: var(--el-color-primary);
  font-weight: 600;
}

.recall-item.is-selecting {
  border-color: transparent;
}

.recall-item.is-selecting:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 95%
  );
  border-color: rgba(var(--el-color-primary-rgb), 0.2);
}

.recall-item.is-selecting.active {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary),
    transparent 90%
  );
  border-color: rgba(var(--el-color-primary-rgb), 0.3);
}

.info {
  flex: 1;
  min-width: 0;
}

.name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.recall-icon {
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
}

.recall-checkbox {
  margin-right: 0;
  height: 20px;
  display: flex;
  align-items: center;
  pointer-events: none; /* 让点击事件穿透到父级 recall-item */
}

.name {
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--el-text-color-primary);
  flex: 1;
}

.description {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.8;
}

.meta {
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  margin-top: 4px;
}

/* 操作按钮 */
.item-actions {
  opacity: 1;
  display: flex;
  align-items: center;
}

.more-btn {
  padding: 6px;
  border-radius: 6px;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;
}

.more-btn:hover {
  background-color: var(--el-fill-color);
  color: var(--el-color-primary);
}

.menu-icon {
  margin-right: 8px;
}

.sort-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100px;
  gap: 8px;
}

/* 空状态 */
.empty-state {
  padding: 40px 20px;
  text-align: center;
}

.empty-text {
  font-size: 13px;
  color: var(--el-text-color-placeholder);
}

/* 滚动条 */
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 2px;
}
</style>
