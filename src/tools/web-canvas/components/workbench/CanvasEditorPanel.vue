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
import {
  ref,
  shallowReactive,
  computed,
  onMounted,
  onUnmounted,
  watch,
} from "vue";
import {
  ArrowLeft,
  Save,
  X,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  FileCode,
  History,
} from "lucide-vue-next";
import { useCanvasStore } from "../../stores/canvasStore";
import type { CanvasFileNode } from "../../../../shared/canvas/types";
import CanvasFileTree from "../sidebar/CanvasFileTree.vue";
import PendingChangesBar from "../shared/PendingChangesBar.vue";
import CanvasMonacoEditor from "../editor/CanvasMonacoEditor.vue";
import { debounce } from "lodash-es";
import { ElMessageBox } from "element-plus";
import { listen } from "@/platform/native/events";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import type {
  CanvasFileState,
  CanvasFileSnapshot,
} from "@/shared/canvas/files";
import { CanvasFileDraft } from "../../state/fileDraft";
import CanvasDraftReview from "../CanvasDraftReview.vue";
import { canvasDraftClient } from "../../services/canvasDraftClient";
import CanvasCandidateDiff from "../CanvasCandidateDiff.vue";
import { customMessage } from "@/utils/customMessage";
import { useCanvasWindowManager } from "../../composables/useCanvasWindowManager";

const props = defineProps<{
  canvasId: string;
}>();

const emit = defineEmits<{
  (e: "back"): void;
}>();

const store = useCanvasStore();

// --- 状态 ---
const fileTree = ref<CanvasFileNode[]>([]);
const sidebarWidth = ref(240);
const isSidebarVisible = ref(true);
const openTabs = ref<string[]>([]); // 存储文件路径
const activeTab = ref<string | null>(null);
const isFileLoading = ref(false);

// --- 计算属性 ---
const activeCanvas = computed(() => store.activeCanvas);

const EXT_LANGUAGE_MAP: Record<string, string> = {
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".scss": "scss",
  ".sass": "sass",
  ".js": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".json": "json",
  ".md": "markdown",
  ".xml": "xml",
  ".svg": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".py": "python",
  ".vue": "vue",
};

const currentLanguage = computed(() => {
  if (!activeTab.value) return "text";
  const ext = "." + activeTab.value.split(".").pop()?.toLowerCase();
  return EXT_LANGUAGE_MAP[ext] || "text";
});

// Drafts retain the identity and accepted revision of each open file.
const drafts = shallowReactive(new Map<string, CanvasFileDraft>());
const draftKey = (path: string) => props.canvasId + "/" + path;
const activeDraft = computed(() =>
  activeTab.value ? drafts.get(draftKey(activeTab.value)) : undefined
);
const state = ref<CanvasFileState>();
const stateError = ref("");
const reviewOpen = ref(false),
  reviewId = ref("");
let alive = true,
  stateGeneration = 0,
  fileGeneration = 0;
const recovery = ref<CanvasFileState["candidates"][number]>();
const recoveryFile = ref<CanvasFileSnapshot>();
const recoveryOpen = ref(false),
  restoring = ref(false),
  recoveryError = ref("");
