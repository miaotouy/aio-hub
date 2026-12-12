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
import { getBrowserClipboard } from "@/platform/browser";

import { ref, shallowRef, watch, computed, onMounted } from "vue";
import { convertFileSrc } from "@/platform/native/core";
import { open } from "@/platform/native/dialog";
import {
  transcriptionSettings,
  transcriptionSettingsEditable,
} from "../settings-state";
import { useTranscriptionStore } from "../stores/transcriptionStore";
import { useTranscriptionManager } from "../composables/useTranscriptionManager";
import { useFileInteraction } from "@/composables/useFileInteraction";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useSendToChat } from "@/composables/useSendToChat";
import { useImageViewer } from "@/composables/useImageViewer";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import { isTextFile, getExtension } from "@/utils/fileTypeDetector";
import { smartDecode } from "@/utils/encoding";
import { getLanguageDefinition } from "@/utils/codeLanguages";
import { resolveTranscriptionModelIdentifier } from "@/shared/transcription/model-binding";
import type { Asset } from "@/types/asset-management";
import type { TranscriptionResultDraft } from "@/services/transcription-result-editor";
import { ElMessageBox } from "element-plus";
import VideoPlayer from "@/components/common/VideoPlayer.vue";
import AudioPlayer from "@/components/common/AudioPlayer.vue";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";
import FileIcon from "@/components/common/FileIcon.vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import {
  Play,
  XCircle,
  FileText,
  Copy,
  Download,
  Upload,
  MessageSquare,
  Save,
  Loader2,
  Settings,
  AlertTriangle,
} from "lucide-vue-next";

const logger = createModuleLogger("TranscriptionWorkbench");

// 组件引用
const dropAreaRef = ref<HTMLElement | undefined>();

// 状态
const store = useTranscriptionStore();
const canToggleAutoStart = computed(
  () =>
    transcriptionSettingsEditable.value && !transcriptionSettings.error.value
);
const autoStartOnImport = computed({
  get: () => store.config.autoStartOnImport,
  set: (enabled: boolean) => {
    if (canToggleAutoStart.value) store.config.autoStartOnImport = enabled;
  },
});
const manager = useTranscriptionManager();
const { sendToChat } = useSendToChat();
const { show: showImage } = useImageViewer();

const currentAsset = ref<Asset | null>(null);
const previewUrl = ref<string>("");
const posterUrl = ref<string>("");
const previewType = ref<
  "image" | "video" | "audio" | "document" | "text" | null
>(null);
const editorLanguage = ref("markdown");
const isProcessing = ref(false);
const isSaving = ref(false);
const resultText = ref("");
let resultBaseline = "";
const displayResult = (text: string) => {
  resultText.value = text;
  resultBaseline = text;
};
const resultWarning = ref<string>("");
const resultDraft = shallowRef<TranscriptionResultDraft>();
const saveError = ref("");
let resultRead = 0;
const basePath = ref<string>("");

const showResult = ref(false);

// 快捷配置
const quickModelIdentifier = ref("");
const quickAdditionalPrompt = ref("");
const showQuickConfig = ref(false);

// 根据当前资产类型动态计算模型选择器的能力要求
const modelCapabilities = computed(() => {
  if (!currentAsset.value) {
    // 默认状态：筛选视觉能力
    return { vision: true };
  }

  const assetType = previewType.value || currentAsset.value.type;
  const baseCaps = { embedding: false, rerank: false };

  switch (assetType) {
    case "image":
    case "document":
      return { ...baseCaps, vision: true };
    case "audio":
      return { ...baseCaps, audio: true };
    case "video":
      return { ...baseCaps, video: true, vision: true };
    case "text":
      // 纯文本不需要转写，但为了界面一致性，返回视觉能力
      return { ...baseCaps, vision: true };
    default:
      return { ...baseCaps, vision: true };
  }
});

// 消费外部请求加载到工作台的资产
onMounted(async () => {
  const pendingId = store.pendingWorkbenchAssetId;
  if (pendingId) {
    store.pendingWorkbenchAssetId = null;
    try {
      const asset = await assetManagerEngine.getAssetById(pendingId);
      if (asset) {
        logger.info("从外部请求加载资产到工作台", { assetId: pendingId });
        handleAssetSelect(asset);
      }
    } catch (e) {
      logger.warn("加载外部请求的资产失败", e);
    }
  }
});

