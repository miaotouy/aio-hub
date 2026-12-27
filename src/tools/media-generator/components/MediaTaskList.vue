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
import { writeClipboardText } from "@/platform";
import { writeImage } from "@/platform/native/clipboard";

import { computed, ref, watch, onBeforeUnmount } from "vue";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { useMediaTaskOverview } from "../composables/useAgentMediaTasks";
import { useMediaGenerationManager } from "../composables/useMediaGenerationManager";
import { useMediaGenReferenceInput } from "../composables/useMediaGenReferenceInput";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useAssetManager } from "@/composables/useAssetManager";
import { customMessage } from "@/utils/customMessage";
import { showFileSaved } from "@/utils/fileSavedMessage";
import { save } from "@/platform/native/dialog";
import { copyFile } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { Search, Trash2 as TrashIcon, Grid, List } from "lucide-vue-next";
import type { ComfyRun } from "@/shared/runtime/comfyui";
import type { MediaTask, MediaTaskStatus, MediaTaskType } from "../types";
import type { Asset } from "@/types/asset-management";
import { useMediaGenRestoreInput } from "../composables/useMediaGenRestoreInput";
import { useVirtualList } from "@vueuse/core";
import MediaTaskCard from "./MediaTaskCard.vue";

const store = useMediaGenStore();
const restoreInput = useMediaGenRestoreInput();
const { agentTasks, workflows, allTasks } = useMediaTaskOverview(
  () => store.allTasks
);
const { abortTask } = useMediaGenerationManager();
const { addImage: addReferenceImage } = useMediaGenReferenceInput();
const logger = createModuleLogger("media-generator/task-list");
const errorHandler = createModuleErrorHandler("media-generator/task-list");
const { getAssetBasePath, getAssetUrl } = useAssetManager();

// 搜索和筛选状态
const searchQuery = ref("");
const source = ref<"all" | "workbench" | "agent" | "app" | "editor">("all");
const filterType = ref<MediaTaskType | "all">("all");
const filterStatus = ref<MediaTaskStatus | "all">("all");
const viewMode = ref<"grid" | "list">("grid");

const stats = computed(() => ({
  total: allTasks.value.length,
  processing: allTasks.value.filter((task) => task.status === "processing")
    .length,
  pending: allTasks.value.filter((task) => task.status === "pending").length,
  completed: allTasks.value.filter((task) => task.status === "completed")
    .length,
  error: allTasks.value.filter((task) => task.status === "error").length,
}));

// 过滤后的任务列表，按时间倒序排列
const filteredTasks = computed(() => {
  let list = [...allTasks.value];

  if (source.value !== "all") {
    list = list.filter((task) => {
      const run = task.comfy?.run;
      const kind = task.comfy
        ? run && "editorAssetIds" in run
          ? "editor"
          : "app"
        : task.backendTaskId
          ? "agent"
          : "workbench";
      return source.value === kind;
    });
  }
  // 搜索过滤
  if (searchQuery.value) {
    const q = searchQuery.value.toLowerCase();
    list = list.filter(
      (t) =>
        t.input.prompt.toLowerCase().includes(q) ||
        t.input.modelId.toLowerCase().includes(q) ||
        (t.comfy &&
          [
            "ComfyUI",
            t.comfy.run?.appName,
            t.comfy.run?.target.name,
            t.comfy.run?.target.apiBaseUrl,
          ].some((value) => value?.toLowerCase().includes(q)))
    );
  }

  // 类型过滤
  if (filterType.value !== "all") {
    list = list.filter((t) => t.type === filterType.value);
  }

  // 状态过滤
  if (filterStatus.value !== "all") {
    list = list.filter((t) => t.status === filterStatus.value);
  }

  return list.sort((a, b) => b.createdAt - a.createdAt);
});

// 虚拟列表配置 - 考虑到网格布局，我们需要按行分组
const COL_WIDTH = 280; // 每个卡片的最小宽度 + 间距
const containerWidth = ref(0); // 初始为 0，等 ResizeObserver 同步真实宽度

// 计算每行显示多少个（容器未就绪时默认 1 列）
const colsPerRow = computed(() => {
  if (containerWidth.value <= 0) return 1;
  return Math.max(1, Math.floor(containerWidth.value / COL_WIDTH));
});

// 将任务按行分组
const taskRows = computed(() => {
  const rows = [];
  const tasks = filteredTasks.value;
  const cols = colsPerRow.value;
  for (let i = 0; i < tasks.length; i += cols) {
    rows.push(tasks.slice(i, i + cols));
  }
  return rows;
});

const {
  list: virtualRows,
  containerProps,
  wrapperProps,
} = useVirtualList(taskRows, {
  itemHeight: 370, // 行高度 (卡片高度 + 间距)
  overscan: 10, // 增加预加载行数以减少快速滚动时的抖动
});

