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
import { ref, computed, onMounted, onUnmounted, watch, h } from "vue";
import { useMediaSource } from "@/composables/useMediaSource";
import { format } from "date-fns";
import { invoke } from "@/platform/native/core";
import { join } from "@/platform/native/path";
import { ElMessageBox } from "element-plus";
import {
  Film,
  Mic,
  Music,
  Image as ImageIcon,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  AlertCircle,
  XCircle,
  RefreshCcw,
  RotateCw,
  ImagePlus,
  Trash2 as TrashIcon,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Wallpaper,
} from "lucide-vue-next";
import type { ComfyRun } from "@/shared/runtime/comfyui";
import { useWorkflowResult } from "../composables/useComfyTasks";
import type { MediaTask } from "../types";
import { isAudioOutputTaskType } from "../types";
import type { Asset } from "@/types/asset-management";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useImageViewer } from "@/composables/useImageViewer";
import { useMediaGenStore } from "../stores/mediaGenStore";
import AudioWaveform from "@/components/common/AudioWaveform.vue";
import MediaSourceLinks from "./MediaSourceLinks.vue";
import WallpaperAssetMenu from "@/components/common/WallpaperAssetMenu.vue";
import GalleryMarks from "./GalleryMarks.vue";
import { useGalleryPreview } from "../composables/useGalleryPreview";
import MediaTaskMoreMenu from "./MediaTaskMoreMenu.vue";

const props = defineProps<{
  task: MediaTask;
  retrying?: boolean;
  layout?: "grid" | "list";
  listLayout?: "wide" | "wrapped" | "stacked";
}>();

const emit = defineEmits<{
  (e: "remove", id: string): void;
  (e: "refetch", run: ComfyRun): void;
  (e: "cancel", id: string): void;
  (e: "retry", task: MediaTask): void;
  (e: "download", task: MediaTask, asset: Asset | undefined): void;
  (e: "copyPrompt", prompt: string): void;
  (e: "copyResult", task: MediaTask, asset: Asset | undefined): void;
  (e: "add-reference", asset: Asset): void;
}>();

const {
  getAssetUrl,
  getAssetBasePath,
  convertToAssetProtocol,
  ensureAudioWaveform,
  getAssetById,
} = assetManagerEngine;
const { task, loading: loadingResult } = useWorkflowResult(() => props.task);
const run = computed(() => task.value.comfy?.run);
const editor = computed(() => !!run.value && "editorAssetIds" in run.value);
const resultSource = computed(() =>
  task.value.comfy ? "comfyui" : "media-generator"
);
const taskTitle = computed(() =>
  task.value.comfy
    ? editor.value
      ? "编辑器收录"
      : (run.value?.appName ?? "工作流应用")
    : task.value.input.modelId
);
const description = computed(() =>
  run.value
    ? `${run.value.target.name} · ${run.value.target.apiBaseUrl}`
    : task.value.comfy
      ? "工作流提交"
      : task.value.input.prompt
);
const imageViewer = useImageViewer();
const { showResults } = useGalleryPreview();
const store = useMediaGenStore();

// 结果多图支持
const resultItems = ref<{ asset: Asset; url: string }[]>([]);
const resultAssetUrls = computed(() =>
  resultItems.value.map((item) => item.url)
);
const activeResultIndex = ref(0);
const { src: videoPlaybackSrc } = useMediaSource(() =>
  props.task.type === "video"
    ? resultAssetUrls.value[activeResultIndex.value]
    : undefined
);
const referenceBasePath = ref("");
const references = computed(() => {
  if (!referenceBasePath.value) return [];
  const input = props.task.input;
  const attachments: Asset[] = Array.isArray(input.params?.inputAttachments)
    ? input.params.inputAttachments
    : [];
  // 任务保存的是相对路径；跳过失效缩略图时仍按原路径匹配附件。
  return (input.referenceAssetIds ?? []).flatMap((path) => {
    const url = convertToAssetProtocol(path, referenceBasePath.value);
    if (!url) return [];
    const asset = attachments.find(
      (item) => item?.id && item.type === "image" && item.path === path
    );
    return [{ url, asset }];
  });
});
const videoPosterUrl = ref<string>("");

const hasReferenceImages = computed(() => references.value.length > 0);
const hasMultipleResults = computed(() => resultAssetUrls.value.length > 1);
const visibleReferences = computed(() =>
  props.layout === "list" ? references.value.slice(0, 3) : references.value
);
const extraReferences = computed(() =>
  Math.max(0, references.value.length - visibleReferences.value.length)
);

const showFullError = () => {
  ElMessageBox.alert(props.task.error || "生成失败", "错误详情", {
    confirmButtonText: "关闭",
    lockScroll: false,
    customStyle: {
      maxWidth: "560px",
      width: "560px",
    },
    message: h(
      "p",
      {
        style: {
          margin: 0,
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
          maxHeight: "50vh",
          overflowY: "auto",
          lineHeight: 1.6,
        },
      },
      props.task.error || "生成失败"
    ),
  });
};

