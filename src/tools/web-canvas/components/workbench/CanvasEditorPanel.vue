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
  defineAsyncComponent,
  shallowRef,
  onUnmounted,
  watch,
} from "vue";
import { PanelLeft, Save, X, FileCode } from "lucide-vue-next";
import { useCanvasTabStrip } from "../../composables/useCanvasTabStrip";
import { useCanvasStore } from "../../stores/canvasStore";
import type { CanvasFileNode } from "../../../../shared/canvas/types";
import CanvasFileTree from "../sidebar/CanvasFileTree.vue";
import PendingChangesBar from "../shared/PendingChangesBar.vue";
import CanvasRevisionFrame from "../CanvasRevisionFrame.vue";
import { debounce } from "lodash-es";
import { ElMessageBox } from "element-plus";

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

let releaseModels: (() => void) | undefined;
const CanvasMonacoEditor = defineAsyncComponent(async () => {
  const [editor, { monacoModelManager }] = await Promise.all([
    import("../editor/CanvasMonacoEditor.vue"),
    import("../editor/MonacoModelManager"),
  ]);
  releaseModels = () => monacoModelManager.disposeCanvasModels(props.canvasId);
  return editor.default;
});
const props = defineProps<{
  canvasId: string;
  active: boolean;
  code: boolean;
  fileChange: number;
}>();
const emit = defineEmits<{ draft: [status?: string] }>();

const store = useCanvasStore();

// --- 状态 ---
const fileTree = ref<CanvasFileNode[]>([]);

const isSidebarVisible = ref(true);
const openTabs = ref<string[]>([]); // 存储文件路径
const activeTab = ref<string | null>(null);
const isFileLoading = ref(false);