// 监听 pendingWorkbenchAssetId 变化（处理已挂载后外部再次发送的情况）
watch(
  () => store.pendingWorkbenchAssetId,
  async (newId) => {
    if (!newId) return;
    store.pendingWorkbenchAssetId = null;
    try {
      const asset = await assetManagerEngine.getAssetById(newId);
      if (asset) {
        logger.info("从外部请求加载资产到工作台（watch）", { assetId: newId });
        handleAssetSelect(asset);
      }
    } catch (e) {
      logger.warn("加载外部请求的资产失败", e);
    }
  }
);

// 判断当前资产是否正在导入中
const isImporting = computed(() => {
  if (!currentAsset.value) return false;
  return (
    currentAsset.value.importStatus === "pending" ||
    currentAsset.value.importStatus === "importing"
  );
});

// 文件交互
const { isDraggingOver } = useFileInteraction({
  element: dropAreaRef,
  pasteMode: "asset",
  sourceModule: "transcription",
  onAssets: (assets) => {
    if (assets.length > 0) {
      handleAssetSelect(assets[0]);
    }
  },
  onPaths: async (paths) => {
    if (paths.length > 0) {
      try {
        const asset = await assetManagerEngine.importAssetFromPath(paths[0], {
          origin: {
            type: "local",
            source: "file",
            sourceModule: "transcription",
          },
        });
        handleAssetSelect(asset);
      } catch (e) {
        // 错误已由 assetManagerEngine 处理
      }
    }
  },
});

/** Load a revision-bound draft. A previous selection cannot overwrite the current editor. */
const tryLoadExistingResult = async (asset: Asset) => {
  const read = ++resultRead;
  const displayed = resultText.value;
  try {
    const draft = await manager.openTranscriptionResult(asset.id);
    if (read !== resultRead || currentAsset.value?.id !== asset.id)
      return false;
    if (resultText.value !== displayed) {
      saveError.value = "已有新转写结果，请保留当前编辑并重新加载";
      return true;
    }
    resultDraft.value = draft;
    saveError.value = "";
    const text = draft.snapshot.text;
    if (text !== null) {
      displayResult(text);
      resultWarning.value = draft.snapshot.info?.warning ?? "";
      showResult.value = true;
      return true;
    }
    const legacy = await manager.getTranscriptionText(asset);
    if (read !== resultRead || currentAsset.value?.id !== asset.id)
      return false;
    if (resultText.value !== displayed) return true;
    if (legacy !== null) {
      displayResult(legacy);
      showResult.value = true;
      return true;
    }
    return false;
  } catch (error) {
    if (read !== resultRead || currentAsset.value?.id !== asset.id)
      return false;
    saveError.value =
      error instanceof Error ? error.message : "读取转写结果失败，请重试";
    showResult.value = true;
    return true;
  }
};