let recoveryCommand: { id: string; file: CanvasFileSnapshot } | undefined;
const labels: Record<string, string> = {
  pending: "等待审批",
  denied: "已拒绝",
  cancelled: "已取消",
  conflict: "文件冲突",
  interrupted: "等待恢复",
};
async function loadFileTree() {
  const id = props.canvasId,
    request = ++stateGeneration;
  try {
    const value = await backendCanvasFilesClient.state(id);
    const project = value.draft ? await canvasDraftClient.project(id) : value;
    if (!alive || request !== stateGeneration || id !== props.canvasId) return;
    state.value = value;
    fileTree.value = project.files;
    stateError.value = "";
  } catch (error) {
    if (alive && request === stateGeneration)
      stateError.value =
        error instanceof Error ? error.message : "文件状态读取失败，请重试";
  }
}
async function loadActiveFileContent() {
  const id = props.canvasId,
    path = activeTab.value,
    request = ++fileGeneration;
  if (!path) return;
  isFileLoading.value = true;
  try {
    const file = await backendCanvasFilesClient.read(id, path);
    if (
      !alive ||
      request !== fileGeneration ||
      id !== props.canvasId ||
      path !== activeTab.value
    )
      return;
    const key = draftKey(path),
      existing = drafts.get(key);
    if (existing) existing.observe(file);
    else
      drafts.set(
        key,
        shallowReactive(
          new CanvasFileDraft(file, backendCanvasFilesClient.save)
        )
      );
  } catch (error) {
    if (alive && request === fileGeneration)
      stateError.value =
        error instanceof Error ? error.message : "文件读取失败，请重试";
  } finally {
    if (request === fileGeneration) isFileLoading.value = false;
  }
}
async function saveDraft(draft: CanvasFileDraft) {
  const saved = await draft.save();
  if (saved && alive) {
    try {
      // Refresh after the exact receipt, so notifications observed while saving
      // cannot leave a clean buffer displaying an older accepted version.
      draft.observe(
        await backendCanvasFilesClient.read(
          draft.file.canvasId,
          draft.file.path
        )
      );
      await loadFileTree();
    } catch (error) {
      draft.error =
        error instanceof Error
          ? error.message
          : "保存已确认，最新文件读取失败，请重新加载";
    }
  }
  return saved && !draft.dirty;
}
const debouncedWriteFile = debounce((draft: CanvasFileDraft) => {
  void saveDraft(draft);
}, 500);
async function flushPendingWrite() {
  debouncedWriteFile.cancel();
  const results = await Promise.all(
    [...drafts.values()]
      .filter((draft) => draft.dirty || draft.saving)
      .map((draft) => saveDraft(draft))
  );
  return results.every(Boolean);
}
async function handleSelectFile(path: string) {
  if (path !== activeTab.value && !(await flushPendingWrite())) return;
  if (!openTabs.value.includes(path)) openTabs.value.push(path);
  activeTab.value = path;
}
async function closeTab(path: string) {
  const draft = drafts.get(draftKey(path));
  if (draft && !(await saveDraft(draft))) return;
  openTabs.value = openTabs.value.filter((value) => value !== path);
  if (activeTab.value === path)
    activeTab.value = openTabs.value[openTabs.value.length - 1] ?? null;
}
function handleContentChange(content: string) {
  const draft = activeDraft.value;
  if (!draft) return;
  draft.content = content;
  debouncedWriteFile(draft);
}
async function reloadDraft() {
  const draft = activeDraft.value;
  if (draft?.dirty) {
    try {
      await ElMessageBox.confirm(
        "重新加载会丢弃这个文件的本地草稿，是否继续？",
        "重新加载文件",
        {
          lockScroll: false,
          confirmButtonText: "重新加载",
          cancelButtonText: "保留草稿",
        }
      );
    } catch {
      return;
    }
  }
  if (activeTab.value) drafts.delete(draftKey(activeTab.value));
  await loadActiveFileContent();
}
async function handleBack() {
  if (await flushPendingWrite()) emit("back");
}
async function handleCommit() {
  if (!(await flushPendingWrite())) return;
  if ((await store.commitChanges(props.canvasId)) === null) return;
  customMessage.success("已保存项目版本");
  await loadFileTree();
}
async function handleDiscard() {
  debouncedWriteFile.cancel();
  if ([...drafts.values()].some((draft) => draft.dirty)) {
    customMessage.warning("请先保存草稿，或在文件中确认重新加载");
    return;
  }
  if ((await store.discardChanges(props.canvasId)) === null) return;
  customMessage.info("已丢弃更改");
  await loadFileTree();
  await loadActiveFileContent();
}
function showRecovery(candidate: CanvasFileState["candidates"][number]) {
  recovery.value = candidate;
  recoveryFile.value = undefined;
  recoveryError.value = "";
  recoveryCommand = undefined;
  recoveryOpen.value = true;
}
async function restoreCandidate() {
  if (!recovery.value || !recoveryFile.value || restoring.value) return;
  const candidate = recovery.value;
  restoring.value = true;
  recoveryError.value = "";
  try {
    recoveryCommand ??= { id: crypto.randomUUID(), file: recoveryFile.value };
    await backendCanvasFilesClient.restore(
      candidate.id,
      recoveryCommand.file,
      recoveryCommand.id
    );
    recoveryOpen.value = false;
    await loadFileTree();
    await loadActiveFileContent();
  } catch (error) {
    recoveryError.value =
      error instanceof Error ? error.message : "候选恢复失败，请重试";
  } finally {
    restoring.value = false;
  }
}
const windowManager = useCanvasWindowManager();
function openReview() {
  if (!state.value?.draft) return;
  reviewId.value = state.value.draft.id;
  reviewOpen.value = true;
}
async function handlePreview() {
  await windowManager.openPreviewWindow(
    props.canvasId,
    "Canvas: " + (activeCanvas.value?.metadata.name || "Preview")
  );
}
let stopBackend: (() => void) | undefined;
onMounted(async () => {
  try {
    const unlisten = await listen("canvas-files://changed", () => {
      void loadFileTree();
      void loadActiveFileContent();
    });
    if (!alive) {
      unlisten();
      return;
    }
    stopBackend = unlisten;
  } catch (error) {
    stateError.value =
      error instanceof Error ? error.message : "文件通知连接失败，请刷新重试";
  }
  await loadFileTree();
  const entry = state.value?.metadata.entryFile;
  if (entry && !activeTab.value) await handleSelectFile(entry);
});
watch(activeTab, (value) => {
  void loadActiveFileContent();
  store.activeFile = value;
});
watch(
  () => props.canvasId,
  () => {
    reviewOpen.value = false;
    state.value = undefined;
    fileTree.value = [];
    activeTab.value = null;
    openTabs.value = [];
    void loadFileTree();
  }
);
onUnmounted(() => {
  alive = false;
  ++stateGeneration;
  ++fileGeneration;
  stopBackend?.();
  debouncedWriteFile.cancel();
  void flushPendingWrite();
});
</script>