// 使用滚动区的内容宽度，让分离窗口、侧栏和缩放都采用同一套布局。
const listWidth = ref(0);
const listLayout = computed(() =>
  listWidth.value >= 1040
    ? "wide"
    : listWidth.value >= 560
      ? "wrapped"
      : "stacked"
);
const listItemHeight = computed(() =>
  listLayout.value === "wide" ? 96 : listLayout.value === "wrapped" ? 152 : 248
);

const {
  list: virtualTasks,
  containerProps: listContainerProps,
  wrapperProps: listWrapperProps,
} = useVirtualList(filteredTasks, {
  itemHeight: () => listItemHeight.value,
  overscan: 10,
});

// 监听容器大小变化 - 使用 watch 而非 onMounted，因为容器在 v-else 条件渲染下
// 冷启动时 store 异步加载数据，onMounted 时容器 DOM 可能还不存在
let resizeObserver: ResizeObserver | null = null;
let listResizeObserver: ResizeObserver | null = null;

watch(
  () => listContainerProps.ref.value,
  (container) => {
    listResizeObserver?.disconnect();
    if (!container) return;
    listResizeObserver = new ResizeObserver(([entry]) => {
      listWidth.value = entry.contentRect.width;
    });
    listResizeObserver.observe(container);
  },
  { immediate: true }
);

watch(listItemHeight, (height, previousHeight) => {
  // 按新行高保留当前浏览位置，并同步重算可见范围。
  const container = listContainerProps.ref.value;
  if (container) {
    container.scrollTop = (container.scrollTop / previousHeight) * height;
    listContainerProps.onScroll();
  }
});

watch(
  () => containerProps.ref.value,
  (container) => {
    // 清理旧 observer
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (container) {
      containerWidth.value = container.clientWidth;
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          containerWidth.value = entry.contentRect.width;
        }
      });
      resizeObserver.observe(container);
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  listResizeObserver?.disconnect();
});

const handleRemoveTask = async (taskId: string) => {
  try {
    const task = allTasks.value.find((task) => task.id === taskId);
    if (task?.comfy || task?.backendTaskId) await agentTasks.remove([taskId]);
    else await store.removeTask(taskId);
  } catch (cause) {
    errorHandler.handle(cause, { userMessage: "任务移除失败，请重试" });
  }
};

const handleCancelTask = async (taskId: string) => {
  try {
    const task = allTasks.value.find((task) => task.id === taskId);
    if (task?.comfy) {
      if (task.backendTaskId) await workflows.stop(task.backendTaskId);
    } else if (task?.backendTaskId) await agentTasks.cancel(taskId);
    else abortTask(taskId);
  } catch (cause) {
    errorHandler.handle(cause, { userMessage: "任务取消失败，请重试" });
  }
};

async function refetch(run: ComfyRun) {
  try {
    await workflows.refetch(run);
  } catch (cause) {
    if ((cause as { code?: string })?.code === "TASK_CANCELLED") return;
    errorHandler.handle(cause, {
      userMessage:
        cause instanceof Error ? cause.message : "重取失败，请检查原运行位置",
    });
  }
}

const handleAddResultAsReference = (asset: Asset) => {
  const result = addReferenceImage(asset);
  if (result === "added") {
    customMessage.success("已添加到参考图输入");
  } else if (result === "duplicate") {
    customMessage.info("这张图片已在参考图输入中");
  } else {
    customMessage.warning(
      `参考图最多添加 ${store.maxAttachmentCount} 张，请先移除后再添加`
    );
  }
};

const clearFinishedTasks = async () => {
  const finished = allTasks.value.filter((task) =>
    ["completed", "error", "cancelled"].includes(task.status)
  );
  try {
    const receiptIds = finished
      .filter((task) => task.comfy || task.backendTaskId)
      .map((task) => task.id);
    await Promise.all([
      receiptIds.length ? agentTasks.remove(receiptIds) : undefined,
      store.clearFinishedTasks(),
    ]);
  } catch (cause) {
    errorHandler.handle(cause, { userMessage: "任务清理失败，请重试" });
  }
};

const handleRetryTask = (task: MediaTask) => {
  restoreInput(task.input, task.type);

  logger.info("已恢复任务参数，准备重试", { taskId: task.id });
};

