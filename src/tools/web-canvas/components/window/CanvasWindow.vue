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
      :title="activeCanvas?.metadata.name || 'Canvas Stage'"
      :show-status-bar="showStatusBar"
      @refresh="refreshCanvas"
      @toggle-status-bar="showStatusBar = !showStatusBar"
      @open-vscode="openInVSCode"
      @close="closeWindow"
    />

    <p v-if="runtimeReportError" role="alert">
      {{ runtimeReportError }}
      <el-button link @click="forceRefresh">刷新预览</el-button>
    </p>
    <p v-if="canvasLoadError" role="alert">
      {{ canvasLoadError }}
      <el-button link @click="refreshCanvas">重试</el-button>
    </p>
    <!-- 主预览区域 -->
    <div class="preview-container">
      <CanvasPreviewPane
        ref="previewPaneRef"
        :preview-src="previewSrc"
        :session-id="previewSessionId"
        :preview-srcdoc="previewSrcdoc"
        :is-refreshing="isRefreshing"
        @console-message="handleConsoleMessage"
      />
    </div>

    <!-- 底部状态栏 -->
    <CanvasStatusBar
      v-if="showStatusBar"
      :canvas-id="activeCanvasId || ''"
      :current-file="canvasStore.activeFile || previewEntryFile || 'index.html'"
      :file-count="activeCanvas?.metadata.fileCount || 0"
      :pending-count="dirtyFilesCount"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, useAttrs, computed } from "vue";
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
import { backendCanvasRuntimeClient } from "@/services/backend-canvas-runtime-client";
import type { CanvasPreviewMessage } from "./CanvasPreviewPane.vue";

const logger = createModuleLogger("Canvas/Window");
const attrs = useAttrs();
const previewOwner = crypto.randomUUID();
let reportSequence = 0,
  reportsInFlight = 0;
const runtimeReportError = ref("");

// 1. 状态同步消费者
const activeCanvasId = ref<string | null>(
  (attrs["canvas-id"] as string) || null
);
const {
  error: fileStateError,
  refresh: refreshFiles,
  activeCanvasId: syncedId,
  lastFileChangeTimestamp,
  previewOverrides,
  previewRevision,
  previewEntryFile,
} = useCanvasStateConsumer(() => activeCanvasId.value);

// 调试日志：检查状态来源
onMounted(() => {
  logger.info("CanvasWindow 挂载检查", {
    attrs: attrs,
    syncedId: syncedId.value,
    canvasIdAttr: attrs["canvas-id"],
  });
});

// 优先使用同步 ID，如果没有则尝试从 attrs 获取（兼容嵌入模式）
watch(
  [syncedId, () => attrs["canvas-id"]],
  ([sId, aId]) => {
    const finalId = (aId as string) || sId || null;
    if (finalId !== activeCanvasId.value) {
      logger.info("CanvasWindow ID 更新", { sId, aId, finalId });
      activeCanvasId.value = finalId;
    }
  },
  { immediate: true }
);

// 2. 存储访问
const storage = useCanvasStorage();
const canvasStore = useCanvasStore();

const canvasBasePath = ref<string | null>(null);

// 3. 预览引擎
const {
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
  readFile: async (id, path) =>
    previewOverrides.value[path] ?? (await storage.readPhysicalFile(id, path)),
  previewOverrides: () => previewOverrides.value,
  previewRevision: () => previewRevision.value,
  entryFile: () => previewEntryFile.value,
  beginPreview: async (id, revision, generation) => {
    const result = await backendCanvasRuntimeClient.begin(
      id,
      revision,
      previewOwner,
      generation,
      crypto.randomUUID()
    );
    runtimeReportError.value = "";
    return result.id;
  },
});

watch(previewSessionId, () => {
  runtimeReportError.value = "";
});

// 4. UI 状态
const showStatusBar = ref(true);
const titleBarPinned = ref(
  localStorage.getItem("canvas-titlebar-pinned") !== "false"
);
const activeCanvas = ref<any>(null);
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
  () => fileStateError.value || metadataError.value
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
    refreshPreview();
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
  if (!canvasLoadError.value) forceRefresh();
}

// 元数据、路径和文件投影都参与首次加载后的恢复。
watch(
  () => activeCanvasId.value,
  (id) => {
    activeCanvas.value = null;
    canvasBasePath.value = null;
    metadataError.value = "";
    void loadCanvasContext(id);
  },
  { immediate: true }
);

// 监听文件变更通知，自动刷新预览
watch(lastFileChangeTimestamp, () => {
  refreshPreview();
});

function handleConsoleMessage(payload: CanvasPreviewMessage) {
  if (payload.type === "canvas-runtime-error") {
    if (reportsInFlight >= 20) {
      runtimeReportError.value = "预览错误较多，部分记录已跳过，请修复后刷新";
      return;
    }
    reportsInFlight++;
    void backendCanvasRuntimeClient
      .report(payload.sessionId, String(++reportSequence), {
        level:
          payload.level === "warn" || payload.level === "info"
            ? payload.level
            : "error",
        message: payload.message || "预览运行错误",
        filename: payload.filename,
        lineno: payload.lineno,
        colno: payload.colno,
        stack: payload.stack,
      })
      .catch((error) => {
        if (payload.sessionId !== previewSessionId.value) return;
        if (!runtimeReportError.value) logger.warn("保存预览错误失败", error);
        runtimeReportError.value = "预览错误保存失败，请刷新预览后重试";
      })
      .finally(() => reportsInFlight--);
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

  .preview-container {
    flex: 1;
    position: relative;
    overflow: hidden;
  }
}
</style>
