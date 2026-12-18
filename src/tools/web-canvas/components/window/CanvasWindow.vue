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

<template>
  <div class="canvas-window">
    <!-- 顶部标题栏 -->
    <CanvasTitleBar
      v-model:pinned="titleBarPinned"
      :title="windowTitle"
      :show-status-bar="showStatusBar"
      @refresh="refreshCanvas"
      @toggle-status-bar="showStatusBar = !showStatusBar"
      @open-vscode="openInVSCode"
      @close="closeWindow"
    >
      <span v-if="project" class="saved-label">已保存</span>
      <el-button
        v-else-if="draft"
        class="review-action"
        link
        type="primary"
        size="small"
        @click="openReview"
      >
        {{ draft.status === "ready" ? "预览改动" : "查看进度" }}
      </el-button>
    </CanvasTitleBar>

    <p v-if="runtimeReportError" role="alert">
      {{ runtimeReportError }}
      <el-button link @click="refreshCanvas">刷新预览</el-button>
    </p>
    <p v-if="canvasLoadError" role="alert">
      {{ canvasLoadError }}
      <el-button link @click="refreshCanvas">重试</el-button>
    </p>
    <CanvasDraftReview
      v-if="reviewOpen"
      v-model="reviewOpen"
      :canvas-id="canvasId"
      :draft-id="reviewId"
    />
    <!-- 主预览区域 -->
    <div class="preview-container">
      <CanvasPreviewPane
        ref="previewPaneRef"
        :preview-src="previewSrc"
        :session-id="previewSessionId"
        :preview-srcdoc="previewSrcdoc"
        :is-refreshing="isRefreshing"
        @mixed="runtimeReportError = $event"
        @console-message="handleConsoleMessage"
      />
    </div>

    <!-- 底部状态栏 -->
    <CanvasStatusBar
      v-if="showStatusBar"
      :canvas-id="canvasId"
      :project="project"
      :current-file="canvasStore.activeFile || previewEntryFile || 'index.html'"
      :file-count="activeCanvas?.metadata.fileCount || 0"
      :pending-count="dirtyFilesCount"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, computed } from "vue";
import { getCurrentWebviewWindow } from "@/platform/native/webview-window";
import { useCanvasStore } from "../../stores/canvasStore";
import { useCanvasStateConsumer } from "../../composables/useCanvasStateConsumer";
import {
  useCanvasPreview,
  type ConsoleMessage,
} from "../../composables/useCanvasPreview";
import { useCanvasStorage } from "../../composables/useCanvasStorage";
import CanvasPreviewPane from "./CanvasPreviewPane.vue";
import CanvasTitleBar from "./CanvasTitleBar.vue";
import CanvasStatusBar from "./CanvasStatusBar.vue";
import { createModuleLogger } from "@/utils/logger";
import { useCanvasDiagnostics } from "../../composables/useCanvasDiagnostics";
import CanvasDraftReview from "../CanvasDraftReview.vue";
import type { CanvasPreviewMessage } from "./CanvasPreviewPane.vue";

const logger = createModuleLogger("Canvas/Window");
const props = defineProps<{ canvasId: string; project?: boolean }>();
const reviewId = ref("");
const reviewOpen = ref(false);
const {
  beginPreview,
  report,
  error: runtimeReportError,
} = useCanvasDiagnostics();

// 1. 状态同步消费者
const activeCanvasId = computed(() => props.canvasId);
const {
  draft,
  error: fileStateError,
  refresh: refreshFiles,
  previewOverrides,
  previewRevision,
  previewEntryFile,
} = useCanvasStateConsumer(() => activeCanvasId.value, props.project);

function openReview() {
  if (!draft.value) return;
  reviewId.value = draft.value.id;
  reviewOpen.value = true;
}
// 2. 存储访问
const storage = useCanvasStorage();
const canvasStore = useCanvasStore();

const canvasBasePath = ref<string | null>(null);

