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
import { computed, ref, onMounted, onUnmounted, watch } from "vue";
import {
  Library,
  AppWindow,
  CodeXml,
  Eye,
  X,
  ExternalLink,
  RotateCw,
  Columns2,
  Trash2,
  Plus,
  Search,
  LayoutGrid,
  List,
  RefreshCw,
  Settings,
  ChevronLeft,
} from "lucide-vue-next";
import { useCanvasTabStrip } from "./composables/useCanvasTabStrip";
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
      fileChange.value++;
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
interface CanvasTab {
  id: string;
  code: boolean;
  draft?: string;
}
const tabs = ref<CanvasTab[]>([]);
const panels = ref<InstanceType<typeof CanvasEditorPanel>[]>([]);
const { strip, scrollTabs } = useCanvasTabStrip(() => store.activeCanvasId);
const fileChange = ref(0);
const active = computed(() =>
  tabs.value.find((t) => t.id === store.activeCanvasId)
);
const panel = (id: string) => panels.value.find((p) => p.canvasId === id);
const names = computed(
  () =>
    new Map(
      store.canvasList.map((item) => [item.metadata.id, item.metadata.name])
    )
);
let openInCode: string | undefined;

// 也接收新建画布及其他窗口发来的打开请求。
watch(
  () => store.activeCanvasId,
  (id) => {
    if (!id) return;
    if (!active.value) tabs.value.push({ id, code: openInCode === id });
  },
  { immediate: true, flush: "sync" }
);
watch(
  () => store.projectCatalog,
  (catalog) => {
    if (!catalog) return;
    const available = new Set(
      catalog.projects
        .filter((item) => item.health !== "missing")
        .map((item) => item.metadata.id)
    );
    tabs.value = tabs.value.filter((t) => available.has(t.id));
  }
);