const handleDownloadTask = async (task: MediaTask, asset?: Asset) => {
  if (!asset) return;

  try {
    const basePath = await getAssetBasePath();
    const sourcePath = await join(basePath, asset.path);

    const targetPath = await save({
      title: "下载媒体文件",
      defaultPath: asset.name,
      filters: [
        {
          name:
            task.type === "image"
              ? "图片"
              : task.type === "video"
                ? "视频"
                : "音频",
          extensions: [asset.path.split(".").pop() || "*"],
        },
      ],
    });

    if (targetPath) {
      await copyFile(sourcePath, targetPath);
      showFileSaved(targetPath, "文件已下载");
      logger.info("文件下载成功", { taskId: task.id, targetPath });
    }
  } catch (err) {
    logger.error("下载失败", err);
    customMessage.error("下载失败，请重试");
  }
};

const handleCopyPrompt = async (prompt: string) => {
  try {
    await writeClipboardText(prompt);
    customMessage.success("提示词已复制到剪贴板");
  } catch (err) {
    logger.error("复制提示词失败", err);
    customMessage.error("复制提示词失败，请重试");
  }
};

const handleCopyResult = async (task: MediaTask, asset?: Asset) => {
  if (!asset) return;

  try {
    if (task.type === "image") {
      const basePath = await getAssetBasePath();
      await writeImage(await join(basePath, asset.path));
      customMessage.success("图片已复制到剪贴板");
    } else {
      const url = await getAssetUrl(asset);
      if (!url) return;
      await writeClipboardText(url);
      customMessage.success(
        `${task.type === "video" ? "视频" : "音频"}链接已复制`
      );
    }
  } catch (err) {
    logger.error("复制失败", err);
    customMessage.error("复制失败，请重试或下载文件");
  }
};
</script>

<template>
  <div class="media-task-list">
    <!-- 统计概览 -->
    <div class="stats-overview">
      <div class="stat-item">
        <span class="label">总任务</span>
        <span class="value">{{ stats.total }}</span>
      </div>
      <div class="stat-item processing">
        <span class="label">生成中</span>
        <span class="value">{{ stats.processing }}</span>
      </div>
      <div class="stat-item pending">
        <span class="label">排队中</span>
        <span class="value">{{ stats.pending }}</span>
      </div>
      <div class="stat-item completed">
        <span class="label">已完成</span>
        <span class="value">{{ stats.completed }}</span>
      </div>
      <div class="stat-item error">
        <span class="label">失败</span>
        <span class="value">{{ stats.error }}</span>
      </div>
    </div>

    <!-- 筛选工具栏 -->
    <div class="toolbar">
      <div class="toolbar-left">
        <el-input
          v-model="searchQuery"
          placeholder="搜索提示词、模型或工作流"
          clearable
          :prefix-icon="Search"
          class="search-input"
        />
        <el-select v-model="source" aria-label="任务来源" class="filter-select">
          <el-option label="全部来源" value="all" />
          <el-option label="工作台" value="workbench" />
          <el-option label="Agent" value="agent" />
          <el-option label="工作流应用" value="app" />
          <el-option label="编辑器收录" value="editor" />
        </el-select>
        <el-select
          v-model="filterType"
          placeholder="任务类型"
          class="filter-select"
        >
          <el-option label="全部类型" value="all" />
          <el-option label="图片" value="image" />
          <el-option label="视频" value="video" />
          <el-option label="语音" value="speech" />
          <el-option label="音乐" value="music" />
        </el-select>
        <el-select
          v-model="filterStatus"
          placeholder="任务状态"
          class="filter-select"
        >
          <el-option label="全部状态" value="all" />
          <el-option label="生成中" value="processing" />
          <el-option label="已完成" value="completed" />
          <el-option label="失败" value="error" />
          <el-option label="排队中" value="pending" />
          <el-option label="已取消或停止" value="cancelled" />
          <el-option label="待核对" value="unconfirmed" />
        </el-select>
      </div>
      <div class="toolbar-right">
        <el-radio-group v-model="viewMode" size="small" aria-label="任务视图">
          <el-tooltip content="网格视图" placement="bottom" :show-after="500">
            <el-radio-button value="grid" aria-label="网格视图">
              <el-icon><Grid /></el-icon>
            </el-radio-button>
          </el-tooltip>
          <el-tooltip content="列表视图" placement="bottom" :show-after="500">
            <el-radio-button value="list" aria-label="列表视图">
              <el-icon><List /></el-icon>
            </el-radio-button>
          </el-tooltip>
        </el-radio-group>
        <el-button :icon="TrashIcon" link @click="clearFinishedTasks">
          清空已结束任务
        </el-button>
      </div>
    </div>

    <el-alert
      v-if="agentTasks.error.value"
      type="error"
      :closable="false"
      show-icon
    >
      <template #title>Agent 生成任务加载失败</template>
      <el-button link type="primary" @click="agentTasks.refresh()"
        >重试</el-button
      >
    </el-alert>

    <el-alert
      v-if="workflows.error.value"
      type="error"
      :closable="false"
      show-icon
    >
      <template #title>工作流任务加载失败</template>
      <el-button link type="primary" @click="workflows.refresh()"
        >重试</el-button
      >
    </el-alert>

    <div v-if="allTasks.length === 0" class="empty-state">
      <el-empty description="暂无生成任务，开始你的创作吧" />
    </div>

    <div v-else-if="filteredTasks.length === 0" class="empty-state">
      <el-empty description="没有找到匹配的任务" />
    </div>

    <div
      v-else-if="viewMode === 'list'"
      class="task-list-container"
      :style="{ '--task-list-item-height': `${listItemHeight}px` }"
      v-bind="listContainerProps"
    >
      <div class="task-list-virtual" v-bind="listWrapperProps">
        <div
          v-for="item in virtualTasks"
          :key="item.data.id"
          class="task-list-item"
        >
          <MediaTaskCard
            :task="item.data"
            :retrying="
              workflows.retrying.value.has(item.data.comfy?.run?.runId ?? '')
            "
            layout="list"
            :list-layout="listLayout"
            @remove="handleRemoveTask"
            @cancel="handleCancelTask"
            @refetch="refetch"
            @retry="handleRetryTask"
            @download="handleDownloadTask"
            @copy-prompt="handleCopyPrompt"
            @copy-result="handleCopyResult"
            @add-reference="handleAddResultAsReference"
          />
        </div>
      </div>
    </div>

    <div v-else class="task-list-container" v-bind="containerProps">
      <div class="task-grid-virtual" v-bind="wrapperProps">
        <div v-for="row in virtualRows" :key="row.index" class="task-row">
          <div v-for="task in row.data" :key="task.id" class="task-col">
            <MediaTaskCard
              :task="task"
              :retrying="
                workflows.retrying.value.has(task.comfy?.run?.runId ?? '')
              "
              @remove="handleRemoveTask"
              @cancel="handleCancelTask"
              @refetch="refetch"
              @retry="handleRetryTask"
              @download="handleDownloadTask"
              @copy-prompt="handleCopyPrompt"
              @copy-result="handleCopyResult"
              @add-reference="handleAddResultAsReference"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.media-task-list {
  container-type: inline-size;
  box-sizing: border-box;
  height: 100%;
  padding: 16px 16px 0 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow: hidden;
}

