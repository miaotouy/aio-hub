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
import { computed, ref, onMounted, onUnmounted } from "vue";
import {
  Trash2,
  Plus,
  Search,
  LayoutGrid,
  List,
  RefreshCw,
  Settings,
  ChevronLeft,
} from "lucide-vue-next";
import { useCanvasStore } from "./stores/canvasStore";
import { listen } from "@/platform/native/events";
import type { CanvasProjectRecovery } from "@/shared/canvas/projects";
import { reportCanvasError } from "@/tools/web-canvas/utils/reportError";
import CanvasProjectList from "./components/workbench/CanvasProjectList.vue";
import CreateCanvasDialog from "./components/workbench/CreateCanvasDialog.vue";
import CanvasEditorPanel from "./components/workbench/CanvasEditorPanel.vue";
import CanvasSettings from "./components/CanvasSettings.vue";
import { customMessage } from "@/utils/customMessage";
import { useCanvasWindowManager } from "./composables/useCanvasWindowManager";
import { useCanvasSync } from "./composables/useCanvasSync";

const store = useCanvasStore();
const windowManager = useCanvasWindowManager();
useCanvasSync();

// --- 状态 ---
const viewMode = ref<"grid" | "list">("grid");
const searchQuery = ref("");
const isCreateDialogVisible = ref(false);
const isSettingsVisible = ref(false);

let stopProjectsWatch: (() => void) | undefined;
let disposed = false;
onUnmounted(() => {
  disposed = true;
  stopProjectsWatch?.();
});
// --- 生命周期 ---
onMounted(async () => {
  try {
    const stop = await listen("canvas-files://changed", () => {
      void store
        .loadCanvasList()
        .catch((error) => reportCanvasError(error, "刷新画布项目失败"));
    });
    if (disposed) {
      stop();
      return;
    }
    stopProjectsWatch = stop;
  } catch (error) {
    reportCanvasError(error, "项目状态监听失败，可手动扫描刷新");
  }
  try {
    await store.loadCanvasList();
  } catch (error) {
    reportCanvasError(error, "加载画布项目失败");
  }
});

// --- 操作 ---
const handleOpenCanvas = async (id: string) => {
  try {
    await store.openCanvas(id);
  } catch (error) {
    reportCanvasError(error, "打开画布失败");
  }
};

const handleDeleteCanvas = async (id: string) => {
  try {
    if (await store.deleteCanvas(id)) customMessage.success("画布已移到回收站");
  } catch (error) {
    reportCanvasError(error, "删除画布失败");
  }
};

const handleOpenVSCode = async (id: string) => {
  await store.openInVSCode(id);
};

const handlePreviewCanvas = async (id: string) => {
  const canvas = store.canvasList.find((c) => c.metadata.id === id);
  if (canvas) {
    await windowManager.openPreviewWindow(
      id,
      `画布预览 - ${canvas.metadata.name}`
    );
  }
};

const handleCanvasCreated = (_metadata: any) => {
  // 创建成功后自动打开（Store 中已处理）
};

const handleRepairProject = async (
  id: string,
  action: "remove_index" | "reindex" | "restore_metadata"
) => {
  try {
    if (await store.repairProject(id, action))
      customMessage.success("项目修复成功");
  } catch (error) {
    reportCanvasError(error, "修复项目失败");
  }
};

const handleDeepScan = async () => {
  try {
    await store.performHealthCheck();
    customMessage.success("扫描完成");
  } catch (error) {
    reportCanvasError(error, "扫描画布项目失败");
  }
};
const handleRestoreProject = async (recovery: CanvasProjectRecovery) => {
  try {
    if (await store.restoreProject(recovery))
      customMessage.success("画布已恢复");
  } catch (error) {
    reportCanvasError(error, "恢复画布失败");
  }
};
const handleInspectRecovery = async (recovery: CanvasProjectRecovery) => {
  try {
    await store.inspectRecovery(recovery);
  } catch (error) {
    reportCanvasError(error, "查看恢复文件失败");
  }
};
const recoveryGroups = computed(() => {
  const records = store.projectCatalog?.recovery ?? [];
  return [
    {
      title: "已删除的画布",
      items: records.filter((r) => r.status === "deleted"),
    },
    {
      title: "其他恢复记录",
      items: records.filter((r) => r.status !== "deleted"),
    },
  ];
});
const clearingTrash = ref(false);
async function handleEmptyTrash() {
  if (clearingTrash.value) return;
  clearingTrash.value = true;
  try {
    const removed = await store.emptyTrash();
    if (removed) customMessage.success(`已永久删除 ${removed} 个画布`);
  } catch (error) {
    reportCanvasError(error, "清空回收站失败");
  } finally {
    clearingTrash.value = false;
  }
}
const handleRebuildIndex = async () => {
  try {
    if (await store.rebuildIndex()) customMessage.success("项目索引已重建");
  } catch (error) {
    reportCanvasError(error, "重建索引失败");
  }
};
</script>