const showFullPrompt = () => {
  ElMessageBox.alert(
    h(
      "pre",
      {
        style: {
          margin: 0,
          maxHeight: "60vh",
          overflow: "auto",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          lineHeight: 1.6,
          fontFamily: "inherit",
        },
      },
      props.task.input.prompt
    ),
    props.task.backendTaskId && !props.task.inputComplete
      ? "提示词摘要"
      : "完整提示词",
    {
      confirmButtonText: "关闭",
      lockScroll: false,
      customStyle: {
        width: "720px",
        maxWidth: "calc(100vw - 48px)",
      },
    }
  );
};

const getResultAssets = () =>
  task.value.resultAssets?.length
    ? task.value.resultAssets
    : props.task.resultAsset
      ? [props.task.resultAsset]
      : [];

const activeResultAsset = computed(
  () => resultItems.value[activeResultIndex.value]?.asset
);

const selectedResult = computed(
  () => activeResultAsset.value ?? getResultAssets()[0]
);

const loadResultUrls = async () => {
  const assets = getResultAssets();
  if (assets.length === 0) {
    resultItems.value = [];
    videoPosterUrl.value = "";
    return;
  }
  const items: { asset: Asset; url: string }[] = [];
  for (const asset of assets) {
    const url = await getAssetUrl(asset);
    if (url) items.push({ asset, url });

    if (asset.type === "video") {
      let currentAsset = asset;
      if (!currentAsset.thumbnailPath) {
        try {
          const latest = await getAssetById(asset.id);
          if (latest) {
            currentAsset = latest;
          }
        } catch (e) {
          console.error("获取最新资产失败", e);
        }
      }
      if (currentAsset.thumbnailPath) {
        videoPosterUrl.value = await getAssetUrl(currentAsset, true);
      }
    }
  }
  resultItems.value = items;
  // 重置索引
  if (activeResultIndex.value >= items.length) {
    activeResultIndex.value = 0;
  }
};

watch(
  () => props.task.input.referenceAssetIds?.length,
  async (count) => {
    if (count && !referenceBasePath.value) {
      referenceBasePath.value = await getAssetBasePath();
    }
  },
  { immediate: true }
);

/** 点击参考图 → 打开预览，支持切换 */
const openReferencePreview = (index: number) => {
  if (references.value.length > 0) {
    imageViewer.show(
      references.value.map((item) => item.url),
      index
    );
  }
};

/** 切换结果图索引 */
const prevResult = () => {
  if (activeResultIndex.value > 0) activeResultIndex.value--;
};
const nextResult = () => {
  if (activeResultIndex.value < resultAssetUrls.value.length - 1)
    activeResultIndex.value++;
};

const addActiveResultAsReference = (event: MouseEvent) => {
  event.stopPropagation();
  if (activeResultAsset.value) {
    emit("add-reference", activeResultAsset.value);
  }
};

/** 音频波形数据（从 resultAsset 的 metadata 中提取） */
const audioWaveform = ref<number[]>([]);
const samplingAssetIds = new Set<string>();
const localWaveformCache = new Map<string, number[]>();
let isUnmounted = false;

/** 加载音频波形数据 */
const loadAudioWaveform = async () => {
  const assets = getResultAssets();
  const asset = assets[activeResultIndex.value] || assets[0];
  if (!asset || asset.type !== "audio") {
    audioWaveform.value = [];
    return;
  }

  // 1. 优先从本地组件缓存中获取，避免重复的 IPC 状态查询
  if (localWaveformCache.has(asset.id)) {
    audioWaveform.value = localWaveformCache.get(asset.id)!;
    return;
  }

  // 2. 如果传入的资产对象本身就带有波形数据，直接缓存并使用
  if (asset.metadata?.audioWaveform?.length) {
    localWaveformCache.set(asset.id, asset.metadata.audioWaveform);
    audioWaveform.value = asset.metadata.audioWaveform;
    return;
  }

  // 没有波形数据，尝试在后台采样（内部会先校验后端数据库，有了就不重复采样）
  if (samplingAssetIds.has(asset.id)) return;
  samplingAssetIds.add(asset.id);
  try {
    const updatedAsset = await ensureAudioWaveform(asset);
    if (isUnmounted) return;

    const currentAssets = getResultAssets();
    const currentAsset =
      currentAssets[activeResultIndex.value] || currentAssets[0];
    if (
      currentAsset?.id === asset.id &&
      updatedAsset.metadata?.audioWaveform?.length
    ) {
      localWaveformCache.set(asset.id, updatedAsset.metadata.audioWaveform);
      audioWaveform.value = updatedAsset.metadata.audioWaveform;

      // 4. 将更新后的资产写回到全局任务状态和会话节点中，实现状态自愈与持久化闭环
      try {
        // 更新全局任务池状态
        store.updateTaskStatus(props.task.id, props.task.status, {
          resultAsset: updatedAsset,
          resultAssets: [updatedAsset],
        });

        // 如果关联了会话节点，同步更新节点快照以持久化到本地 JSON
        const node = store.nodes[props.task.id];
        if (node) {
          const updatedTask = {
            ...props.task,
            resultAsset: updatedAsset,
            resultAssets: [updatedAsset],
          };
          store.updateNodeData(props.task.id, {
            metadata: {
              ...node.metadata,
              taskSnapshot: updatedTask,
            },
          });
        }
      } catch (err) {
        console.error("同步更新音频波形任务状态失败", err);
      }
    }
  } finally {
    samplingAssetIds.delete(asset.id);
  }
};