// 3. 预览引擎
const {
  previewError,
  resetPreview,
  previewSrc,
  previewSessionId,
  previewSrcdoc,
  isRefreshing,
  consoleMessages,
  refreshPreview,
  forceRefresh,
} = useCanvasPreview({
  canvasId: () => activeCanvasId.value,
  basePath: () => canvasBasePath.value,
  readFile: storage.readPhysicalFile,
  previewOverrides: () => previewOverrides.value,
  previewRevision: () => previewRevision.value,
  entryFile: () => previewEntryFile.value,
  beginPreview: props.project ? undefined : beginPreview,
});

// 4. UI 状态
const showStatusBar = ref(true);
const titleBarPinned = ref(
  localStorage.getItem("canvas-titlebar-pinned") !== "false"
);
const activeCanvas = ref<any>(null);
const windowTitle = computed(() => {
  const name = activeCanvas.value?.metadata.name || "Canvas Stage";
  if (props.project) return `${name} · 已保存项目`;
  if (!draft.value) return name;
  return `${name} · 工作稿${draft.value.status === "editing" ? "（编辑中）" : ""}`;
});
const dirtyFilesCount = computed(() =>
  activeCanvasId.value
    ? canvasStore.getDirtyFiles(activeCanvasId.value).size
    : 0
);

watch(titleBarPinned, (val) => {
  localStorage.setItem("canvas-titlebar-pinned", String(val));
});

const metadataError = ref("");
const canvasLoadError = computed(
  () => fileStateError.value || metadataError.value || previewError.value
);
let contextLoadGeneration = 0;

async function loadCanvasContext(id: string | null) {
  const generation = ++contextLoadGeneration;
  if (!id) return;
  try {
    const [metadata, basePath] = await Promise.all([
      storage.readCanvasMetadata(id),
      storage.getCanvasBasePath(id),
    ]);
    if (activeCanvasId.value !== id || generation !== contextLoadGeneration)
      return;
    if (!metadata) throw new Error("画布信息不可用，请重试");
    activeCanvas.value = { metadata };
    canvasBasePath.value = basePath;
    metadataError.value = "";
    if (previewRevision.value) refreshPreview();
  } catch (error) {
    if (activeCanvasId.value !== id || generation !== contextLoadGeneration)
      return;
    metadataError.value =
      error instanceof Error ? error.message : "画布信息读取失败，请重试";
    logger.error("画布信息加载失败", error);
  }
}

async function refreshCanvas() {
  await Promise.all([loadCanvasContext(activeCanvasId.value), refreshFiles()]);
  if (!fileStateError.value && !metadataError.value) void forceRefresh();
}

// 元数据、路径和文件投影都参与首次加载后的恢复。
watch(
  () => activeCanvasId.value,
  (id) => {
    reviewOpen.value = false;
    resetPreview();
    activeCanvas.value = null;
    canvasBasePath.value = null;
    metadataError.value = "";
    void loadCanvasContext(id);
  },
  { immediate: true }
);

// 文件通知由所有窗口共享；仅当前项目版本变化时重新载入 iframe。
watch(previewRevision, (revision) => {
  if (revision) refreshPreview();
});

function handleConsoleMessage(payload: CanvasPreviewMessage) {
  if (payload.type === "canvas-runtime-error") {
    if (!props.project) report(payload);
    return;
  }

  // 处理控制台消息
  const msg: ConsoleMessage = {
    id: Math.random().toString(36).slice(2),
    level: payload.level || "log",
    args: payload.args || [],
    timestamp: payload.timestamp,
  };
  consoleMessages.value.push(msg);
  if (consoleMessages.value.length > 100) {
    consoleMessages.value.shift();
  }
}

async function openInVSCode() {
  if (!activeCanvasId.value) return;
  await canvasStore.openInVSCode(activeCanvasId.value);
}

function closeWindow() {
  getCurrentWebviewWindow().close();
}

onMounted(() => {
  logger.info("Canvas 舞台窗口已挂载");
});
</script>

<style scoped lang="scss">
.canvas-window {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background-color: var(--container-bg);

  .review-action {
    -webkit-app-region: no-drag;
  }
  .saved-label {
    display: none;
    font-size: 12px;
    color: var(--text-secondary);
    @media (max-width: 600px) {
      display: inline;
    }
  }
  .preview-container {
    flex: 1;
    position: relative;
    overflow: hidden;
  }
}
</style>