<template>
  <div class="canvas-workbench">
    <!-- 编辑视图 -->
    <template v-if="store.activeCanvasId">
      <CanvasEditorPanel
        :canvas-id="store.activeCanvasId"
        @back="store.activeCanvasId = null"
      />
    </template>

    <!-- 项目大厅 -->
    <template v-else>
      <header class="workbench-header">
        <div class="header-left">
          <template v-if="isSettingsVisible">
            <el-button :icon="ChevronLeft" @click="isSettingsVisible = false">
              返回项目
            </el-button>
          </template>
          <template v-else>
            <el-button
              type="primary"
              :icon="Plus"
              @click="isCreateDialogVisible = true"
            >
              新建画布
            </el-button>
            <el-tooltip
              content="深度扫描磁盘项目"
              placement="top"
              :show-after="500"
            >
              <el-button :icon="RefreshCw" circle @click="handleDeepScan" />
            </el-tooltip>
          </template>
        </div>

        <div class="header-center">
          <el-input
            v-model="searchQuery"
            placeholder="搜索画布项目..."
            clearable
            class="search-input"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
        </div>

        <div class="header-right">
          <el-radio-group v-model="viewMode" size="small">
            <el-radio-button value="grid">
              <el-icon><LayoutGrid :size="14" /></el-icon>
            </el-radio-button>
            <el-radio-button value="list">
              <el-icon><List :size="14" /></el-icon>
            </el-radio-button>
          </el-radio-group>
          <el-divider direction="vertical" />
          <el-popover
            trigger="click"
            placement="bottom-end"
            width="min(380px, 88vw)"
          >
            <template #reference>
              <el-button
                :icon="Trash2"
                circle
                aria-label="画布回收站"
                title="画布回收站"
              />
            </template>
            <div class="recovery-heading">
              <strong>回收站</strong>
              <el-button
                size="small"
                type="danger"
                plain
                :disabled="!recoveryGroups[0].items.length || clearingTrash"
                @click="handleEmptyTrash"
                >清空回收站</el-button
              >
            </div>
            <div class="recovery-list">
              <p
                v-if="!store.projectCatalog?.recovery.length"
                class="recovery-empty"
              >
                暂无恢复记录
              </p>
              <template v-for="group in recoveryGroups" :key="group.title">
                <section v-if="group.items.length">
                  <h4>{{ group.title }} · {{ group.items.length }}</h4>
                  <div
                    v-for="item in group.items"
                    :key="item.operationId"
                    class="project-recovery-row"
                  >
                    <strong>{{ item.name }}</strong>
                    <p>{{ item.message }}</p>
                    <div class="recovery-actions">
                      <el-button
                        v-if="item.canInspect"
                        link
                        @click="handleInspectRecovery(item)"
                        >查看保留文件</el-button
                      >
                      <el-button
                        v-if="item.canRestore"
                        size="small"
                        @click="handleRestoreProject(item)"
                        >恢复项目</el-button
                      >
                    </div>
                  </div>
                </section>
              </template>
            </div>
          </el-popover>
          <el-tooltip content="画布设置" placement="top" :show-after="500">
            <el-button
              :icon="Settings"
              circle
              @click="isSettingsVisible = !isSettingsVisible"
              :type="isSettingsVisible ? 'primary' : ''"
            />
          </el-tooltip>
        </div>
      </header>

      <div v-if="store.projectCatalog?.issues.length" class="project-notices">
        <el-alert
          v-for="issue in store.projectCatalog?.issues"
          :key="issue"
          :title="issue"
          type="warning"
          :closable="false"
        />
        <el-button
          v-if="store.projectCatalog?.issues.length"
          size="small"
          @click="handleRebuildIndex"
          >重建项目索引</el-button
        >
      </div>
      <main class="workbench-main">
        <CanvasSettings v-if="isSettingsVisible" />
        <CanvasProjectList
          v-else
          :canvases="store.canvasList"
          :view-mode="viewMode"
          :search-query="searchQuery"
          @open="handleOpenCanvas"
          @delete="handleDeleteCanvas"
          @open-vscode="handleOpenVSCode"
          @preview="handlePreviewCanvas"
          @repair="handleRepairProject"
        />
      </main>
    </template>

    <!-- 弹窗 -->
    <CreateCanvasDialog
      v-model="isCreateDialogVisible"
      @created="handleCanvasCreated"
    />
  </div>
</template>

<style scoped lang="scss">
.project-notices {
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  padding: 12px 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 220px;
  overflow: auto;
  border-bottom: var(--border-width) solid var(--border-color);
  color: var(--el-text-color-primary);
}
.recovery-heading,
.recovery-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.recovery-list {
  max-height: min(52vh, 420px);
  overflow-y: auto;
  overflow-wrap: anywhere;
}
.recovery-list h4,
.recovery-empty {
  margin: 12px 0 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.project-recovery-row {
  padding: 10px 0;
  border-top: var(--border-width) solid var(--border-color);
}
.project-recovery-row p {
  margin: 3px 0 6px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.recovery-actions {
  justify-content: flex-end;
}
.canvas-workbench {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  .workbench-header {
    backdrop-filter: blur(var(--ui-blur));
    height: 64px;
    padding: 0 24px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: var(--border-width) solid var(--border-color);
    background-color: var(--card-bg);
    flex-shrink: 0;
  }

  .header-left,
  .header-right {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .header-center {
    flex: 1;
    max-width: 400px;
    margin: 0 24px;
  }

  .search-input :deep(.el-input__wrapper) {
    box-shadow: none;
    border: var(--border-width) solid var(--border-color);

    &.is-focus {
      border-color: var(--el-color-primary);
    }
  }

  .workbench-main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .canvas-editor-placeholder {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;

    .placeholder-content {
      h2 {
        margin-bottom: 12px;
        color: var(--el-text-color-primary);
      }
      p {
        margin-bottom: 24px;
        color: var(--el-text-color-secondary);
      }
    }
  }
}
</style>