let navigation = 0;
async function selectTab(id: string | null, code?: boolean) {
  const ticket = ++navigation;
  const current = active.value;
  if (
    current &&
    current.id === id &&
    (code === undefined || current.code === code)
  )
    return;
  if (current && (await panel(current.id)?.flushPendingWrite()) === false)
    return;
  if (ticket !== navigation || current !== active.value) return;
  const tab = tabs.value.find((t) => t.id === id);
  openInCode = code && id ? id : undefined;
  try {
    if (tab && code !== undefined) tab.code = code;
    if (id && !tab) await store.openCanvas(id);
    else if (id !== store.activeCanvasId || !id) await store.activateCanvas(id);
  } catch (error) {
    reportCanvasError(error, "打开画布失败");
  } finally {
    if (ticket === navigation) openInCode = undefined;
  }
}
async function closeTab(tab: CanvasTab) {
  if ((await panel(tab.id)?.flushPendingWrite()) === false) return;
  const index = tabs.value.indexOf(tab);
  if (index < 0) return;
  if (tab === active.value) {
    ++navigation;
    const next = tabs.value[index + 1] ?? tabs.value[index - 1];
    void store
      .activateCanvas(next?.id ?? null)
      .catch((error) => reportCanvasError(error, "更新画布状态失败"));
  }
  tabs.value = tabs.value.filter((t) => t !== tab);
}
const handleDeleteCanvas = async (id: string) => {
  try {
    if ((await panel(id)?.flushPendingWrite()) === false) return;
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
    if ((await panel(id)?.flushPendingWrite()) === false) return;
    await windowManager.openPreviewWindow(
      id,
      `画布预览 - ${canvas.metadata.name}`
    );
  }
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
    <nav class="canvas-navigation" aria-label="画布标签页">
      <button
        class="library-tab"
        :aria-pressed="!active"
        @click="selectTab(null)"
      >
        <Library :size="16" />画布库
      </button>
      <div class="tab-strip" ref="strip" @wheel="scrollTabs">
        <div
          v-for="tab in tabs"
          :key="tab.id"
          class="project-tab"
          :class="{ selected: tab === active }"
          @mousedown.middle.prevent
          @auxclick.middle="closeTab(tab)"
        >
          <button
            class="tab-name"
            :title="names.get(tab.id)"
            :aria-pressed="tab === active"
            @click="selectTab(tab.id)"
          >
            <CodeXml v-if="tab.code" :size="15" /><AppWindow
              v-else
              :size="15"
            />
            <span>{{ names.get(tab.id) || "画布" }}</span>
          </button>
          <button
            class="tab-close"
            :aria-label="`关闭 ${names.get(tab.id)}`"
            title="关闭标签页"
            @click="closeTab(tab)"
          >
            <X :size="14" />
          </button>
        </div>
      </div>
      <div class="canvas-actions" v-if="active">
        <button
          v-if="active.draft"
          class="review"
          @click="panel(active.id)?.openReview()"
          :title="
            active.draft === 'ready' ? '预览改动' : '工作稿编辑中，预览改动'
          "
          aria-label="预览改动"
        >
          <Columns2 :size="15" /><span>{{
            active.draft === "ready" ? "预览改动" : "工作稿编辑中"
          }}</span>
        </button>
        <button
          v-if="!active.code"
          title="刷新预览"
          aria-label="刷新预览"
          @click="panel(active.id)?.reloadPreview()"
        >
          <RotateCw :size="15" />
        </button>
        <div class="mode-switch">
          <button
            :aria-pressed="!active.code"
            aria-label="预览"
            title="预览"
            @click="selectTab(active.id, false)"
          >
            <Eye :size="15" /><span>预览</span>
          </button>
          <button
            :aria-pressed="active.code"
            aria-label="代码"
            title="代码"
            @click="selectTab(active.id, true)"
          >
            <CodeXml :size="16" /><span>代码</span>
          </button>
        </div>
        <button
          title="在独立窗口打开"
          aria-label="在独立窗口打开"
          @click="handlePreviewCanvas(active.id)"
        >
          <ExternalLink :size="15" />
        </button>
      </div>
    </nav>
    <CanvasEditorPanel
      v-for="tab in tabs"
      :key="tab.id"
      ref="panels"
      v-show="tab === active"
      :canvas-id="tab.id"
      :active="tab === active"
      :code="tab.code"
      :file-change="fileChange"
      @draft="tab.draft = $event"
    />
    <div v-show="!active" class="canvas-library">
      <header class="workbench-header">
        <div class="header-left">
          <template v-if="isSettingsVisible">
            <el-button :icon="ChevronLeft" @click="isSettingsVisible = false">
              返回画布库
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
              <el-button
                :icon="RefreshCw"
                aria-label="扫描画布"
                circle
                @click="handleDeepScan"
              />
            </el-tooltip>
          </template>
        </div>

        <div class="header-center">
          <el-input
            v-model="searchQuery"
            placeholder="搜索画布"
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
            <el-radio-button value="grid" aria-label="网格视图">
              <el-icon><LayoutGrid :size="14" /></el-icon>
            </el-radio-button>
            <el-radio-button value="list" aria-label="列表视图">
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
              aria-label="画布设置"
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
          :open-ids="tabs.map((t) => t.id)"
          @open="selectTab"
          @delete="handleDeleteCanvas"
          @open-vscode="handleOpenVSCode"
          @preview="handlePreviewCanvas"
          @repair="handleRepairProject"
        />
      </main>
    </div>

    <!-- 弹窗 -->
    <CreateCanvasDialog v-model="isCreateDialogVisible" />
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
  container-type: inline-size;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  .workbench-header {
    backdrop-filter: blur(var(--ui-blur));
    height: 58px;
    padding: 0 18px;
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
}
.canvas-library {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.canvas-navigation,
.tab-strip,
.project-tab,
.canvas-actions,
.mode-switch {
  display: flex;
  align-items: center;
  min-width: 0;
}
.canvas-navigation {
  flex: none;
  height: 42px;
  padding: 0 8px;
  gap: 6px;
  background: var(--sidebar-bg);
  border-bottom: 1px solid var(--border-color);
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--text-secondary);
    background: transparent;
    border: 0;
    border-radius: 5px;
    padding: 0 8px;
    height: 28px;
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    white-space: nowrap;
    &:hover {
      background: color-mix(in srgb, var(--text-primary) 7%, transparent);
      color: var(--text-primary);
    }
    &[aria-pressed="true"] {
      color: var(--el-color-primary);
    }
  }
  .library-tab {
    flex: none;
    font-weight: 500;
    &[aria-pressed="true"] {
      background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
    }
  }
  .tab-strip {
    flex: 1;
    overflow-x: auto;
    &::-webkit-scrollbar {
      height: 3px;
    }
    &::-webkit-scrollbar-thumb {
      background: var(--border-color);
      border-radius: 2px;
    }
    height: 100%;
    gap: 3px;
  }
  .project-tab {
    flex: 0 1 172px;
    min-width: min(124px, 100%);
    height: 32px;
    padding-right: 4px;
    border-radius: 6px;
    box-sizing: border-box;
    &:hover {
      background: color-mix(in srgb, var(--text-primary) 5%, transparent);
    }
    &.selected {
      background: var(--card-bg);
      box-shadow: inset 0 0 0 1px var(--border-color);
      .tab-name {
        color: var(--text-primary);
      }
      .tab-name svg {
        color: var(--el-color-primary);
      }
    }
    .tab-name {
      flex: 1;
      min-width: 0;
      justify-content: flex-start;
      background: transparent;
      svg {
        flex: none;
      }
      span {
        overflow: hidden;
        text-overflow: ellipsis;
      }
    }
    .tab-close {
      padding: 0;
      width: 22px;
      height: 22px;
      flex: none;
    }
  }
  .canvas-actions {
    flex: none;
    gap: 4px;
    .review {
      color: var(--el-color-primary);
    }
  }
  .mode-switch {
    padding: 2px;
    background: var(--input-bg);
    border-radius: 6px;
    button {
      height: 26px;
      &[aria-pressed="true"] {
        background: color-mix(
          in srgb,
          var(--el-color-primary) 13%,
          transparent
        );
      }
    }
  }
}
@container (max-width: 660px) {
  .canvas-navigation .project-tab {
    min-width: min(112px, 100%);
    .tab-name svg {
      display: none;
    }
  }
  .canvas-navigation .canvas-actions button span {
    display: none;
  }
  .canvas-workbench .workbench-header {
    height: auto;
    flex-wrap: wrap;
    padding: 10px;
    gap: 8px;
    .header-left,
    .header-right {
      gap: 4px;
    }
    .header-center {
      order: 3;
      flex-basis: 100%;
      margin: 0;
      max-width: none;
    }
  }
}
</style>