onMounted(() => {
  loadResultUrls();
  loadAudioWaveform();
});

watch(
  () => [task.value.status, task.value.resultAsset, task.value.resultAssets],
  () => {
    loadResultUrls();
    loadAudioWaveform();
  },
  { deep: true }
);

watch(activeResultIndex, () => {
  loadAudioWaveform();
});

onUnmounted(() => {
  isUnmounted = true;
  samplingAssetIds.clear();
});

const getTaskIcon = (type: string) => {
  switch (type) {
    case "video":
      return Film;
    case "speech":
      return Mic;
    case "music":
    case "audio":
      return Music;
    default:
      return ImageIcon;
  }
};

const getStatusType = (status: string) => {
  switch (status) {
    case "completed":
      return "success";
    case "processing":
      return "primary";
    case "error":
      return "danger";
    case "cancelled":
      return "info";
    default:
      return "info";
  }
};

const getStatusLabel = (status: string) => {
  if (props.task.comfy) {
    if (editor.value) return "已收录";
    if (status === "cancelled") return "已停止等待";
    if (status === "unconfirmed") return "待核对";
    if (status === "processing") return "处理中";
  }
  switch (status) {
    case "completed":
      return "已完成";
    case "processing":
      return "生成中";
    case "error":
      return "失败";
    case "cancelled":
      return "已取消";
    case "pending":
      return (props.task.backendTaskId && props.task.statusText) || "排队中";
    default:
      return status;
  }
};

const getTaskResolution = (task: MediaTask) => {
  // 音频类型不显示分辨率（audio 已在 normalizeMediaTaskType 中归一化为 speech）
  if (task.type === "speech" || task.type === "music") {
    return "";
  }
  const asset = selectedResult.value;
  if (asset?.metadata?.width && asset?.metadata?.height) {
    return `${asset.metadata.width}x${asset.metadata.height}`;
  }
  if (task.input.params?.size) {
    return task.input.params.size;
  }
  return "";
};

const handleVideoEnter = (e: Event) => {
  const video = e.target as HTMLVideoElement;
  if (video) {
    video.play().catch(() => {});
  }
};

const handleVideoLeave = (e: Event) => {
  const video = e.target as HTMLVideoElement;
  if (video) {
    video.pause();
  }
};

/** 打开文件所在位置 */
const openFileDirectory = async () => {
  const asset = selectedResult.value;
  if (!asset || !asset.path) return;
  try {
    const basePath = await getAssetBasePath();
    const absolutePath = await join(basePath, asset.path);
    await invoke("open_file_directory", { filePath: absolutePath });
  } catch (err) {
    console.error("打开文件所在目录失败", err);
  }
};
</script>