<template>
  <div class="canvas-editor-panel">
    <!-- 顶部工具栏 -->
    <header class="editor-header">
      <div class="header-left">
        <el-button link :icon="ArrowLeft" @click="handleBack">返回</el-button>
        <div class="divider"></div>
        <div class="canvas-info">
          <FileCode :size="18" class="canvas-icon" />
          <span class="canvas-name">{{ activeCanvas?.metadata.name }}</span>
        </div>
      </div>

      <div class="header-center">
        <!-- Tab 栏 -->
        <div class="tabs-container">
          <div
            v-for="path in openTabs"
            :key="path"
            class="tab-item"
            :class="{ 'is-active': activeTab === path }"
            @click="handleSelectFile(path)"
          >
            <span class="tab-name">{{ path.split("/").pop() }}</span>
            <el-icon class="close-icon" @click.stop="closeTab(path)"
              ><X :size="12"
            /></el-icon>
          </div>
        </div>
      </div>

      <div class="header-right">
        <el-button-group>
          <el-button
            type="primary"
            :icon="Save"
            :disabled="!store.hasPendingChanges"
            @click="handleCommit"
          >
            保存版本
          </el-button>
          <el-button :icon="ExternalLink" @click="handlePreview">
            独立预览
          </el-button>
        </el-button-group>
      </div>
    </header>

    <div class="draft-bar" v-if="state?.draft">
      <strong
        >工作稿 ·
        {{ state.draft.status === "ready" ? "待审查" : "编辑中" }}</strong
      >
      <span>{{ state.draft.paths.length }} 个文件</span>
      <span v-if="state.draft.conflicts.length"
        >{{ state.draft.conflicts.length }} 个冲突</span
      >
      <el-button link type="primary" @click="openReview()"
        >预览与审查</el-button
      >
    </div>
    <CanvasDraftReview
      v-if="reviewOpen"
      v-model="reviewOpen"
      :canvas-id="canvasId"
      :draft-id="reviewId"
    />
    <div v-if="stateError" class="file-alert" role="alert">
      {{ stateError }} <el-button link @click="loadFileTree">重试</el-button>
    </div>
    <div class="editor-body">
      <!-- 左侧边栏 -->
      <aside
        v-if="isSidebarVisible"
        class="editor-sidebar"
        :style="{ width: sidebarWidth + 'px' }"
      >
        <div class="sidebar-section explorer">
          <div class="section-header">
            <span>已保存项目</span>
          </div>
          <div class="section-content">
            <CanvasFileTree
              :nodes="fileTree"
              :active-file="activeTab"
              @select="handleSelectFile"
            />
          </div>
        </div>

        <div
          v-if="state?.candidates.length"
          class="sidebar-section candidate-list"
        >
          <div class="section-header">
            <span>候选与恢复</span
            ><el-button link @click="loadFileTree">刷新</el-button>
          </div>

          <button
            v-for="candidate in state?.candidates"
            :key="candidate.id"
            class="candidate-row"
            @click="showRecovery(candidate)"
          >
            <span>{{ candidate.path }}</span
            ><small>{{ labels[candidate.status] }}</small>
          </button>
        </div>
        <div class="sidebar-section changes">
          <PendingChangesBar
            :canvas-id="canvasId"
            :dirty-files="store.getDirtyFiles(canvasId)"
            @commit="handleCommit"
            @discard="handleDiscard"
          />
        </div>
      </aside>

      <!-- 侧边栏折叠按钮 -->
      <div class="sidebar-toggle" @click="isSidebarVisible = !isSidebarVisible">
        <ChevronLeft v-if="isSidebarVisible" :size="14" />
        <ChevronRight v-else :size="14" />
      </div>

      <!-- 编辑器区域 -->
      <main class="editor-main">
        <template v-if="activeTab">
          <div class="file-save-bar">
            <span>{{
              isFileLoading
                ? "正在读取…"
                : activeDraft?.saving
                  ? "正在保存…"
                  : activeDraft?.dirty
                    ? "草稿待保存"
                    : "已保存"
            }}</span>
            <el-button
              link
              :disabled="!activeDraft || activeDraft.saving"
              @click="activeDraft && saveDraft(activeDraft)"
              >保存</el-button
            >
            <el-button link :disabled="activeDraft?.saving" @click="reloadDraft"
              >重新加载</el-button
            >
          </div>
          <div v-if="activeDraft?.error" class="file-alert" role="alert">
            {{ activeDraft.error
            }}<el-button link @click="activeDraft?.save()">重试</el-button>
          </div>
          <CanvasMonacoEditor
            v-if="activeDraft"
            :model-value="activeDraft.content"
            :canvas-id="canvasId"
            :filepath="activeTab"
            :language="currentLanguage"
            @update:model-value="handleContentChange"
          />
        </template>
        <div v-else class="empty-editor">
          <div class="empty-content">
            <FileCode :size="48" />
            <p>从左侧选择一个文件开始编辑</p>
          </div>
        </div>
      </main>
    </div>

    <el-dialog
      v-model="recoveryOpen"
      title="候选改动"
      append-to-body
      destroy-on-close
      width="min(1000px, 90vw)"
      :lock-scroll="false"
      :close-on-click-modal="false"
    >
      <template v-if="recovery">
        <p>
          {{ labels[recovery.status]
          }}<span v-if="recovery.error"> · {{ recovery.error }}</span>
        </p>
        <CanvasCandidateDiff
          :key="recovery.id"
          :candidate-id="recovery.id"
          compare-current
          @loaded="recoveryFile = $event"
        />
        <p v-if="recoveryError" role="alert">{{ recoveryError }}</p>
      </template>
      <template #footer
        ><el-button @click="recoveryOpen = false">关闭</el-button
        ><el-button
          type="primary"
          :loading="restoring"
          :disabled="!recoveryFile || recovery?.status === 'pending'"
          @click="restoreCandidate"
          >将候选内容保存到当前文件</el-button
        ></template
      >
    </el-dialog>
    <!-- 底部状态栏 -->
    <footer class="editor-footer">
      <div class="footer-left">
        <span v-if="activeTab" class="status-item">
          <FileCode :size="12" /> {{ activeTab }}
        </span>
      </div>
      <div class="footer-right">
        <span class="status-item">
          <History :size="12" />
          {{ store.getDirtyFiles(canvasId).size }} 个未提交更改
        </span>
      </div>
    </footer>
  </div>