.task-list-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 80px; /* 底部余量 */
  padding-top: 12px;
  margin: 0 -16px; /* 抵消父级左右 padding 以便滚动条靠边 */
  padding-left: 16px;
  padding-right: 16px;
}

/* 滚动条美化移至容器 */
.task-list-container::-webkit-scrollbar {
  width: 6px;
}

.task-list-container::-webkit-scrollbar-thumb {
  background-color: var(--el-border-color-lighter);
  border-radius: 3px;
}

.task-list-container:hover::-webkit-scrollbar-thumb {
  background-color: var(--el-border-color-darker);
}

.stats-overview {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 12px;
}

.stat-item {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.stat-item .label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}

.stat-item .value {
  font-size: 18px;
  font-weight: bold;
  color: var(--el-text-color-primary);
}

.stat-item.processing .value {
  color: var(--el-color-primary);
}
.stat-item.completed .value {
  color: var(--el-color-success);
}
.stat-item.error .value {
  color: var(--el-color-danger);
}
.stat-item.pending .value {
  color: var(--el-color-warning);
}

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 570px;
  min-width: 0;
  flex-wrap: wrap;
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.toolbar-right :deep(.el-radio-button__inner) {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 32px;
  height: 30px;
  padding: 0 8px;
}

.toolbar-right :deep(.el-radio-button__inner .el-icon) {
  font-size: 15px;
}

.search-input {
  flex: 1 1 180px;
  max-width: 240px;
}

.filter-select {
  flex: 0 0 120px;
  width: 120px;
}

.empty-state {
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  opacity: 0.6;
}

.task-grid-virtual {
  width: 100%;
  box-sizing: border-box;
}

.task-list-virtual {
  width: 100%;
  box-sizing: border-box;
}

.task-list-item {
  display: flex;
  align-items: center;
  height: var(--task-list-item-height);
  padding: 4px 0;
  box-sizing: border-box;
}

.task-row {
  height: 370px;
  display: flex;
  gap: 16px;
  padding: 8px 0;
  box-sizing: border-box;
}

.task-col {
  flex: 1;
  min-width: 240px;
  max-width: 480px;
}
@container (max-width: 559px) {
  .stats-overview {
    gap: 6px;
  }

  .stat-item {
    min-width: 0;
    padding: 8px 4px;
  }

  .stat-item .label {
    font-size: 11px;
    white-space: nowrap;
  }

  .toolbar-left {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }

  .search-input {
    grid-column: 1 / -1;
    max-width: none;
  }

  .filter-select {
    width: 100%;
  }
}
</style>