// 处理资产选择
const handleAssetSelect = async (asset: Asset) => {
  logger.info("处理资产选择", {
    id: asset.id,
    name: asset.name,
    status: asset.importStatus,
  });
  currentAsset.value = asset;
  displayResult("");
  showResult.value = false;
  ++resultRead;
  resultDraft.value = undefined;
  saveError.value = "";
  // 切换资产时重置上一条结果的警告，避免旧警告残留到新内容上
  resultWarning.value = "";

  // 识别文本类型
  const isText = isTextFile(asset.name, asset.mimeType || "");
  logger.debug("识别文本类型结果", { name: asset.name, isText });

  previewType.value = isText ? "text" : (asset.type as any);

  // 如果是纯文本，尝试直接读取内容展示
  if (isText) {
    // 设置编辑器语言
    const ext = getExtension(asset.name);
    const langDef = getLanguageDefinition(ext);
    editorLanguage.value = langDef ? langDef.id : "plaintext";
    // 判断是否可以直接读取：
    // 1. importStatus 为 complete
    // 2. 或者 importStatus 未定义但 path 存在且不是 blob URL（说明是已存在的资产）
    const isPending =
      asset.importStatus === "pending" || asset.importStatus === "importing";
    const hasValidPath = asset.path && !asset.path.startsWith("blob:");
    const canReadDirectly =
      asset.importStatus === "complete" || (!isPending && hasValidPath);
    logger.debug("纯文本处理路径", {
      importStatus: asset.importStatus,
      path: asset.path,
      isPending,
      hasValidPath,
      canReadDirectly,
    });

    if (canReadDirectly) {
      try {
        logger.info("尝试读取纯文本资产内容", { path: asset.path });
        const loaded = await tryLoadExistingResult(asset);
        if (currentAsset.value?.id !== asset.id) return;
        if (!loaded) {
          const buffer = await assetManagerEngine.getAssetBinary(asset.path);
          if (currentAsset.value?.id !== asset.id) return;
          displayResult(smartDecode(buffer));
          showResult.value = true;
        }
        isProcessing.value = false;

        if (!basePath.value) {
          basePath.value = await assetManagerEngine.getAssetBasePath();
        }
        previewUrl.value = assetManagerEngine.convertToAssetProtocol(
          asset.path,
          basePath.value
        );
        return;
      } catch (e) {
        logger.warn("读取纯文本内容失败", e);
      }
    } else {
      // 还在导入中，先清空结果
      logger.debug("纯文本资产正在导入中，等待完成");
      displayResult("");
      showResult.value = false;
    }
  }

  // 判断是否为 pending/importing 状态
  const isPending =
    asset.importStatus === "pending" || asset.importStatus === "importing";

  if (isPending) {
    // pending 状态：使用 originalPath（blob URL）作为预览
    const originalPath = (asset as any).originalPath || asset.path;
    if (originalPath) {
      // 如果是 blob URL，直接使用；否则使用 convertFileSrc
      previewUrl.value = originalPath.startsWith("blob:")
        ? originalPath
        : convertFileSrc(originalPath);
    }
    posterUrl.value = "";
    logger.debug("资产正在导入中，使用临时预览", {
      assetId: asset.id,
      originalPath,
    });
    displayResult("");
    showResult.value = false;
  } else {
    // 已导入状态：使用正常的资产 URL
    if (!basePath.value) {
      basePath.value = await assetManagerEngine.getAssetBasePath();
    }
    previewUrl.value = assetManagerEngine.convertToAssetProtocol(
      asset.path,
      basePath.value
    );

    // 加载缩略图/封面
    if (asset.thumbnailPath) {
      posterUrl.value = assetManagerEngine.convertToAssetProtocol(
        asset.thumbnailPath,
        basePath.value
      );
    } else {
      posterUrl.value = "";
    }

    // 尝试加载已有结果
    const hasResult = await tryLoadExistingResult(asset);
    if (currentAsset.value?.id !== asset.id) return;

    // 如果不是纯文本且有结果，或者是转写任务，结果通常是 markdown
    if (hasResult && !isText) {
      editorLanguage.value = "markdown";
    }

    if (!hasResult) {
      displayResult("");
      showResult.value = false;

      // 原生文件选择会直接返回已入库资产，导入状态可能为空。
      const existingTask = store.getTaskByAssetId(asset.id);
      if (
        (asset.importStatus === "complete" || asset.importStatus === undefined) &&
        !isText &&
        store.config.autoStartOnImport &&
        !existingTask
      ) {
        logger.info("检测到已导入资产且开启了自动转写，触发任务", {
          assetId: asset.id,
        });
        startTranscription();
      }
    }
  }
};