<template>
  <div
    class="task-card"
    :class="[
      task.status,
      { 'task-card-list': layout === 'list' },
      layout === 'list' && `task-card-list-${listLayout ?? 'wide'}`,
    ]"
  >
    <!-- 卡片头部 -->
    <div class="task-header">
      <div class="task-type">
        <el-icon><component :is="getTaskIcon(task.type)" /></el-icon>
        <span class="model-name" :title="taskTitle">{{ taskTitle }}</span>
        <el-tag v-if="task.comfy" size="small">ComfyUI</el-tag>
        <el-tag v-else-if="task.backendTaskId" size="small" type="info"
          >Agent</el-tag
        >
      </div>
      <div class="task-time">
        <el-icon><Clock /></el-icon>
        <span>{{ format(task.createdAt, "HH:mm:ss") }}</span>
      </div>
    </div>

    <!-- 任务内容预览 -->
    <div class="task-content">
      <div class="prompt-wrapper">
        <div
          class="prompt-preview"
          :title="task.comfy || layout !== 'list' ? description : undefined"
        >
          {{ description }}
        </div>
        <div v-if="!task.comfy" class="prompt-actions">
          <el-tooltip
            v-if="layout === 'list'"
            :content="
              task.backendTaskId && !task.inputComplete
                ? '查看提示词摘要'
                : '查看完整提示词'
            "
            placement="top"
            :show-after="300"
          >
            <el-button
              :icon="Maximize2"
              link
              class="expand-prompt-btn"
              aria-label="查看完整提示词"
              @click="showFullPrompt"
            />
          </el-tooltip>
          <el-tooltip content="复制提示词" placement="top" :show-after="500">
            <el-button
              :icon="Copy"
              link
              class="copy-prompt-btn"
              aria-label="复制提示词"
              @click="emit('copyPrompt', task.input.prompt)"
            />
          </el-tooltip>
          <el-tooltip
            v-if="layout === 'list' && hasReferenceImages"
            :content="`查看 ${references.length} 张参考图`"
            placement="top"
            :show-after="500"
          >
            <el-button
              :icon="ImageIcon"
              link
              class="reference-count-trigger"
              :aria-label="`查看 ${references.length} 张参考图`"
              @click="openReferencePreview(0)"
            >
              {{ references.length }}
            </el-button>
          </el-tooltip>
        </div>
      </div>

      <!-- 结果展示区域 -->
      <div class="result-row" :class="{ 'has-reference': hasReferenceImages }">
        <!-- 列表模式压缩显示参考图；网格模式保留完整参考图列表。 -->
        <div v-if="hasReferenceImages" class="reference-panel">
          <div class="reference-label">参考图 ({{ references.length }})</div>
          <div class="reference-list">
            <div
              v-for="({ url, asset }, idx) in visibleReferences"
              :key="idx"
              class="reference-thumb"
              @click="openReferencePreview(idx)"
            >
              <img :src="url" alt="参考图" loading="lazy" />
              <span v-if="idx === 2 && extraReferences" class="reference-more">
                +{{ extraReferences }}
              </span>
              <div class="reference-overlay">
                <el-tooltip content="预览" placement="top" :show-after="500">
                  <button
                    type="button"
                    class="preview-action-btn"
                    :aria-label="`查看第 ${idx + 1} 张参考图${idx === 2 && extraReferences ? `，还有 ${extraReferences} 张` : ''}`"
                    @click.stop="openReferencePreview(idx)"
                  >
                    <ExternalLink :size="16" />
                  </button>
                </el-tooltip>
                <el-tooltip
                  v-if="asset"
                  content="添加到参考图"
                  placement="top"
                  :show-after="500"
                >
                  <button
                    type="button"
                    class="preview-action-btn add-reference-btn"
                    :aria-label="`添加第 ${idx + 1} 张参考图到输入`"
                    @click.stop="emit('add-reference', asset)"
                  >
                    <ImagePlus :size="16" />
                  </button>
                </el-tooltip>
              </div>
            </div>
          </div>
        </div>

        <!-- 结果区域 -->
        <div
          class="result-area"
          :class="{ 'is-audio-result': isAudioOutputTaskType(task.type) }"
        >
          <!-- 完成状态：显示缩略图/视频 -->
          <div
            v-if="
              task.comfy && task.status === 'completed' && !activeResultAsset
            "
            class="status-container pending"
          >
            {{ loadingResult ? "正在读取图片…" : "图片已移除或暂时无法读取" }}
          </div>
          <template v-else-if="task.status === 'completed'">
            <div
              class="media-preview"
              @click="showResults(resultItems, activeResultIndex, resultSource)"
            >
              <img
                v-if="task.type === 'image'"
                :src="resultAssetUrls[activeResultIndex] || ''"
                alt="result"
                loading="lazy"
              />
              <div
                v-else-if="task.type === 'video'"
                class="video-preview-wrapper"
              >
                <video
                  :src="videoPlaybackSrc"
                  crossorigin="anonymous"
                  :poster="videoPosterUrl"
                  muted
                  loop
                  playsinline
                  preload="none"
                  @mouseenter="handleVideoEnter"
                  @mouseleave="handleVideoLeave"
                  class="video-preview"
                ></video>
                <div class="video-badge">
                  <el-icon><Film /></el-icon>
                </div>
              </div>
              <div v-else class="audio-preview">
                <AudioWaveform
                  :waveform="audioWaveform"
                  :height="80"
                  :bar-width="4"
                  :bar-gap="2"
                  color="var(--el-color-primary)"
                />
                <div class="audio-overlay">
                  <el-icon><ExternalLink /></el-icon>
                  <span>{{
                    task.type === "speech" ? "点击播放语音" : "点击播放音乐"
                  }}</span>
                </div>
              </div>
              <div class="overlay">
                <WallpaperAssetMenu
                  v-if="task.type === 'image' && activeResultAsset"
                  :asset="activeResultAsset"
                >
                  <template #default="{ busy }">
                    <button
                      type="button"
                      class="preview-action-btn"
                      :disabled="busy"
                      :aria-busy="busy"
                      aria-label="壁纸操作"
                      @click.stop
                    >
                      <Loader2 v-if="busy" :size="22" class="is-loading" />
                      <Wallpaper v-else :size="22" />
                    </button>
                  </template>
                </WallpaperAssetMenu>
                <el-tooltip content="预览" placement="top" :show-after="500">
                  <button
                    type="button"
                    class="preview-action-btn"
                    aria-label="预览当前结果"
                    @click.stop="
                      showResults(resultItems, activeResultIndex, resultSource)
                    "
                  >
                    <ExternalLink :size="22" />
                  </button>
                </el-tooltip>
                <el-tooltip
                  v-if="task.type === 'image' && activeResultAsset"
                  content="添加到参考图"
                  placement="top"
                  :show-after="500"
                >
                  <button
                    type="button"
                    class="preview-action-btn add-reference-btn"
                    aria-label="添加当前结果到参考图"
                    @click="addActiveResultAsReference"
                  >
                    <ImagePlus :size="22" />
                  </button>
                </el-tooltip>
                <GalleryMarks
                  v-if="activeResultAsset"
                  v-slot="{ action, busy }"
                  class="result-marks"
                  :asset-id="activeResultAsset.id"
                  :source="resultSource"
                >
                  <el-tooltip
                    :content="action.label"
                    placement="top"
                    :show-after="500"
                  >
                    <button
                      type="button"
                      class="preview-action-btn"
                      :aria-label="action.label"
                      :aria-pressed="action.pressed"
                      :disabled="busy"
                      @click.stop="action.run"
                    >
                      <component
                        :is="action.icon"
                        :size="22"
                        :fill="action.pressed ? 'currentColor' : 'none'"
                      />
                    </button>
                  </el-tooltip>
                </GalleryMarks>
              </div>
              <div v-if="getTaskResolution(task)" class="media-info-tag">
                {{ getTaskResolution(task) }}
              </div>
            </div>
            <!-- 多图切换指示器 -->
            <div v-if="hasMultipleResults" class="result-nav">
              <button
                class="nav-btn"
                :disabled="activeResultIndex === 0"
                @click.stop="prevResult"
              >
                <el-icon><ChevronLeft /></el-icon>
              </button>
              <span class="nav-indicator"
                >{{ activeResultIndex + 1 }} /
                {{ resultAssetUrls.length }}</span
              >
              <button
                class="nav-btn"
                :disabled="activeResultIndex === resultAssetUrls.length - 1"
                @click.stop="nextResult"
              >
                <el-icon><ChevronRight /></el-icon>
              </button>
            </div>
          </template>

          <!-- 处理中状态 -->
          <template v-else-if="task.status === 'processing'">
            <div class="status-container processing">
              <el-icon class="is-loading"><Loader2 /></el-icon>
              <div class="progress-info">
                <el-progress
                  v-if="!task.comfy"
                  :percentage="task.progress"
                  :stroke-width="4"
                  striped
                  striped-flow
                  :show-text="false"
                />
                <span class="status-text">{{
                  task.statusText || "正在生成中..."
                }}</span>
              </div>
            </div>
          </template>

          <!-- 错误状态 -->
          <template v-else-if="task.status === 'error'">
            <div class="status-container error">
              <el-icon><AlertCircle /></el-icon>
              <el-tooltip
                :content="task.error || '生成失败'"
                placement="top"
                popper-class="media-task-error-tooltip"
                :show-after="300"
              >
                <span class="error-msg clickable" @click="showFullError">
                  {{
                    task.mediaAssetRetry ? "入库失败" : task.error || "生成失败"
                  }}
                </span>
              </el-tooltip>
              <MediaSourceLinks
                v-if="task.mediaAssetRetry"
                :source="task.mediaAssetRetry"
              />
            </div>
          </template>

          <!-- 等待状态 -->
          <template v-else>
            <div class="status-container pending">
              <el-icon><Clock /></el-icon>
              <span>{{
                task.status === "unconfirmed"
                  ? "暂无结果状态，可从原服务重取"
                  : task.status === "cancelled"
                    ? run
                      ? "服务端可能仍在运行"
                      : "已取消"
                    : (task.backendTaskId && task.statusText) || "排队等待中..."
              }}</span>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- 卡片底部操作栏 -->
    <div class="task-footer">
      <el-tag
        :type="getStatusType(task.status)"
        size="small"
        class="status-tag"
      >
        {{ getStatusLabel(task.status) }}
      </el-tag>

      <div class="actions">
        <el-tooltip
          v-if="task.comfy && task.status === 'processing'"
          content="只结束本地等待，服务端任务可能继续运行"
          placement="top"
        >
          <el-button
            size="small"
            type="warning"
            plain
            @click="emit('cancel', task.id)"
            >停止等待</el-button
          >
        </el-tooltip>
        <el-button
          v-else-if="run && !editor && !loadingResult && !activeResultAsset"
          size="small"
          type="primary"
          plain
          :loading="retrying"
          @click="emit('refetch', run)"
          >重取结果</el-button
        >
        <el-tooltip
          v-else-if="task.status === 'processing' || task.status === 'pending'"
          content="取消任务"
          placement="top"
          :show-after="500"
        >
          <el-button
            :icon="XCircle"
            circle
            size="small"
            type="warning"
            plain
            @click="emit('cancel', task.id)"
          />
        </el-tooltip>
        <el-button
          v-if="task.status === 'error' && task.mediaAssetRetry"
          :icon="RotateCw"
          size="small"
          type="primary"
          plain
          class="retry-import-button"
          @click="store.retryTaskAssetImport(task.id)"
          >重试入库</el-button
        >
        <el-tooltip
          v-if="!task.comfy && (!task.backendTaskId || task.inputComplete)"
          content="重新生成（填充提示词与参考图到输入框）"
          placement="top"
          :show-after="500"
        >
          <el-button
            :icon="RefreshCcw"
            circle
            size="small"
            aria-label="重新生成"
            @click="emit('retry', task)"
          />
        </el-tooltip>
        <el-tooltip
          v-if="
            task.status === 'completed' && (!task.comfy || activeResultAsset)
          "
          content="复制结果"
          placement="top"
          :show-after="500"
        >
          <el-button
            :icon="Copy"
            circle
            size="small"
            @click="emit('copyResult', task, selectedResult)"
          />
        </el-tooltip>
        <MediaTaskMoreMenu
          v-if="
            task.status === 'completed' && (!task.comfy || activeResultAsset)
          "
          :task="task"
          @download="emit('download', task, selectedResult)"
          @open-directory="openFileDirectory"
        />
        <el-tooltip
          v-if="!task.comfy || task.status !== 'processing'"
          :content="task.comfy ? '从列表移除' : '删除'"
          placement="top"
          :show-after="500"
        >
          <el-button
            :icon="TrashIcon"
            circle
            size="small"
            type="danger"
            plain
            @click="emit('remove', task.id)"
          />
        </el-tooltip>
      </div>
    </div>
  </div>
