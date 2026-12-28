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
  computed,
  watch,
  defineAsyncComponent,
  onBeforeUnmount,
} from "vue";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { generateAssetDescriptions } from "../../services/agentAssetDescriptionService";
import { useAssetDescriptionGeneration } from "./useAssetDescriptionGeneration";
import AgentAssetDescriptionSettingsDialog from "./AgentAssetDescriptionSettingsDialog.vue";
import { Plus } from "@element-plus/icons-vue";
import { useImageViewer } from "@/composables/useImageViewer";
import { useClipboard } from "@vueuse/core";
import { customMessage } from "@/utils/customMessage";
import DropZone from "@/components/common/DropZone.vue";
import type {
  AgentAsset,
  AssetGroup,
  AssetType,
} from "../../../../shared/agents/types";

import { buildLibraryAssetRef } from "@/shared/agents/asset-refs";
import { useAgentAssetsManager } from "./useAgentAssetsManager";
import AgentAssetsSidebar from "./AgentAssetsSidebar.vue";
import AgentAssetsToolbar from "./AgentAssetsToolbar.vue";
import AgentAssetsGrid from "./AgentAssetsGrid.vue";
import AgentAssetEditDialog from "./AgentAssetEditDialog.vue";
import AgentGroupEditDialog from "./AgentGroupEditDialog.vue";
import AgentBatchMoveDialog from "./AgentBatchMoveDialog.vue";
import AgentMediaPreview from "./AgentMediaPreview.vue";

const TranscriptionSettings = defineAsyncComponent(
  () => import("@/tools/transcription/components/TranscriptionSettings.vue")
);
const imageViewer = useImageViewer();
const { copy } = useClipboard();

interface Props {
  modelValue: AgentAsset[];
  assetGroups?: AssetGroup[];
  agentId: string;
  disabled?: boolean;
  active?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: () => [],
  assetGroups: () => [],
  disabled: false,
  active: true,
});

const emit = defineEmits<{
  (e: "update:modelValue", value: AgentAsset[]): void;
  (e: "update:assetGroups", value: AssetGroup[]): void;
}>();

// 核心逻辑 Composable
const manager = useAgentAssetsManager(props, emit);
const errorHandler = createModuleErrorHandler("AgentAssetDescription");
const descriptionSettingsVisible = ref(false);
const transcriptionSettingsVisible = ref(false);
let pendingDescriptions:
  Map<string, { snapshot: AgentAsset; description: string }> | undefined;
const generation = useAssetDescriptionGeneration({
  agentId: () => props.agentId,
  active: () => manager.canEdit.value,
  groups: () => manager.assetGroups.value,
  apply: (snapshot, description) => {
    if (!pendingDescriptions || !manager.canApplyGeneratedDescription(snapshot))
      return false;
    pendingDescriptions.set(snapshot.path, { snapshot, description });
    return true;
  },
});

const generateDescription = (asset: AgentAsset, signal: AbortSignal) => {
  const operation = generateAssetDescriptions(
    props.agentId,
    [asset],
    manager.assetGroups.value,
    signal
  );
  return {
    cancel: operation.cancel,
    result: operation.result.then(({ jobs }) => {
      const job = jobs[0];
      if (job?.status !== "succeeded" || !job.description)
        throw Error(job?.error ?? "资产描述生成失败");
      return job.description;
    }),
  };
};