// 监听当前资产的导入状态变化
watch(
  () => currentAsset.value?.importStatus,
  async (newStatus, oldStatus) => {
    if (!currentAsset.value) return;
    logger.debug("资产导入状态变化", {
      oldStatus,
      newStatus,
      assetId: currentAsset.value.id,
    });

    // 当资产变为 complete 时，更新预览 URL（放宽条件，只要变为 complete 就处理）
    if (newStatus === "complete") {
      logger.info("资产导入完成，更新状态", {
        assetId: currentAsset.value.id,
        name: currentAsset.value.name,
        newStatus,
      });

      // 识别文本类型
      const isText = isTextFile(
        currentAsset.value.name,
        currentAsset.value.mimeType || ""
      );
      logger.debug("导入完成后重新识别文本类型", { isText });

      // 更新资产类型（上传后可能识别得更准确）
      previewType.value = isText ? "text" : (currentAsset.value.type as any);

      // 如果是纯文本，设置语言
      if (isText) {
        const ext = getExtension(currentAsset.value.name);
        const langDef = getLanguageDefinition(ext);
        editorLanguage.value = langDef ? langDef.id : "plaintext";
      } else {
        editorLanguage.value = "markdown";
      }

      // 重新获取资产 URL
      if (!basePath.value) {
        basePath.value = await assetManagerEngine.getAssetBasePath();
      }
      previewUrl.value = assetManagerEngine.convertToAssetProtocol(
        currentAsset.value.path,
        basePath.value
      );

      // 加载缩略图/封面
      if (currentAsset.value.thumbnailPath) {
        posterUrl.value = assetManagerEngine.convertToAssetProtocol(
          currentAsset.value.thumbnailPath,
          basePath.value
        );
      }

      // 1. 如果是纯文本，直接读取展示
      if (isText) {
        try {
          logger.info("导入完成，读取纯文本内容", {
            path: currentAsset.value.path,
          });
          const asset = currentAsset.value;
          const loaded = await tryLoadExistingResult(asset);
          if (currentAsset.value?.id !== asset.id) return;
          if (!loaded) {
            const buffer = await assetManagerEngine.getAssetBinary(asset.path);
            if (currentAsset.value?.id !== asset.id) return;
            displayResult(smartDecode(buffer));
            showResult.value = true;
          }
          return;
        } catch (e) {
          logger.warn("读取纯文本内容失败", e);
        }
      }

      // 2. 资产导入完成，首先检查是否命中了已有结果（秒传）
      const hasResult = await tryLoadExistingResult(currentAsset.value);

      // 3. 如果没有结果且启用了自动转写，立即触发
      if (!hasResult && store.config.autoStartOnImport) {
        logger.info("资产后台上传完成，自动触发转写任务", {
          assetId: currentAsset.value.id,
        });
        startTranscription();
      }
    }
  }
);

// 开始转写
const startTranscription = async () => {
  const asset = currentAsset.value;
  if (!asset) return;

  // 检查资产是否正在导入
  if (isImporting.value) {
    customMessage.warning("请等待文件上传完成后再开始转写");
    return;
  }

  if (previewType.value === "text") {
    customMessage.info("该文件已经是纯文本，无需转写");
    return;
  }

  // 检查是否支持
  const { type } = asset;
  if (
    type !== "image" &&
    type !== "audio" &&
    type !== "video" &&
    type !== "document"
  ) {
    customMessage.error(`不支持转写 ${type} 类型的文件`);
    return;
  }

  if (
    !quickModelIdentifier.value &&
    !resolveTranscriptionModelIdentifier(store.config, type)
  ) {
    showQuickConfig.value = true;
    customMessage.warning("请先选择转写模型");
    return;
  }

  // 构建覆盖配置
  const overrideConfig: any = {};
  if (quickModelIdentifier.value) {
    overrideConfig.modelIdentifier = quickModelIdentifier.value;
  }
  if (quickAdditionalPrompt.value.trim()) {
    overrideConfig.additionalPrompt = quickAdditionalPrompt.value.trim();
  }

  // 提交不可变命令，后台持有执行生命周期
  try {
    await store.submitTask(asset, overrideConfig);
    showResult.value = true;
  } catch (error) {
    customMessage.error(
      error instanceof Error ? error.message : "转写提交失败，请重试"
    );
  }
};

// 监听当前资产的任务状态变化
watch(
  () => store.getTaskByAssetId(currentAsset.value?.id || ""),
  async (task) => {
    if (!task) {
      isProcessing.value = false;
      return;
    }

    isProcessing.value =
      task.status === "processing" || task.status === "pending";

    if (isSaving.value) return;
    if (task.status === "completed") {
      showResult.value = true;
      // 转写结果通常是 markdown
      editorLanguage.value = "markdown";
      if (resultText.value !== resultBaseline) {
        saveError.value = "已有新转写结果，请保留当前编辑并重新加载";
      } else if (currentAsset.value) {
        try {
          await tryLoadExistingResult(currentAsset.value);
        } catch (error) {
          saveError.value =
            error instanceof Error ? error.message : "读取转写结果失败，请重试";
        }
      }
    } else if (task.status === "error" || task.status === "interrupted") {
      showResult.value = true;
      // 失败时清空旧的警告，避免与错误信息叠加造成误导
      resultWarning.value = "";
      if (resultText.value === resultBaseline)
        displayResult(`## 转写失败\n\n${task.error || "未知错误"}`);
    }
  },
  { deep: true }
);