</template>

<style scoped>
.task-card {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  min-width: 0;
  height: 350px; /* 统一卡片高度 */
}

.task-card:hover {
  border-color: var(--el-color-primary);
}

.task-card-list {
  display: grid;
  grid-template-columns:
    minmax(145px, 180px) minmax(280px, 1fr) minmax(208px, 228px)
    208px;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  height: 100%;
  border-radius: 8px;
  transition:
    border-color 0.2s,
    background-color 0.2s;
}

.task-card-list .task-header {
  box-sizing: border-box;
  grid-column: 1;
  min-width: 0;
  height: 100%;
  padding: 8px 10px;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 5px;
  border-right: var(--border-width) solid var(--border-color);
  border-bottom: 0;
}

.task-card-list .task-type {
  width: 100%;
  min-width: 0;
}

.task-card-list .task-time {
  font-size: 10px;
}

.task-card-list .task-content {
  display: contents;
}

.task-card-list .prompt-wrapper {
  box-sizing: border-box;
  grid-column: 2;
  align-items: center;
  height: 100%;
  min-width: 0;
  padding: 8px 12px;
  border-right: var(--border-width) solid var(--border-color);
}

.task-card-list .prompt-preview {
  min-width: 0;
  min-height: 0;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.prompt-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
}

.task-card-list .prompt-actions .el-button {
  width: 26px;
  height: 26px;
  margin-left: 0;
  padding: 4px;
}