const runDescriptionBatch = async (overwrite = false, retry = false) => {
  if (generation.running.value || !manager.canEdit.value) return;
  const draft = manager.assetDraft.value;
  const candidates = retry
    ? generation.failed.value.map((job) => ({ ...job.asset }))
    : manager.filteredAssets.value
        .filter(
          (asset) =>
            !manager.isSelectionMode.value ||
            manager.selectedAssetIds.value.has(asset.id)
        )
        .filter((asset) => overwrite || !asset.description?.trim())
        .map((asset) => ({ ...asset }));
  const target = candidates.filter(
    (asset) => !manager.getDraftPreview(asset.path)
  );
  const stagedCount = candidates.length - target.length;
  if (!target.length) {
    customMessage.info(
      stagedCount ? "新添加的资产可在详情中填写描述" : "当前范围的资产已有描述"
    );
    return;
  }
  try {
    await ElMessageBox.confirm(
      `将 ${target.length} 个资产的内容发送给对应的转写模型，生成短描述。${overwrite || retry ? "已有描述将由本次结果更新。" : "结果填入空描述。"}${stagedCount ? `另有 ${stagedCount} 个新添加的资产可在详情中填写描述。` : ""}`,
      retry ? "重试失败项" : overwrite ? "重新生成描述" : "补全资产描述",
      {
        confirmButtonText: "开始生成",
        cancelButtonText: "取消",
        lockScroll: false,
        type: overwrite ? "warning" : "info",
      }
    );
    if (
      draft !== manager.assetDraft.value ||
      !manager.canEdit.value ||
      generation.running.value
    )
      return;
    const batch = new Map<
      string,
      { snapshot: AgentAsset; description: string }
    >();
    pendingDescriptions = batch;
    await generation.run(target, overwrite || retry);
    if (pendingDescriptions !== batch) return;
    pendingDescriptions = undefined;
    const skipped = manager.applyGeneratedDescriptions(batch);
    for (const job of generation.jobs.value) {
      if (job.status === "succeeded" && skipped.has(job.asset.path))
        job.status = "skipped";
    }
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    errorHandler.error(error, "启动描述生成失败");
  }
};

const cancelDescriptionBatch = async () => {
  try {
    await generation.cancel();
  } catch (error) {
    errorHandler.error(error, "取消资产描述失败");
  }
};
const openTranscriptionSettings = () => {
  descriptionSettingsVisible.value = false;
  transcriptionSettingsVisible.value = true;
};
const updateTranscriptionSettingsVisible = async (visible: boolean) => {
  if (visible) {
    transcriptionSettingsVisible.value = true;
    return;
  }
  const draft = manager.assetDraft.value;
  try {
    // Persist the debounced editor state before the next description reads bindings.
    const { useTranscriptionStore } =
      await import("@/tools/transcription/stores/transcriptionStore");
    const store = useTranscriptionStore();
    await store.init();
    await store.saveConfig();
    transcriptionSettingsVisible.value = false;
    if (manager.canEdit.value && draft === manager.assetDraft.value)
      descriptionSettingsVisible.value = true;
  } catch (error) {
    errorHandler.error(error, "保存转写配置失败");
  }
};

// 弹窗状态
const editDialogVisible = ref(false);
const editingAsset = ref<AgentAsset | null>(null);

const groupEditDialogVisible = ref(false);
const editingGroup = ref<AssetGroup | null>(null);

const batchMoveDialogVisible = ref(false);

const mediaPreviewVisible = ref(false);
const mediaPreviewUrl = ref("");
const mediaPreviewPoster = ref("");
const mediaPreviewType = ref<AssetType>("file");
const mediaPreviewTitle = ref("");
const previewedAsset = ref<AgentAsset>();
let previewRequest = 0;
let viewedImageUrl: string | undefined;

const closePreview = () => {
  previewRequest++;
  mediaPreviewVisible.value = false;
  previewedAsset.value = undefined;
  if (
    viewedImageUrl &&
    imageViewer.state.value.originalImages[0] === viewedImageUrl
  )
    imageViewer.hide();
  viewedImageUrl = undefined;
};
watch([manager.assetDraft, () => props.agentId, () => props.active], () => {
  pendingDescriptions = undefined;
  generation.clear();
  editDialogVisible.value = false;
  groupEditDialogVisible.value = false;
  batchMoveDialogVisible.value = false;
  descriptionSettingsVisible.value = false;
  transcriptionSettingsVisible.value = false;
  closePreview();
});
onBeforeUnmount(() => {
  pendingDescriptions = undefined;
  closePreview();
});
watch(manager.assets, () => {
  if (editingAsset.value && !manager.findAsset(editingAsset.value))
    editDialogVisible.value = false;
  if (previewedAsset.value && !manager.findAsset(previewedAsset.value))
    closePreview();
});
watch(manager.assetGroups, (groups) => {
  if (
    editingGroup.value &&
    !groups.some(({ id }) => id === editingGroup.value?.id)
  )
    groupEditDialogVisible.value = false;
});
const childDialogOpen = computed(
  () =>
    editDialogVisible.value ||
    groupEditDialogVisible.value ||
    batchMoveDialogVisible.value ||
    descriptionSettingsVisible.value ||
    transcriptionSettingsVisible.value ||
    mediaPreviewVisible.value ||
    (!!viewedImageUrl && imageViewer.state.value.visible)
);
const editingDraftAsset = computed(
  () =>
    !!editingAsset.value && !!manager.getDraftPreview(editingAsset.value.path)
);