// 复制结果
const copyResult = async () => {
  try {
    await getBrowserClipboard().writeText(resultText.value);
    customMessage.success("已复制到剪贴板");
  } catch (e) {
    customMessage.error("复制失败");
  }
};

// 保存结果
const saveResult = async () => {
  const asset = currentAsset.value;
  if (!asset || isSaving.value) return;
  const content = resultText.value;
  const selection = resultRead;
  isSaving.value = true;
  saveError.value = "";
  try {
    const draft = resultDraft.value;
    if (!draft) throw Error("请先重新加载转写结果，再保存编辑");
    const result = await draft.save(content);
    if (currentAsset.value?.id === asset.id && selection === resultRead) {
      resultBaseline = content;
      saveError.value = "";
      resultDraft.value = draft;
      resultWarning.value = result.info?.warning ?? "";
    }
    customMessage.success("保存成功");
  } catch (error) {
    if (currentAsset.value?.id === asset.id && selection === resultRead)
      saveError.value =
        error instanceof Error ? error.message : "保存失败，请重试";
  } finally {
    isSaving.value = false;
  }
};
const reloadResult = async () => {
  if (!currentAsset.value || isSaving.value) return;
  const asset = currentAsset.value;
  isSaving.value = true;
  try {
    await ElMessageBox.confirm(
      "重新加载会替换当前编辑内容，是否继续？",
      "重新加载",
      {
        lockScroll: false,
        confirmButtonText: "重新加载",
        cancelButtonText: "保留编辑",
      }
    );
    if (currentAsset.value?.id === asset.id) await tryLoadExistingResult(asset);
  } catch (error) {
    if (currentAsset.value?.id === asset.id && error instanceof Error)
      saveError.value = error.message;
  } finally {
    isSaving.value = false;
  }
};

// 图片预览
const handleImagePreview = () => {
  if (previewUrl.value) {
    showImage([previewUrl.value], 0);
  }
};

// 下载结果
const downloadResult = () => {
  const blob = new Blob([resultText.value], {
    type: "text/plain;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `转写结果_${currentAsset.value?.name || "unknown"}.md`;
  a.click();
  URL.revokeObjectURL(url);
};

// 发送到聊天
const sendResultToChat = () => {
  if (!resultText.value) return;
  sendToChat(resultText.value);
};
// 选择文件
const selectFile = async () => {
  try {
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: "多媒体文件",
          extensions: [
            "png",
            "jpg",
            "jpeg",
            "mp3",
            "m4a",
            "wav",
            "mp4",
            "mkv",
            "pdf",
            "txt",
            "md",
          ],
        },
      ],
    });

    if (selected && typeof selected === "string") {
      const asset = await assetManagerEngine.importAssetFromPath(selected, {
        origin: {
          type: "local",
          source: "file",
          sourceModule: "transcription",
        },
      });
      handleAssetSelect(asset);
    }
  } catch (e) {
    logger.error("选择文件失败", e);
  }
};

// 清空预览
const clearPreview = () => {
  currentAsset.value = null;
  ++resultRead;
  resultDraft.value = undefined;
  saveError.value = "";
  previewUrl.value = "";
  previewType.value = null;
  displayResult("");
  resultWarning.value = "";
  showResult.value = false;
};

// 切换快捷配置面板
const toggleQuickConfig = () => {
  showQuickConfig.value = !showQuickConfig.value;
};
</script>