// --- 计算属性 ---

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
const confirmingReload = shallowRef<CanvasFileDraft>();
const state = shallowRef<CanvasFileState>();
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
    const project =
      value.draft && props.code ? await canvasDraftClient.project(id) : value;
    if (!alive || request !== stateGeneration || id !== props.canvasId) return;
    state.value = value;
    emit("draft", value.draft?.status);
    if (props.active && !props.code) preview.value = value;
    if (props.code) fileTree.value = project.files;
    stateError.value = "";
    if (props.active && props.code && !openedCode.value) {
      openedCode.value = true;
      if (value.metadata.entryFile)
        void handleSelectFile(value.metadata.entryFile);
    }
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
  if (
    draft === confirmingReload.value ||
    drafts.get(draftKey(draft.file.path)) !== draft
  )
    return false;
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
let scheduledDraft: CanvasFileDraft | undefined;
const debouncedWriteFile = debounce(() => {
  const draft = scheduledDraft;
  scheduledDraft = undefined;
  if (draft) void saveDraft(draft);
}, 500);
function scheduleWrite(draft: CanvasFileDraft) {
  scheduledDraft = draft;
  debouncedWriteFile();
}
function cancelScheduledWrite() {
  scheduledDraft = undefined;
  debouncedWriteFile.cancel();
}
async function flushPendingWrite() {
  if (confirmingReload.value) return false;
  cancelScheduledWrite();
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
  if (!(await flushPendingWrite())) return;
  openTabs.value = openTabs.value.filter((value) => value !== path);
  if (activeTab.value === path)
    activeTab.value = openTabs.value[openTabs.value.length - 1] ?? null;
}
function handleContentChange(content: string) {
  const draft = activeDraft.value;
  if (!draft) return;
  draft.content = content;
  if (draft !== confirmingReload.value) scheduleWrite(draft);
}
async function reloadDraft() {
  const path = activeTab.value;
  const draft = activeDraft.value;
  if (!path || confirmingReload.value || draft?.saving) return;
  const key = draftKey(path);
  const wasScheduled = !!draft && scheduledDraft === draft;
  if (wasScheduled) cancelScheduledWrite();
  if (draft?.dirty) {
    const contentBeforeConfirm = draft.content;
    confirmingReload.value = draft;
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
      if (
        alive &&
        drafts.get(key) === draft &&
        draft.dirty &&
        (wasScheduled || draft.content !== contentBeforeConfirm)
      )
        scheduleWrite(draft);
      return;
    } finally {
      confirmingReload.value = undefined;
    }
  }
  if (!alive || drafts.get(key) !== draft) return;
  drafts.delete(key);
  if (activeTab.value !== path) return;
  await loadActiveFileContent();
}
async function handleCommit() {
  if (!(await flushPendingWrite())) return;
  if ((await store.commitChanges(props.canvasId)) === null) return;
  customMessage.success("已保存项目版本");
  await loadFileTree();
}
async function handleDiscard() {
  cancelScheduledWrite();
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
// 隐藏的预览保留运行进度。只在回到预览时应用新的文件版本。
const preview = shallowRef<CanvasFileState>();
const openedCode = ref(false);
const reload = ref(0);
async function reloadPreview() {
  await loadFileTree();
  if (!stateError.value) reload.value++;
}
function openReview() {
  if (!state.value?.draft) return;
  reviewId.value = state.value.draft.id;
  reviewOpen.value = true;
}
defineExpose({
  canvasId: props.canvasId,
  flushPendingWrite,
  openReview,
  reloadPreview,
});
const { strip: fileStrip, scrollTabs } = useCanvasTabStrip(
  () => activeTab.value
);
watch(activeTab, () => {
  void loadActiveFileContent();
});
watch(
  [() => props.active, () => props.code, activeTab],
  () => {
    if (props.active) store.activeFile = props.code ? activeTab.value : null;
  },
  { immediate: true }
);
watch(
  [() => props.active, () => props.code, () => props.fileChange],
  () => {
    if (!props.active) return;
    void loadFileTree();
    if (props.code && activeTab.value) void loadActiveFileContent();
  },
  { immediate: true }
);
onUnmounted(() => {
  alive = false;
  ++stateGeneration;
  ++fileGeneration;
  releaseModels?.();
  cancelScheduledWrite();
  void flushPendingWrite();
});
</script>

<template>
  <div class="canvas-editor-panel">
    <div class="canvas-view" v-show="!code">
      <CanvasRevisionFrame
        v-if="preview"
        :key="preview.revision + ':' + reload"
        :canvas-id="canvasId"
        :state="preview"
        :revision="preview.revision"
      />
      <div v-else-if="!stateError" class="empty-editor" role="status">
        正在加载画布…
      </div>
    </div>
    <header v-if="code" class="editor-header">
      <el-button
        link
        :icon="PanelLeft"
        :aria-pressed="isSidebarVisible"
        title="切换文件栏"
        aria-label="切换文件栏"
        @click="isSidebarVisible = !isSidebarVisible"
      />
      <div class="tabs-container" ref="fileStrip" @wheel="scrollTabs">
        <div
          v-for="path in openTabs"
          :key="path"
          class="tab-item"
          :class="{ 'is-active': activeTab === path }"
          @mousedown.middle.prevent
          @auxclick.middle="closeTab(path)"
        >
          <button
            :title="path"
            :aria-pressed="path === activeTab"
            @click="handleSelectFile(path)"
          >
            {{ path.split("/").pop() }}
          </button>
          <button
            :aria-label="`关闭 ${path}`"
            class="close-icon"
            @click="closeTab(path)"
          >
            <X :size="13" />
          </button>
        </div>
      </div>
      <el-button
        link
        :icon="Save"
        :disabled="!store.getDirtyFiles(canvasId).size"
        @click="handleCommit"
        >保存版本</el-button
      >
    </header>
    <CanvasDraftReview
      v-if="reviewOpen"
      v-model="reviewOpen"
      :canvas-id="canvasId"
      :draft-id="reviewId"
    />
    <div v-if="stateError" class="file-alert" role="alert">
      {{ stateError }} <el-button link @click="loadFileTree">重试</el-button>
    </div>
    <div v-if="openedCode" v-show="code" class="editor-body">
      <!-- 左侧边栏 -->
      <aside v-if="isSidebarVisible" class="editor-sidebar">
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
        <div
          v-if="store.getDirtyFiles(canvasId).size"
          class="sidebar-section changes"
        >
          <PendingChangesBar
            :dirty-files="store.getDirtyFiles(canvasId)"
            @discard="handleDiscard"
          />
        </div>
      </aside>

      <!-- 编辑器区域 -->
      <main class="editor-main">
        <template v-if="activeTab">
          <div class="file-save-bar">
            <span class="file-path" :title="activeTab">{{ activeTab }}</span>
            <span>{{
              isFileLoading
                ? "正在读取…"
                : !activeDraft
                  ? "未载入"
                  : activeDraft?.saving
                    ? "正在保存…"
                    : activeDraft?.dirty
                      ? "草稿待保存"
                      : "已保存"
            }}</span>
            <el-button
              link
              v-if="
                activeDraft?.dirty && !activeDraft.error && !activeDraft.saving
              "
              @click="activeDraft && saveDraft(activeDraft)"
              >保存</el-button
            >
            <el-button
              link
              :disabled="activeDraft?.saving || !!confirmingReload"
              @click="reloadDraft"
              >重新加载</el-button
            >
          </div>
          <div v-if="activeDraft?.error" class="file-alert" role="alert">
            {{ activeDraft.error
            }}<el-button link @click="activeDraft && saveDraft(activeDraft)"
              >重试</el-button
            >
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
  </div>
</template>

<style scoped lang="scss">
.canvas-view {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.file-path {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  color: var(--text-secondary);
}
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
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  .editor-header,
  .tabs-container,
  .tab-item,
  .tab-item button {
    display: flex;
    align-items: center;
  }
  .editor-header {
    height: 38px;
    flex: none;
    padding: 0 12px;
    gap: 12px;
    border-bottom: 1px solid var(--border-color);
    background: var(--card-bg);
  }
  .tabs-container {
    flex: 1;
    min-width: 0;
    height: 100%;
    overflow-x: auto;
    &::-webkit-scrollbar {
      height: 3px;
    }
    &::-webkit-scrollbar-thumb {
      background: var(--border-color);
      border-radius: 2px;
    }
  }
  .tab-item {
    height: 100%;
    padding: 0 8px;
    color: var(--text-secondary);
    border-right: 1px solid var(--border-color);
    button {
      background: transparent;
      border: none;
      padding: 4px;
      white-space: nowrap;
      cursor: pointer;
      color: inherit;
      font-size: 12px;
    }
    &:hover,
    &.is-active {
      background: var(--input-bg);
      color: var(--text-primary);
    }
    &.is-active {
      box-shadow: inset 0 2px var(--el-color-primary);
    }
    .close-icon:hover {
      color: var(--el-color-danger);
    }
  }

  .editor-body {
    flex: 1;
    display: flex;
    overflow: hidden;
    position: relative;
  }

  .editor-sidebar {
    width: min(240px, 36%);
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
      max-height: 45%;
      overflow: auto;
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
}
</style>