// 处理资产点击
const handleAssetClick = (asset: AgentAsset) => {
  if (manager.isSelectionMode.value) {
    manager.toggleAssetSelection(asset);
  } else {
    handlePreview(asset);
  }
};

// 预览资产
const handlePreview = async (asset: AgentAsset) => {
  const request = ++previewRequest;
  const [url, poster] = await Promise.all([
    manager.getAssetUrl(asset.path),
    asset.type === "audio" && asset.thumbnailPath
      ? manager.getAssetUrl(asset.thumbnailPath)
      : "",
  ]);
  if (!url || request !== previewRequest || !manager.findAsset(asset)) return;
  previewedAsset.value = asset;
  if (asset.type === "image") {
    viewedImageUrl = url;
    imageViewer.show(url);
  } else {
    mediaPreviewType.value = asset.type;
    mediaPreviewUrl.value = url;
    mediaPreviewPoster.value = poster;
    mediaPreviewTitle.value = asset.filename || "预览";
    mediaPreviewVisible.value = true;
  }
};

// 复制资产引用
const handleCopyId = (asset: AgentAsset) => {
  const refText = buildLibraryAssetRef(asset, {
    assetGroups: manager.assetGroups.value,
  });
  copy(refText);
  customMessage.success(`已复制引用: ${refText}`);
};

// 打开编辑弹窗
const openEditDialog = (asset: AgentAsset) => {
  editingAsset.value = asset;
  editDialogVisible.value = true;
};

// 保存编辑
const handleSaveEdit = (form: {
  id: string;
  description: string;
  group: string;
}) => {
  if (!editingAsset.value) return;
  const success = manager.saveEdit(editingAsset.value, form);
  if (success) {
    editDialogVisible.value = false;
  }
};

// 打开创建分组弹窗
const openCreateGroupDialog = () => {
  editingGroup.value = null;
  groupEditDialogVisible.value = true;
};

// 打开编辑分组弹窗
const openEditGroupDialog = (group: AssetGroup) => {
  editingGroup.value = group;
  groupEditDialogVisible.value = true;
};

// 保存分组
const handleSaveGroup = (
  form: Omit<AssetGroup, "sortOrder">,
  isEdit: boolean
) => {
  const success = manager.saveGroup(form, isEdit);
  if (success) {
    groupEditDialogVisible.value = false;
  }
};

// 打开批量移动弹窗
const openBatchMoveDialog = () => {
  if (manager.selectedAssetIds.value.size === 0) return;
  batchMoveDialogVisible.value = true;
};

// 确认批量移动
const handleBatchMoveConfirm = (targetGroup: string) => {
  manager.handleBatchMove(targetGroup);
  batchMoveDialogVisible.value = false;
};

// DropZone hint 计算
const dropZoneHint = computed(() => {
  const base = "支持图片、音频、视频等多种格式，可粘贴剪贴板文件";
  if (
    manager.selectedGroup.value !== "all" &&
    manager.selectedGroup.value !== "default"
  ) {
    return `${base} (将自动添加到 ${manager.getGroupDisplayName(manager.selectedGroup.value)} 分组)`;
  }
  return base;
});
</script>