.task-card-list .copy-prompt-btn,
.task-card-list .expand-prompt-btn {
  opacity: 0.7;
}

.task-card-list .result-row {
  box-sizing: border-box;
  grid-column: 3;
  align-items: center;
  width: auto;
  height: 100%;
  flex: none;
  gap: 6px;
  min-width: 0;
  padding: 8px;
  border-right: var(--border-width) solid var(--border-color);
}

.task-card-list .result-row.has-reference .reference-panel {
  flex: 0 0 100px;
  height: 100%;
  justify-content: center;
  gap: 4px;
  overflow: hidden;
}

.task-card-list .reference-label {
  font-size: 9px;
  line-height: 12px;
  text-align: center;
}

.task-card-list .reference-list {
  height: 44px;
  display: flex;
  flex: none;
  flex-direction: row;
  align-items: center;
  gap: 4px;
  max-height: none;
  overflow: hidden;
}

.task-card-list .reference-thumb {
  width: 28px;
  height: 28px;
  box-sizing: border-box;
  overflow: visible;
  border-radius: 4px;
}

.task-card-list .reference-thumb img,
.task-card-list .reference-more {
  border-radius: inherit;
}

.task-card-list .reference-overlay {
  --action-size: 20px;
  inset: -9px 0;
  flex-direction: column;
  gap: 2px;
}

.task-card-list .reference-more {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--el-color-white);
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
  background-color: var(--el-overlay-color);
  pointer-events: none;
}

.task-card-list .result-area {
  flex: 1;
  width: auto;
  min-width: 84px;
  height: 100%;
  aspect-ratio: unset;
}

.task-card-list .status-container {
  gap: 5px;
  padding: 6px;
  font-size: 11px;
}

.task-card-list .status-container .is-loading {
  font-size: 18px;
}

.task-card-list .progress-info {
  gap: 4px;
}

.task-card-list .status-text {
  font-size: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-card-list .error-msg {
  font-size: 10px;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.task-card-list .task-footer {
  box-sizing: border-box;
  grid-column: 4;
  min-width: 0;
  height: 100%;
  padding: 8px 10px;
  gap: 8px;
  border-top: 0;
  border-left: var(--border-width) solid var(--border-color);
}

.task-card-list .actions {
  gap: 2px;
  flex-shrink: 0;
}

.task-card-list .actions :deep(.el-button.is-circle) {
  width: 26px;
  height: 26px;
  margin-left: 0;
  padding: 4px;
}

.task-card-list .reference-count-trigger {
  display: none;
}

.task-header {
  flex-shrink: 0;
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: rgba(0, 0, 0, 0.02);
}

.task-type {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--el-text-color-primary);
  font-size: 13px;
  font-weight: 500;
}

.model-name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  opacity: 0.8;
}