</template>

<style scoped lang="scss">
.file-alert {
  padding: 8px 12px;
  color: var(--error-color);
  background: var(--bg-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.file-save-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
}
.canvas-editor-panel .candidate-list {
  max-height: 35%;
  overflow: auto;
}
.candidate-list .section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-top: 1px solid var(--border-color);
  font-size: 12px;
}
.draft-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--border-color);
  background: var(--card-bg);
  font-size: 13px;
  color: var(--text-primary);
}
.candidate-row {
  display: flex;
  width: 100%;
  justify-content: space-between;
  gap: 8px;
  background: transparent;
  color: var(--text-primary);
  border: 0;
  padding: 8px 12px;
  text-align: left;
  cursor: pointer;
}
.candidate-row span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.candidate-row small {
  white-space: nowrap;
  color: var(--text-secondary);
}

.canvas-editor-panel {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background-color: var(--card-bg);
  overflow: hidden;

  .editor-header {
    height: 48px;
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: var(--border-width) solid var(--border-color);
    background-color: rgba(var(--card-bg-rgb), calc(var(--card-opacity) * 0.8));
    backdrop-filter: blur(var(--ui-blur));
    flex-shrink: 0;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 200px;
  }

  .header-left .divider {
    width: 1px;
    height: 20px;
    background-color: var(--border-color);
  }

  .canvas-info {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--el-text-color-primary);
    font-weight: 500;
  }

  .canvas-icon {
    color: var(--el-color-primary);
  }

  .header-center {
    flex: 1;
    height: 100%;
    overflow: hidden;
    margin: 0 16px;
  }

  .tabs-container {
    display: flex;
    height: 100%;
    align-items: flex-end;
    overflow-x: auto;

    &::-webkit-scrollbar {
      display: none;
    }
  }

  .tab-item {
    height: 36px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    gap: 8px;
    background-color: rgba(
      var(--el-fill-color-light-rgb),
      calc(var(--card-opacity) * 0.3)
    );
    border: var(--border-width) solid var(--border-color);
    border-bottom: none;
    border-radius: 6px 6px 0 0;
    margin-right: 4px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.2s;

    &:hover {
      background-color: rgba(
        var(--el-fill-color-light-rgb),
        calc(var(--card-opacity) * 0.5)
      );

      .close-icon {
        opacity: 1;
      }
    }

    &.is-active {
      background-color: var(--card-bg);
      color: var(--el-color-primary);
      border-top: 2px solid var(--el-color-primary);
    }

    .close-icon {
      opacity: 0.5;
      transition: opacity 0.2s;
      &:hover {
        color: var(--el-color-danger);
      }
    }
  }

  .editor-body {
    flex: 1;
    display: flex;
    overflow: hidden;
    position: relative;
  }

  .editor-sidebar {
    display: flex;
    flex-direction: column;
    border-right: var(--border-width) solid var(--border-color);
    background-color: rgba(var(--card-bg-rgb), calc(var(--card-opacity) * 0.5));
    backdrop-filter: blur(var(--ui-blur));
    flex-shrink: 0;
  }

  .sidebar-section {
    display: flex;
    flex-direction: column;
    overflow: hidden;

    &.explorer {
      flex: 1;
    }

    &.changes {
      flex-shrink: 0;
    }
  }

  .section-header {
    height: 32px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    background-color: rgba(
      var(--el-fill-color-light-rgb),
      calc(var(--card-opacity) * 0.3)
    );
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    color: var(--el-text-color-secondary);
  }

  .section-content {
    flex: 1;
    overflow: hidden;
  }

  .sidebar-toggle {
    position: absolute;
    left: 0;
    top: 50%;
    transform: translateY(-50%);
    width: 12px;
    height: 48px;
    background-color: var(--border-color);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: 10;
    border-radius: 0 4px 4px 0;
    opacity: 0;
    transition: opacity 0.2s;

    &:hover {
      opacity: 1;
    }
  }

  .editor-body:hover .sidebar-toggle {
    opacity: 0.5;
  }

  .editor-main {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .empty-editor {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--el-text-color-placeholder);
  }

  .empty-content {
    text-align: center;
    p {
      margin-top: 16px;
    }
  }

  .editor-footer {
    height: 24px;
    padding: 0 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background-color: var(--el-color-primary);
    color: #fff;
    font-size: 11px;
    flex-shrink: 0;
  }

  .status-item {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .footer-left,
  .footer-right {
    display: flex;
    gap: 16px;
  }
}
</style>