<template>
  <div class="transcription-workbench" ref="dropAreaRef">
    <!-- 顶部工具栏 -->
    <div class="workbench-toolbar">
      <div class="toolbar-left">
        <span class="title">多模态转写工作台</span>
      </div>

      <!-- 中间核心控制区 -->
      <div class="toolbar-center">
        <div class="auto-start-control">
          <span class="control-label">自动转写</span>
          <el-switch
            v-model="autoStartOnImport"
            :disabled="!canToggleAutoStart"
          />
          <span v-if="transcriptionSettings.error.value" role="alert"
            >{{ transcriptionSettings.error.value }}，请到服务配置处理。</span
          >
        </div>

        <el-divider direction="vertical" />

        <el-button
          type="primary"
          :icon="Play"
          :loading="isProcessing"
          :disabled="!currentAsset || isImporting"
          @click="startTranscription"
        >
          {{
            isProcessing ? "转写中..." : isImporting ? "上传中..." : "开始转写"
          }}
        </el-button>

        <el-button
          :icon="Settings"
          :type="showQuickConfig ? 'primary' : 'default'"
          @click="toggleQuickConfig"
          title="快捷配置"
        >
          配置
        </el-button>
      </div>

      <div class="toolbar-right">
        <template v-if="showResult">
          <el-button :icon="Copy" link @click="copyResult">复制结果</el-button>
          <el-button :icon="MessageSquare" link @click="sendResultToChat"
            >发送到聊天</el-button
          >
        </template>
      </div>
    </div>

    <!-- 快捷配置面板 -->
    <transition name="slide-down">
      <div v-if="showQuickConfig" class="quick-config-panel">
        <div class="config-row">
          <div class="config-item">
            <label class="config-label">快速选择模型</label>
            <LlmModelSelector
              v-model="quickModelIdentifier"
              :capabilities="modelCapabilities"
              placeholder="留空使用全局配置"
              class="model-selector"
            />
          </div>
        </div>
        <div class="config-row">
          <div class="config-item full-width">
            <label class="config-label">临时追加提示词（仅本次任务）</label>
            <el-input
              v-model="quickAdditionalPrompt"
              type="textarea"
              :rows="3"
              placeholder="输入临时追加的提示词，将附加到主提示词之后..."
              class="prompt-input"
            />
          </div>
        </div>
        <div class="config-hint">
          <el-icon><FileText /></el-icon>
          <span>这些配置仅对本次转写生效，不会保存到全局设置</span>
        </div>
      </div>
    </transition>

    <!-- 主工作区 -->
    <div class="workbench-main">
      <!-- 左侧：预览区 -->
      <div
        class="preview-section"
        :class="{ 'is-text-preview': previewType === 'text' }"
      >
        <!-- 预览区标题栏：放置核心操作 -->
        <div class="preview-header" v-if="currentAsset">
          <div class="header-left">
            <span class="file-info-label">当前文件:</span>
            <span class="file-name">{{ currentAsset.name }}</span>
          </div>
          <div class="header-right">
            <el-button :icon="XCircle" link size="small" @click="clearPreview"
              >移除文件</el-button
            >
          </div>
        </div>

        <div class="preview-content">
          <div
            v-if="!currentAsset"
            class="upload-area"
            :class="{ highlight: isDraggingOver }"
          >
            <el-icon :size="64"><Upload /></el-icon>
            <div class="upload-texts">
              <p>拖放文件到此处，或粘贴文件</p>
              <p class="hint-text">支持图片、音频、视频、PDF 或纯文本</p>
            </div>
            <el-button type="primary" plain @click="selectFile"
              >选择文件</el-button
            >
          </div>
          <div v-else class="asset-preview">
            <!-- 图片预览 -->
            <div v-if="previewType === 'image'" class="image-preview">
              <!-- 导入状态指示器 -->
              <div v-if="isImporting" class="import-overlay">
                <Loader2 class="import-spinner" />
                <span>上传中...</span>
              </div>
              <img :src="previewUrl" alt="预览" @click="handleImagePreview" />
            </div>
            <!-- 视频预览 -->
            <div v-else-if="previewType === 'video'" class="video-preview">
              <!-- 导入状态指示器 -->
              <div v-if="isImporting" class="import-overlay">
                <Loader2 class="import-spinner" />
                <span>上传中...</span>
              </div>
              <VideoPlayer
                v-if="previewUrl"
                :src="previewUrl"
                :title="currentAsset.name"
                :autoplay="false"
              />
            </div>
            <!-- 音频预览 -->
            <div v-else-if="previewType === 'audio'" class="audio-preview">
              <!-- 导入状态指示器 -->
              <div v-if="isImporting" class="import-overlay">
                <Loader2 class="import-spinner" />
                <span>上传中...</span>
              </div>
              <AudioPlayer
                v-if="previewUrl"
                :src="previewUrl"
                :title="currentAsset.name"
                :poster="posterUrl"
                :autoplay="false"
              />
            </div>
            <!-- 文档预览 -->
            <div
              v-else-if="previewType === 'document'"
              class="document-preview"
            >
              <div class="file-icon-wrapper">
                <FileIcon
                  :file-name="currentAsset.name"
                  :file-type="currentAsset.type"
                  :size="80"
                />
              </div>
              <div class="file-details">
                <span class="document-name">{{ currentAsset.name }}</span>
                <div class="file-meta">
                  <span class="meta-tag">{{ currentAsset.mimeType }}</span>
                  <span class="meta-tag"
                    >{{ (currentAsset.size / 1024).toFixed(1) }} KB</span
                  >
                </div>
              </div>
            </div>
            <!-- 纯文本预览 -->
            <div
              v-else-if="previewType === 'text'"
              class="document-preview text-file"
            >
              <div class="file-icon-wrapper">
                <FileIcon
                  :file-name="currentAsset.name"
                  file-type="document"
                  :size="80"
                />
              </div>
              <div class="file-details">
                <span class="document-name">{{ currentAsset.name }}</span>
                <div class="file-meta">
                  <span class="meta-tag text-type">纯文本</span>
                  <span class="meta-tag"
                    >{{ (currentAsset.size / 1024).toFixed(1) }} KB</span
                  >
                </div>
                <p class="hint-text">该文件已是纯文本，已在右侧直接展示内容</p>
              </div>
            </div>
            <!-- 未知类型 -->
            <div v-else class="unknown-preview">
              <div class="file-icon-wrapper grayscale">
                <FileIcon
                  :file-name="currentAsset.name"
                  :file-type="currentAsset.type"
                  :size="80"
                />
              </div>
              <div class="file-details">
                <span class="document-name">{{ currentAsset.name }}</span>
                <p class="error-text">不支持转写此文件类型</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 右侧：结果区 -->
      <div class="result-section" :class="{ empty: !showResult }">
        <div v-if="showResult" class="result-container">
          <div class="result-header">
            <span class="title">转写结果</span>
            <div class="actions">
              <el-button
                :icon="Save"
                link
                size="small"
                :loading="isSaving"
                @click="saveResult"
                >保存</el-button
              >
              <el-button
                :icon="Download"
                link
                size="small"
                @click="downloadResult"
              />
            </div>
          </div>
          <div v-if="saveError" class="result-save-error" role="alert">
            <span>{{ saveError }}</span>
            <el-button :disabled="isSaving" @click="reloadResult"
              >重新加载</el-button
            >
          </div>
          <div v-if="resultWarning" class="result-warning-banner">
            <AlertTriangle :size="16" class="warning-icon" />
            <div class="warning-text">
              <span class="warning-title">模型可能未正常解析内容</span>
              <span class="warning-detail">{{ resultWarning }}</span>
            </div>
          </div>
          <div class="result-editor">
            <RichCodeEditor
              v-model="resultText"
              :read-only="isSaving"
              :language="editorLanguage"
              :line-numbers="true"
              editor-type="codemirror"
              class="editor-instance"
            />
          </div>
        </div>
        <div v-else class="empty-result">
          <el-icon :size="48"><FileText /></el-icon>
          <p>转写结果将在此处并排显示</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.result-save-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  color: var(--el-color-danger);
  background: var(--card-bg);
}
.result-save-error span {
  flex: 1;
  overflow-wrap: anywhere;
}
.transcription-workbench {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.workbench-toolbar {
  backdrop-filter: blur(var(--ui-blur));
  padding: 8px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  justify-content: space-between;
  align-items: center;
  background-color: var(--sidebar-bg);
  min-height: 50px;
  flex-wrap: wrap;
  gap: 8px 16px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 auto;
  flex-wrap: wrap;
}

.toolbar-left .title {
  font-weight: bold;
  font-size: 15px;
  white-space: nowrap;
}

.toolbar-center {
  flex: 2;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 16px;
}

.auto-start-control {
  display: flex;
  flex-shrink: 0;
  white-space: nowrap;
  align-items: center;
  gap: 8px;
  background-color: var(--input-bg);
  padding: 2px 12px;
  border-radius: 20px;
  border: var(--border-width) solid var(--border-color);
}

.auto-start-control .control-label {
  font-size: 14px;
  color: var(--el-text-color-secondary);
  user-select: none;
}

.toolbar-right {
  display: flex;
  flex: 0 0 auto;
  margin-left: auto;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
}

.quick-config-panel {
  backdrop-filter: blur(var(--ui-blur));
  padding: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: var(--input-bg);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.config-row {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}

.config-item {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.config-item.full-width {
  flex: 1 1 100%;
}

.config-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-regular);
}

.model-selector {
  width: 100%;
}

.prompt-input {
  width: 100%;
}

.config-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 8px 12px;
  background-color: rgba(var(--el-color-info-rgb), 0.1);
  border-radius: 4px;
}