.task-time {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.task-content {
  min-height: 0;
  overflow: hidden;
  padding: 12px;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.prompt-wrapper {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  gap: 4px;
  position: relative;
}

.prompt-preview {
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-regular);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 36px;
  flex: 1;
}

.copy-prompt-btn {
  padding: 2px;
  height: auto;
  opacity: 0;
  transition: opacity 0.2s;
  color: var(--el-text-color-secondary);
}

.copy-prompt-btn:hover {
  color: var(--el-color-primary);
  background-color: transparent;
}

.prompt-wrapper:hover .copy-prompt-btn {
  opacity: 1;
}
.result-row {
  display: flex;
  gap: 8px;
  flex: 1;
  min-height: 0;
}

.result-row:not(.has-reference) .result-area {
  flex: 1;
}

.result-row.has-reference .reference-panel {
  flex: 0 0 72px;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.result-row.has-reference .result-area {
  flex: 1;
  min-width: 0;
}

.reference-label {
  font-size: 10px;
  color: var(--el-text-color-secondary);
  padding: 0 2px;
  flex-shrink: 0;
  white-space: nowrap;
}

.reference-list {
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  overflow-x: hidden;
  max-height: calc(64px * 3 + 4px * 2);
  border-radius: 6px;
  scrollbar-width: thin;
}

.reference-list::-webkit-scrollbar {
  width: 3px;
}

.reference-list::-webkit-scrollbar-thumb {
  background-color: var(--el-border-color-lighter);
  border-radius: 2px;
}

.reference-thumb {
  flex-shrink: 0;
  width: 64px;
  height: 64px;
  border-radius: 6px;
  overflow: hidden;
  background-color: var(--el-fill-color-lighter);
  border: var(--border-width) solid var(--border-color);
  cursor: pointer;
  position: relative;
  transition: border-color 0.2s;
}

.reference-thumb:hover {
  border-color: var(--el-color-primary-light-5);
}

.reference-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.reference-overlay {
  --action-size: 26px;
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-radius: inherit;
  background: var(--el-overlay-color-lighter);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s;
}

.reference-thumb:is(:hover, :focus-within) .reference-overlay {
  opacity: 1;
  pointer-events: auto;
}

.reference-thumb:is(:hover, :focus-within) .reference-more {
  opacity: 0;
}

.result-area {
  min-height: 0;
  aspect-ratio: 16 / 9;
  background-color: var(--el-fill-color-lighter);
  border-radius: 8px;
  overflow: hidden;
  position: relative;
  border: var(--border-width) solid var(--border-color);
}

.media-preview {
  container-type: inline-size;
  width: 100%;
  height: 100%;
  cursor: pointer;
  position: relative;
}

.media-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.video-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.video-preview-wrapper {
  width: 100%;
  height: 100%;
  position: relative;
  background-color: var(--el-fill-color-dark);
}

.video-preview {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.video-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  background-color: rgba(0, 0, 0, 0.5);
  color: white;
  padding: 4px;
  border-radius: 4px;
  display: flex;
  backdrop-filter: blur(4px);
  z-index: 1;
}

.audio-preview {
  width: 100%;
  height: 100%;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  box-sizing: border-box;
  background-color: rgba(0, 0, 0, 0.02);
}

.audio-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background-color: rgba(0, 0, 0, 0.3);
  opacity: 0;
  transition: opacity 0.2s;
  color: white;
  font-size: 12px;
  cursor: pointer;
}

.audio-preview:hover .audio-overlay {
  opacity: 1;
}

.media-preview .overlay {
  --action-size: 36px;
  position: absolute;
  inset: 0;
  z-index: 2;
  background-color: var(--el-overlay-color-lighter);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s;
}

.media-preview:hover .overlay,
.media-preview:focus-within .overlay {
  opacity: 1;
  pointer-events: auto;
}

.overlay .result-marks {
  display: contents;
}

.preview-action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--action-size);
  height: var(--action-size);
  padding: 0;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-primary);
  cursor: pointer;
  transition:
    background-color 0.2s,
    color 0.2s;
}

.preview-action-btn[aria-pressed="true"]:enabled {
  color: var(--el-color-warning);
}

.preview-action-btn:hover:not(:disabled) {
  background: var(--el-color-primary);
  color: var(--el-color-white);
}

.preview-action-btn:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}

.preview-action-btn:disabled {
  color: var(--el-text-color-disabled);
  cursor: wait;
}

@container (width < 240px) {
  .media-preview .overlay {
    --action-size: 28px;
    gap: 4px;
  }

  .preview-action-btn :deep(svg) {
    width: min(18px, 80%);
    height: min(18px, 80%);
  }
}