<template>
  <div
    class="agent-assets-manager"
    :class="{ 'is-disabled': !manager.canEdit.value }"
    @paste="manager.handlePaste"
  >
    <!-- 侧边栏：分组 -->
    <AgentAssetsSidebar
      :agent-id="agentId"
      :selected-group="manager.selectedGroup.value"
      :sorted-groups="manager.sortedGroups.value"
      :group-counts="manager.groupCounts.value"
      :has-ungrouped-assets="manager.hasUngroupedAssets.value"
      @update:selected-group="manager.selectedGroup.value = $event"
      @reorder-groups="manager.reorderGroups"
      @create-group="openCreateGroupDialog"
      @edit-group="openEditGroupDialog"
      @delete-group="manager.deleteGroup"
      @copy-group-macro="manager.copyGroupMacro"
      @drop-on-group="manager.handleDropOnGroup"
    />

    <!-- 主内容区 -->
    <div class="main-content">
      <!-- 顶部工具栏 -->
      <AgentAssetsToolbar
        :is-selection-mode="manager.isSelectionMode.value"
        :selected-count="manager.selectedAssetIds.value.size"
        :filtered-total="manager.filteredAssets.value.length"
        :is-uploading="manager.isUploading.value"
        :is-generating="generation.running.value"
        @generate-descriptions="runDescriptionBatch"
        @description-settings="descriptionSettingsVisible = true"
        :search-query="manager.searchQuery.value"
        :sort-by="manager.sortBy.value"
        @update:search-query="manager.searchQuery.value = $event"
        @update:sort-by="manager.sortBy.value = $event"
        @toggle-selection-mode="manager.toggleSelectionMode"
        @toggle-select-all="manager.toggleSelectAll"
        @batch-move="openBatchMoveDialog"
        @batch-delete="manager.handleBatchDelete"
        @open-assets-dir="manager.handleOpenAssetsDir"
        @upload-click="manager.selectAssetFiles"
      />

      <section
        v-if="generation.jobs.value.length"
        class="description-progress"
        aria-label="描述生成进度"
        aria-live="polite"
      >
        <div class="description-progress-header">
          <span
            >{{
              generation.running.value
                ? "正在生成描述"
                : generation.cancelled.value
                  ? "描述生成已取消"
                  : "描述生成完成"
            }}
            · {{ generation.completed.value }}/{{
              generation.jobs.value.length
            }}</span
          >
          <div class="description-progress-actions">
            <el-button
              v-if="generation.running.value"
              size="small"
              @click="cancelDescriptionBatch"
              >取消生成</el-button
            >
            <template v-else>
              <el-button
                v-if="generation.failed.value.length"
                size="small"
                @click="runDescriptionBatch(true, true)"
                >重试失败项</el-button
              >
              <el-button
                v-if="generation.failed.value.length"
                size="small"
                @click="descriptionSettingsVisible = true"
                >生成设置</el-button
              >
              <el-button size="small" @click="generation.clear">关闭</el-button>
            </template>
          </div>
        </div>
        <el-progress
          :percentage="
            Math.round(
              (generation.completed.value / generation.jobs.value.length) * 100
            )
          "
          :show-text="false"
          :stroke-width="4"
        />
        <div class="description-progress-summary">
          {{ generation.running.value ? "已生成" : "已填入" }}
          {{ generation.succeeded.value }} 项<span
            v-if="generation.skipped.value"
          >
            · 跳过
            {{ generation.skipped.value }} 项（已有描述或资产已更改）</span
          ><span v-if="generation.failed.value.length">
            · 失败 {{ generation.failed.value.length }} 项</span
          >
        </div>
        <details
          v-if="generation.failed.value.length"
          class="description-failures"
        >
          <summary>查看失败原因</summary>
          <div
            v-for="job in generation.failed.value"
            :key="job.asset.path"
            class="description-failure"
          >
            <strong>{{ job.asset.filename }}</strong
            ><span>{{ job.error }}</span>
          </div>
        </details>
        <p v-if="generation.running.value" class="description-progress-note">
          关闭资产管理后任务继续在后台执行，可在工具任务中查看结果。
        </p>
      </section>

      <!-- 主体区域 -->
      <div class="main-body">
        <!-- 空状态 -->
        <div
          v-if="manager.filteredAssets.value.length === 0"
          class="empty-state"
        >
          <el-empty
            :description="
              manager.searchQuery.value
                ? '未找到匹配的资产'
                : '暂无资产，拖拽文件或点击上传按钮添加'
            "
            :image-size="100"
          />
        </div>

        <!-- 资产列表网格 -->
        <AgentAssetsGrid
          v-else
          :assets="manager.filteredAssets.value"
          :agent-id="agentId"
          :is-selection-mode="manager.isSelectionMode.value"
          :selected-asset-ids="manager.selectedAssetIds.value"
          @asset-click="handleAssetClick"
          @toggle-selection="manager.toggleAssetSelection"
          @preview="handlePreview"
          @copy-id="handleCopyId"
          @edit="openEditDialog"
          @delete="manager.handleDeleteAsset"
          @drag-start="manager.handleDragStart"
          @drag-end="manager.handleDragEnd"
        />

        <!-- 覆盖层模式的 DropZone -->
        <DropZone
          overlay
          hide-content
          show-overlay-on-drag
          placeholder="上传到当前分组"
          :hint="dropZoneHint"
          :icon="Plus"
          :disabled="!manager.canEdit.value || childDialogOpen"
          emit-files
          prefer-file-objects
          @drop="manager.handleFileUpload"
          @files-dropped="manager.handleFileObjectsUpload"
        />
      </div>
    </div>

    <AgentAssetDescriptionSettingsDialog
      v-model="descriptionSettingsVisible"
      @open-transcription-settings="openTranscriptionSettings"
    />
    <BaseDialog
      :model-value="transcriptionSettingsVisible"
      @update:model-value="updateTranscriptionSettingsVisible"
      title="转写服务配置"
      width="800px"
      height="80vh"
      :show-footer="false"
    >
      <TranscriptionSettings v-if="transcriptionSettingsVisible" />
    </BaseDialog>

    <!-- 弹窗群 -->
    <AgentAssetEditDialog
      v-model="editDialogVisible"
      :asset="editingAsset"
      :sorted-groups="manager.sortedGroups.value"
      :generate-description="generateDescription"
      :generation-disabled="generation.running.value || !manager.canEdit.value"
      :staged="editingDraftAsset"
      @description-settings="descriptionSettingsVisible = true"
      @save="handleSaveEdit"
    />

    <AgentGroupEditDialog
      v-model="groupEditDialogVisible"
      :group="editingGroup"
      :groups="manager.assetGroups.value"
      @save="handleSaveGroup"
    />

    <AgentBatchMoveDialog
      v-model="batchMoveDialogVisible"
      :sorted-groups="manager.sortedGroups.value"
      @confirm="handleBatchMoveConfirm"
    />

    <AgentMediaPreview
      v-model="mediaPreviewVisible"
      :type="mediaPreviewType"
      :url="mediaPreviewUrl"
      :title="mediaPreviewTitle"
      :poster="mediaPreviewPoster"
    />
  </div>
</template>

<style scoped>
.description-progress {
  padding: 12px 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-light);
  font-size: 13px;
}
.description-progress-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.description-progress-actions {
  display: flex;
  gap: 8px;
}
.description-progress-summary {
  margin-top: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.description-failures {
  margin-top: 8px;
  max-height: 150px;
  overflow: auto;
}
.description-failures summary {
  cursor: pointer;
  color: var(--el-color-warning);
}
.description-failure {
  display: flex;
  gap: 8px;
  padding-top: 6px;
  overflow-wrap: anywhere;
}
.description-failure strong {
  flex-shrink: 0;
  max-width: 35%;
}
.agent-assets-manager {
  display: flex;
  height: 100%;
  min-height: 400px;
  background-color: var(--el-bg-color);
  overflow: hidden;
}

.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background-color: var(--el-bg-color);
  position: relative;
}

.main-body {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}

.empty-state {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--el-text-color-secondary);
}

.is-disabled {
  opacity: 0.7;
  pointer-events: none;
}
</style>