.config-hint .el-icon {
  font-size: 14px;
}

.slide-down-enter-active,
.slide-down-leave-active {
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  max-height: 300px;
  overflow: hidden;
}

.slide-down-enter-from,
.slide-down-leave-to {
  max-height: 0;
  opacity: 0;
  padding-top: 0;
  padding-bottom: 0;
}

.workbench-main {
  flex: 1;
  display: flex;
  overflow: hidden;
  min-height: 0;
}

.preview-section {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  border-right: var(--border-width) solid var(--border-color);
  transition: flex 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.preview-section.is-text-preview {
  flex: 0 0 300px;
}

.preview-header {
  backdrop-filter: blur(var(--ui-blur));
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  justify-content: space-between;
  align-items: center;
  background-color: var(--sidebar-bg);
  min-height: 40px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  overflow: hidden;
}

.header-left .file-name {
  color: var(--el-text-color-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-content {
  flex: 1;
  padding: 20px;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}

.upload-area {
  overflow-y: auto;
  max-height: 100%;
  backdrop-filter: blur(var(--ui-blur));
  width: min(100%, 480px);
  height: auto;
  border: 2px dashed var(--border-color);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  color: var(--el-text-color-placeholder);
  background-color: var(--input-bg);
  transition: all 0.2s;
  box-sizing: border-box;
  padding: 40px;
}

.upload-texts {
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.upload-area.highlight {
  border-color: var(--el-color-primary);
  background-color: rgba(64, 158, 255, 0.05);
  color: var(--el-color-primary);
}

.asset-preview {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.image-preview img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 4px;
  cursor: zoom-in;
}

.image-preview,
.video-preview,
.audio-preview {
  position: relative;
}

.import-overlay {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  background: rgba(0, 0, 0, 0.6);
  backdrop-filter: blur(4px);
  border-radius: 16px;
  color: #fff;
  font-size: 12px;
  z-index: 10;
}

.import-spinner {
  width: 14px;
  height: 14px;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.result-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background-color: var(--vscode-editor-background);
}

.result-section.empty {
  background-color: transparent;
  justify-content: center;
  align-items: center;
}

.result-container {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.result-header {
  backdrop-filter: blur(var(--ui-blur));
  padding: 8px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  justify-content: space-between;
  align-items: center;
  background-color: var(--sidebar-bg);
}

.result-header .title {
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
}

.result-warning-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 16px;
  background-color: rgba(
    var(--el-color-warning-rgb),
    calc(var(--card-opacity) * 0.1)
  );
  border-bottom: 1px solid rgba(var(--el-color-warning-rgb), 0.25);
  color: var(--el-color-warning);
}

.result-warning-banner .warning-icon {
  flex-shrink: 0;
  margin-top: 2px;
}

.result-warning-banner .warning-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.result-warning-banner .warning-title {
  font-size: 12px;
  font-weight: 600;
}

.result-warning-banner .warning-detail {
  font-size: 11px;
  line-height: 1.5;
  opacity: 0.85;
  word-break: break-word;
}

.result-editor {
  flex: 1;
  overflow: hidden;
}

.empty-result {
  box-sizing: border-box;
  max-width: calc(100% - 32px);
  text-align: center;
  border-radius: 8px;
  margin: 16px;
  padding: 32px;
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--el-text-color-placeholder);
}

.editor-instance {
  height: 100%;
}

.video-preview,
.audio-preview {
  width: 100%;
  max-width: 800px;
}

.document-preview,
.unknown-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  color: var(--el-text-color-secondary);
}

.document-name {
  font-size: 14px;
  text-align: center;
  word-break: break-all;
}
.document-preview,
.unknown-preview {
  padding: 24px;
  box-sizing: border-box;
  max-width: 100%;
  border-radius: 8px;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
</style>