@container (width < 164px) {
  .media-preview .overlay {
    --action-size: 22px;
    gap: 2px;
  }
}

/* 带参考图的窄预览分两排，给底部翻页留出空间。 */
@container (width < 118px) {
  .media-preview .overlay {
    --action-size: 20px;
    flex-wrap: wrap;
    align-content: center;
    padding-inline: max(0px, (100% - 72px) / 2);
  }
}

@media (hover: none) {
  .reference-overlay,
  .media-preview .overlay {
    opacity: 1;
    pointer-events: auto;
  }
}

/* 多图切换导航 */
.result-nav {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 6px;
  background-color: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  border-radius: 12px;
  padding: 2px 8px;
  z-index: 2;
}

.task-card-list .media-preview:has(+ .result-nav) .overlay {
  padding-bottom: 22px;
}

.task-card-list .result-nav {
  bottom: 1px;
  padding: 0 4px;
  gap: 2px;
}

.nav-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  background: transparent;
  color: white;
  cursor: pointer;
  border-radius: 50%;
  padding: 0;
  transition: background-color 0.2s;
}

.nav-btn:hover:not(:disabled) {
  background-color: rgba(255, 255, 255, 0.2);
}

.nav-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.nav-indicator {
  font-size: 11px;
  color: white;
  font-family: monospace;
  white-space: nowrap;
}

.media-info-tag {
  position: absolute;
  top: 6px;
  left: 6px;
  background-color: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  color: white;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  pointer-events: none;
  z-index: 1;
  font-family: monospace;
}

.status-container {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 20px;
  box-sizing: border-box;
}

.status-container.processing {
  color: var(--el-color-primary);
}

.status-container.error {
  color: var(--el-color-danger);
}

.status-container.pending {
  color: var(--el-text-color-placeholder);
}

.progress-info {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.status-text {
  font-size: 11px;
  text-align: center;
  opacity: 0.8;
}

.error-msg {
  font-size: 12px;
  text-align: center;
  line-height: 1.4;
  word-break: break-all;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
}

.error-msg.clickable {
  cursor: pointer;
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}

.error-msg.clickable:hover {
  color: var(--el-color-danger);
}

.task-footer {
  flex-shrink: 0;
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-top: var(--border-width) solid var(--border-color);
}

.actions {
  display: flex;
  gap: 6px;
}

.retry-import-button {
  margin-left: 0;
}

.is-loading {
  animation: rotating 2s linear infinite;
  font-size: 24px;
}

@keyframes rotating {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.el-button {
  margin-left: 4px;
}

/* 由列表容器的实际内容宽度选择布局，并与虚拟行高同步。 */
.task-card-list-wrapped {
  grid-template-columns: minmax(124px, 180px) minmax(0, 1fr) 208px;
  grid-template-rows: 64px minmax(0, 1fr);
}

.task-card-list-wrapped .prompt-wrapper {
  grid-column: 2 / -1;
  grid-row: 1;
  border-right: 0;
}

.task-card-list-wrapped .result-row {
  grid-column: 1 / 3;
  grid-row: 2;
  border-top: var(--border-width) solid var(--border-color);
  border-right: 0;
}

.task-card-list.task-card-list-wrapped .result-row .result-area {
  flex: 0 1 128px;
}

.task-card-list-wrapped .task-footer {
  grid-column: 3;
  grid-row: 2;
  border-top: var(--border-width) solid var(--border-color);
}

.task-card-list-stacked {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 36px 60px minmax(0, 1fr) 44px;
}

.task-card-list-stacked .task-header {
  grid-column: 1;
  grid-row: 1;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-right: 0;
  border-bottom: var(--border-width) solid var(--border-color);
}

.task-card-list-stacked .task-type {
  flex: 1;
}

.task-card-list-stacked .model-name {
  max-width: none;
  min-width: 0;
}

.task-card-list-stacked .task-time {
  flex-shrink: 0;
}

.task-card-list-stacked .prompt-wrapper {
  grid-column: 1;
  grid-row: 2;
  border-right: 0;
}

.task-card-list-stacked .result-row {
  grid-column: 1;
  grid-row: 3;
  border-right: 0;
}

.task-card-list.task-card-list-stacked .result-row .result-area {
  flex: 0 1 128px;
}

.task-card-list-stacked .task-footer {
  grid-column: 1;
  grid-row: 4;
  border-left: 0;
  border-top: var(--border-width) solid var(--border-color);
}
/* 音频波形沿折行后的结果区域伸展，图片和视频保留紧凑预览。 */
.task-card-list:is(.task-card-list-wrapped, .task-card-list-stacked)
  .result-row
  .result-area.is-audio-result {
  flex: 1 1 0;
  min-width: 0;
}

.task-card-list .audio-preview {
  padding: 8px;
}

.task-card-list .audio-preview :deep(.audio-waveform) {
  height: 100% !important;
}
</style>

<style>
.media-task-error-tooltip {
  max-width: 420px;
  line-height: 1.5;
  word-break: break-all;
  white-space: pre-wrap;
}
</style>
