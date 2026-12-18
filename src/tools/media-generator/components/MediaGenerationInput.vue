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
import { defineAsyncComponent } from "vue";
import type { SheetDraft } from "../sheetPresets";
import {
  emptySheet,
  fillSheet,
  readGrid,
  gridConflict,
  gridText,
  resizeSheet,
  sheetMarker,
  nameIssues,
  snapshot,
} from "../utils/sheetPlan";
import { imageTransparency } from "@/shared/image-transparency";
import { validAxis } from "@/shared/sticker-sheet-plan";
import { ref, watch, computed, toRef, nextTick, unref } from "vue";
import { provideInputPanel } from "@/composables/useInputPanel";
import InputPanelHost from "@/components/common/input-panel/InputPanelHost.vue";
import { useElementSize, useWindowSize } from "@vueuse/core";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { useMediaGenInputManager } from "../composables/useMediaGenInputManager";
import { useMediaGenerationManager } from "../composables/useMediaGenerationManager";
import { useFileInteraction } from "@/composables/useFileInteraction";
import { useAssetManager } from "@/composables/useAssetManager";
import { useMediaGenParameterState } from "../composables/useMediaGenParameterState";
import { useInputResize } from "../composables/useInputResize";
import { useMiniMaxCoverWorkflow } from "../composables/useMiniMaxCoverWorkflow";
import AttachmentCard from "@/tools/llm-chat/components/AttachmentCard.vue";
import MediaGenerationInputToolbar from "./MediaGenerationInputToolbar.vue";
import { parseModelCombo } from "@/utils/modelIdUtils";
import { customMessage } from "@/utils/customMessage";
import { open } from "@/platform/native/dialog";
import { createModuleLogger } from "@/utils/logger";
import { insertPromptAtSelection } from "../utils/promptInsertion";
import type { Asset } from "@/types/asset-management";
import { isAudioOutputTaskType } from "../types";

const props = withDefaults(
  defineProps<{
    disabled?: boolean;
    mode?: "session" | "quick";
  }>(),
  {
    mode: "session",
  }
);

const emit = defineEmits<{
  (e: "send", options: any, mediaType: string): void;
}>();

const logger = createModuleLogger("media-generator/MediaGenerationInput");

const store = useMediaGenStore();
const inputManager = useMediaGenInputManager();
const { isGenerating, abort } = useMediaGenerationManager();
const { ensureTwoStepReady } = useMiniMaxCoverWorkflow();
const assetManager = useAssetManager();
const {
  includeContext,
  showContextToggle,
  contextToggleUi,
  selectedModelInfo,
  paramRules,
} = useMediaGenParameterState();

const containerRef = ref<HTMLElement>();
const textareaRef = ref<HTMLTextAreaElement>();
const attachmentsContainerRef = ref<HTMLDivElement>();
const sheetBar = ref<HTMLDivElement>();
const { height: sheetHeight } = useElementSize(sheetBar);
const { height: attachmentsHeight } = useElementSize(attachmentsContainerRef);
const panel = provideInputPanel(() => store.settings.panelRepeatClickAction);
const { activePanel, collapsed: panelCollapsed } = panel;
const displayedPanel = computed(() =>
  activePanel.value?.id === "media-params"
    ? {
        ...activePanel.value,
        summary: selectedModelInfo.value?.model?.name || "选择模型",
      }
    : activePanel.value
);
const panelHostRef = ref<InstanceType<typeof InputPanelHost>>();
const { height: panelHeight } = useElementSize(
  computed(() => panelHostRef.value?.$el)
);
const { height: viewportHeight } = useWindowSize();
const panelMaxHeight = computed(() =>
  Math.max(
    0,
    Math.min(
      activePanel.value?.maxHeight ?? 260,
      viewportHeight.value * 0.6 -
        attachmentsHeight.value -
        sheetHeight.value -
        180
    )
  )
);
const extraHeight = computed(
  () =>
    attachmentsHeight.value +
    sheetHeight.value +
    (activePanel.value ? panelHeight.value + 8 : 0)
);
const panelProps = computed(() =>
  Object.fromEntries(
    Object.entries(activePanel.value?.props ?? {}).map(([key, value]) => [
      key,
      unref(value),
    ])
  )
);

watch(
  () => [store.currentSessionId, props.mode],
  () => panel.close()
);

const {
  isExpanded,
  editorHeight,
  editorMaxHeight,
  handleInputResizeStart,
  handleResizeDoubleClick,
  adjustHeight,
} = useInputResize({
  textareaRef,
  extraHeight,
});

watch(
  () => store.currentConfig.activeType,
  () => {
    if (activePanel.value?.id !== "media-params") panel.close();
  }
);

// 使用 store 中的状态，确保刷新保持
const prompt = toRef(store, "inputPrompt");
const SheetEditor = defineAsyncComponent(
  () => import("./sticker-sheet/SheetEditor.vue")
);
const toolbar = ref<InstanceType<typeof MediaGenerationInputToolbar>>();
const editing = ref<SheetDraft>(),
  preview = ref(false),
  choice = ref(false);
const imageMode = computed(() => store.currentConfig.activeType === "image");
const transparency = computed(() => imageTransparency(paramRules.value));
const sheet = computed(() => {
  const draft = imageMode.value ? store.sheetDraft : undefined;
  return draft && transparency.value === "native"
    ? { ...draft, background: "transparent" as const }
    : draft;
});
const conflict = computed(() =>
  gridConflict(prompt.value, sheet.value) ? readGrid(prompt.value) : undefined
);
function usePromptSize() {
  const d = sheet.value;
  const size = conflict.value;
  if (!d || !size) return;
  if (!validAxis(size.rows) || !validAxis(size.cols)) {
    customMessage.warning("行列数须为 1 到 12");
    return;
  }
  editSheet(resizeSheet(d, size.rows, size.cols));
}
const issue = computed(() => {
  const d = sheet.value;
  if (!d) return "";
  const issues = nameIssues(d.cells.map((c) => c.name));
  if (issues.size) return issues.size + " 格待填或名称异常";
  if (
    d.background === "transparent" &&
    (transparency.value === "unknown" || transparency.value === "unsupported")
  )
    return "当前模型请改用纯色底";
  return "";
});
watch(
  () => [store.currentSessionId, imageMode.value],
  () => {
    editing.value = undefined;
    choice.value = false;
  }
);
watch(prompt, () => {
  choice.value = false;
});
function editSheet(d: SheetDraft, show = false) {
  editing.value = d;
  preview.value = show;
}
function selectSheet(d: SheetDraft, custom = false) {
  panel.close();
  choice.value = false;
  if (custom) editSheet(d);
  else {
    store.sheetDraft = d;
    void nextTick(() => textareaRef.value?.focus());
  }
}
function planSheet() {
  choice.value = false;
  toolbar.value?.openPlanner();
}
function applySheet(d: SheetDraft, plan: boolean) {
  editing.value = undefined;
  selectSheet(d);
  if (plan) planSheet();
}
function localFill() {
  const { rows, cols } = readGrid(prompt.value) ?? { rows: 3, cols: 3 };
  if (!validAxis(rows) || !validAxis(cols)) {
    customMessage.warning("行列数须为 1 到 12");
    return;
  }
  const d = emptySheet(rows, cols);
  d.title = "随机组合";
  fillSheet(d);
  selectSheet(d);
}

watch(prompt, () => {
  nextTick(adjustHeight);
});

const handleInsertQuickPrompt = (insertion: string) => {
  if (props.disabled) return;
  panel.close();
  const textarea = textareaRef.value;
  const result = insertPromptAtSelection(
    prompt.value,
    insertion,
    textarea?.selectionStart,
    textarea?.selectionEnd
  );

  prompt.value = result.value;
  nextTick(() => {
    const nextTextarea = textareaRef.value;
    if (!nextTextarea) return;
    nextTextarea.focus();
    nextTextarea.setSelectionRange(result.cursor, result.cursor);
    adjustHeight();
  });
};

const handleApplyOptimized = (value: string) => {
  if (props.disabled) return;
  const textarea = textareaRef.value;
  if (textarea) {
    textarea.focus();
    textarea.setSelectionRange(0, textarea.value.length);
    if (!document.execCommand("insertText", false, value)) {
      prompt.value = value;
    }
  } else {
    prompt.value = value;
  }
  panel.close();
  void nextTick(() => {
    textareaRef.value?.focus();
    adjustHeight();
  });
};

// 生成中的状态只影响会话模式的发送/停止按钮；输入区始终允许继续编辑草稿。
const isDisabled = computed(() => props.disabled);

const isMiniMaxMusic = computed(
  () =>
    store.currentConfig.activeType === "music" &&
    selectedModelInfo.value?.provider === "minimax-music"
);
const isMiniMaxCoverModel = computed(
  () =>
    isMiniMaxMusic.value &&
    selectedModelInfo.value?.modelId.startsWith("music-cover")
);

type ReferenceAttachmentKind = "image" | "audio" | "media";

const referenceAttachmentConfig = computed(() => {
  const activeType = store.currentConfig.activeType;
  const isAudioMode = isAudioOutputTaskType(activeType);
  const isVideoMode = activeType === "video";

  if (isVideoMode) {
    return {
      kind: "media" as ReferenceAttachmentKind,
      label: "参考素材",
      supportedLabel: "参考图、参考视频或参考音频",
      pickerTitle: "选择参考图、参考视频或参考音频",
      dragText: "释放以添加参考素材",
      filters: [
        {
          name: "Images",
          extensions: ["png", "jpg", "jpeg", "webp"],
        },
        {
          name: "Videos",
          extensions: ["mp4", "mov", "webm", "mkv", "avi"],
        },
        {
          name: "Audio",
          extensions: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"],
        },
      ],
    };
  }

  return {
    kind: (isAudioMode ? "audio" : "image") as ReferenceAttachmentKind,
    label: isAudioMode ? "参考音频" : "参考图",
    supportedLabel: isAudioMode ? "参考音频" : "参考图",
    pickerTitle: isAudioMode ? "选择参考音频" : "选择参考图",
    dragText: isAudioMode ? "释放以添加参考音频" : "释放以添加参考图",
    filters: [
      isAudioMode
        ? {
            name: "Audio",
            extensions: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"],
          }
        : {
            name: "Images",
            extensions: ["png", "jpg", "jpeg", "webp"],
          },
    ],
  };
});

const isAllowedReferenceAsset = (asset: Asset) => {
  if (referenceAttachmentConfig.value.kind === "media") {
    return (
      asset.type === "image" ||
      asset.type === "video" ||
      asset.type === "audio" ||
      asset.mimeType?.startsWith("image/") ||
      asset.mimeType?.startsWith("video/") ||
      asset.mimeType?.startsWith("audio/")
    );
  }
  if (referenceAttachmentConfig.value.kind === "audio") {
    return asset.type === "audio" || asset.mimeType?.startsWith("audio/");
  }
  return asset.type === "image" || asset.mimeType?.startsWith("image/");
};

const addReferenceAsset = (asset: Asset) => {
  if (!isAllowedReferenceAsset(asset)) return "unsupported";
  return inputManager.addAsset(asset) ? "added" : "ignored";
};

const showReferenceImportResult = (successCount: number, skippedCount = 0) => {
  const { label, supportedLabel } = referenceAttachmentConfig.value;
  if (successCount > 0) {
    customMessage.success(`已添加 ${successCount} 个${label}`);
  }
  if (skippedCount > 0) {
    customMessage.warning(
      `已跳过 ${skippedCount} 个不支持的文件，当前模式仅支持${supportedLabel}`
    );
  }
};

const promptPlaceholder = computed(() => {
  const mediaType = store.currentConfig.activeType;
  const params = store.currentConfig.types[mediaType]?.params || {};

  if (mediaType === "image") return "描述你想要生成的画面...";
  if (mediaType === "video") return "描述你想要生成的视频...";

  if (mediaType === "music") {
    if (isMiniMaxMusic.value) {
      if (isMiniMaxCoverModel.value) return "描述翻唱风格，并添加参考音频...";
      if (params.minimax_music_mode === "instrumental")
        return "描述纯音乐风格、情绪和场景...";
      if (params.lyrics_source === "manual")
        return "描述编曲、演唱风格和情绪...";
      return "描述歌曲风格、情绪和场景...";
    }
    return params.suno_mode === "custom"
      ? "输入歌词..."
      : "描述你想要生成的歌曲...";
  }
  if (mediaType === "speech") return "输入要合成语音的文本...";

  return "输入生成提示词...";
});

// 统一的文件交互处理（拖放 + 粘贴）
const { isDraggingOver } = useFileInteraction({
  element: containerRef,
  sourceModule: "media-generator",
  pasteMode: "asset",
  multiple: true,
  onPaths: async (paths) => {
    logger.info("文件拖拽触发", { paths });
    let successCount = 0;
    let skippedCount = 0;
    for (const path of paths) {
      try {
        const asset = await assetManager.importAssetFromPath(path, {
          sourceModule: "media-generator",
          origin: {
            type: "local",
            source: "drag-and-drop",
            sourceModule: "media-generator",
          },
        });
        if (asset) {
          const result = addReferenceAsset(asset);
          if (result === "added") successCount++;
          if (result === "unsupported") skippedCount++;
        }
      } catch (err) {
        logger.error("导入文件失败", err, { path });
      }
    }
    showReferenceImportResult(successCount, skippedCount);
  },
  onAssets: async (assets) => {
    logger.info("文件粘贴触发", { count: assets.length });
    let successCount = 0;
    let skippedCount = 0;
    for (const asset of assets) {
      const result = addReferenceAsset(asset);
      if (result === "added") successCount++;
      if (result === "unsupported") skippedCount++;
    }
    showReferenceImportResult(successCount, skippedCount);
  },
  disabled: isDisabled,
});

const handleTriggerAttachment = async () => {
  try {
    const { pickerTitle, filters } = referenceAttachmentConfig.value;
    const selected = await open({
      multiple: true,
      title: pickerTitle,
      filters: [...filters],
    });

    if (selected) {
      const paths = Array.isArray(selected) ? selected : [selected];
      let successCount = 0;
      let skippedCount = 0;
      for (const path of paths) {
        try {
          const asset = await assetManager.importAssetFromPath(path, {
            sourceModule: "media-generator",
            origin: {
              type: "local",
              source: "file-picker",
              sourceModule: "media-generator",
            },
          });
          if (asset) {
            const result = addReferenceAsset(asset);
            if (result === "added") successCount++;
            if (result === "unsupported") skippedCount++;
          }
        } catch (err) {
          logger.error("导入文件失败", err, { path });
        }
      }
      showReferenceImportResult(successCount, skippedCount);
    }
  } catch (error) {
    customMessage.error("选择文件失败");
  }
};

const handleAbort = () => {
  abort();
  customMessage.info("已尝试中止生成任务");
};

const handleSend = async (e?: KeyboardEvent | MouseEvent, raw = false) => {
  if (e instanceof KeyboardEvent) {
    // 强制使用 Ctrl + Enter 发送，单 Enter 换行
    if (!e.ctrlKey) return;
  }

  if (!prompt.value.trim() && !store.hasAttachments && !sheet.value) return;
  if (
    !raw &&
    imageMode.value &&
    !sheet.value &&
    prompt.value.includes(sheetMarker)
  ) {
    choice.value = true;
    return;
  }
  if (sheet.value && conflict.value) {
    customMessage.warning("请在宫格栏选择使用正文尺寸或当前宫格");
    return;
  }
  if (sheet.value && issue.value) {
    editSheet(sheet.value);
    return;
  }
  if (props.mode === "session" && isGenerating.value) {
    customMessage.warning("正在生成中，请稍候...");
    return;
  }

  const mediaType = store.currentConfig.activeType;
  const { modelCombo, params } = store.currentConfig.types[mediaType];

  if (!modelCombo) {
    customMessage.warning("请先选择生成模型");
    return;
  }

  try {
    ensureTwoStepReady();
  } catch (error) {
    customMessage.warning(
      error instanceof Error ? error.message : String(error)
    );
    return;
  }

  const [profileId, modelId] = parseModelCombo(modelCombo);
  const currentPrompt = prompt.value;
  const currentAttachments = [...store.attachments];

  const plan = sheet.value ? snapshot(sheet.value) : undefined;
  prompt.value = "";
  if (plan) store.sheetDraft = undefined;

  const options = {
    ...params,
    prompt: currentPrompt,
    ...(plan ? { sheetPlan: plan } : {}),
    modelId,
    profileId,
    inputAttachments: currentAttachments,
    includeContext: store.currentConfig.includeContext,
    // 映射 UI 参数到 API 参数
    numInferenceSteps: params.steps,
    guidanceScale: params.cfgScale,
  };

  if (props.mode === "quick") {
    emit("send", options, mediaType);
  } else {
    await store.submitTaskInSession(options, mediaType);
  }

  // 清空附件
  store.clearAttachments();

  // 重置高度
  adjustHeight();
};
</script>

<template>
  <div
    ref="containerRef"
    :class="['input-container', { 'dragging-over': isDraggingOver }]"
    :data-drag-text="referenceAttachmentConfig.dragText"
  >
    <!-- 调整高度手柄 - 在顶部 -->
    <div
      class="resize-handle"
      @mousedown="handleInputResizeStart"
      @dblclick="handleResizeDoubleClick"
      title="拖拽调整高度（双击重置）"
    ></div>

    <div class="input-main-area">
      <InputPanelHost
        v-if="activePanel"
        ref="panelHostRef"
        v-model:collapsed="panelCollapsed"
        :panel="displayedPanel!"
        :content-id="panel.contentId"
        :style="{ '--input-panel-max-height': `${panelMaxHeight}px` }"
        @close="panel.close(true)"
      >
        <component
          :is="activePanel.component"
          :key="activePanel.id"
          v-bind="panelProps"
          @sheet="selectSheet"
          @planned="
            (text: string, d: SheetDraft) => {
              store.sheetDraft = d;
              handleApplyOptimized(text);
            }
          "
          @insert="handleInsertQuickPrompt"
          @apply="handleApplyOptimized"
          @cancel="panel.close(true)"
        />
      </InputPanelHost>

      <!-- 附件展示区 -->
      <div
        v-if="store.hasAttachments"
        ref="attachmentsContainerRef"
        class="attachments-area"
      >
        <div class="attachments-list">
          <AttachmentCard
            v-for="asset in store.attachments"
            :key="asset.id"
            :asset="asset"
            :all-assets="store.attachments"
            :removable="true"
            :show-transcription="false"
            size="small"
            @remove="store.removeAttachment(asset.id)"
          />
        </div>
      </div>

      <div v-if="sheet" ref="sheetBar" class="sheet-bar">
        <strong
          >{{ sheet.title }} · {{ sheet.rows }} × {{ sheet.cols }} ·
          {{ sheet.cells.length }} 格</strong
        ><span
          >{{ sheet.lettering === "none" ? "无字" : "有字" }} ·
          {{ sheet.background === "solid" ? "纯色底" : "透明底" }}</span
        ><template v-if="conflict"
          ><el-button
            link
            type="primary"
            @click="prompt = gridText(prompt, sheet)"
            >沿用宫格</el-button
          ><el-button link type="primary" @click="usePromptSize"
            >采用正文 {{ conflict.rows }} × {{ conflict.cols }}</el-button
          ></template
        ><span v-if="issue" class="problem">{{ issue }}</span
        ><el-button link type="primary" @click="editSheet(sheet)"
          >编辑</el-button
        ><el-button link @click="editSheet(sheet, true)"
          >查看最终提示词</el-button
        ><el-button
          link
          aria-label="移除宫格"
          @click="store.sheetDraft = undefined"
          >×</el-button
        >
      </div>
      <div v-else-if="choice && imageMode" class="sheet-bar">
        如何处理「随便表情」？<el-button link type="primary" @click="planSheet"
          >去规划</el-button
        ><el-button link @click="localFill">本地随机</el-button
        ><el-button link @click="handleSend($event, true)"
          >按原文生成</el-button
        >
      </div>
      <SheetEditor
        v-if="editing"
        :initial="editing"
        :preview="preview"
        :prompt="prompt"
        :size="store.currentConfig.types.image.params.size"
        :transparency="transparency"
        @close="editing = undefined"
        @apply="applySheet"
      />
      <div class="input-main">
        <textarea
          ref="textareaRef"
          v-model="prompt"
          class="native-textarea"
          :placeholder="promptPlaceholder"
          :style="{
            height: editorHeight === 'auto' ? 'auto' : editorHeight + 'px',
            maxHeight: editorMaxHeight,
          }"
          :disabled="isDisabled"
          @keydown.enter.stop="
            (e) => {
              if (e.ctrlKey) {
                e.preventDefault();
                handleSend(e);
              }
            }
          "
          @input="adjustHeight"
        ></textarea>
      </div>

      <div class="input-bottom-row">
        <MediaGenerationInputToolbar
          ref="toolbar"
          :disabled="isDisabled"
          :prompt-text="prompt"
          :is-expanded="isExpanded"
          :include-context="props.mode === 'session' ? includeContext : false"
          :show-context-toggle="props.mode === 'session' && showContextToggle"
          :context-toggle-label="contextToggleUi.toolbarLabel"
          :context-toggle-tooltip="contextToggleUi.tooltip"
          :context-toggle-mode="contextToggleUi.mode"
          @update:include-context="includeContext = $event"
          @trigger-attachment="handleTriggerAttachment"
          @toggle-expand="isExpanded = !isExpanded"
        />

        <button
          v-if="props.mode === 'quick' || !isGenerating"
          type="button"
          class="input-action-btn btn-send"
          :disabled="
            props.disabled ||
            (!prompt.trim() && !store.hasAttachments && !sheet)
          "
          @click="handleSend"
          aria-label="发送"
          title="发送 (Ctrl + Enter)"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <line x1="12" y1="19" x2="12" y2="5"></line>
            <polyline points="5 12 12 5 19 12"></polyline>
          </svg>
        </button>
        <button
          v-else
          type="button"
          class="input-action-btn btn-abort"
          @click="handleAbort"
          aria-label="停止生成"
          title="停止生成"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sheet-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  border-bottom: 1px solid var(--border-color);
}
.sheet-bar strong {
  color: var(--text-color);
}
.sheet-bar .el-button {
  margin: 0;
  font-size: 12px;
}
.sheet-bar .problem {
  color: var(--el-color-warning);
}
.input-container {
  position: relative;
  container-type: inline-size;
  container-name: media-composer;
  background-color: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 24px;
  padding: 12px;
  padding-top: 8px;
  transition:
    border-color 0.2s,
    background-color 0.2s,
    box-shadow 0.3s;
  overflow: visible;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.input-main-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.input-container.dragging-over {
  border-color: var(--el-color-primary);
  box-shadow: 0 0 15px rgba(var(--el-color-primary-rgb), 0.2);
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  position: relative;
}

.input-container.dragging-over::after {
  content: attr(data-drag-text);
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: rgba(var(--el-color-primary-rgb, 64, 158, 255), 0.05);
  color: var(--el-color-primary);
  font-size: 18px;
  font-weight: bold;
  pointer-events: none;
  z-index: 100;
  border-radius: inherit;
}

.input-container:focus-within {
  border-color: var(--el-color-primary);
  background-color: var(--card-bg);
  box-shadow: 0 8px 24px -4px rgba(0, 0, 0, 0.12);
}

.attachments-area {
  padding: 8px;
  border-radius: 8px;
  background: var(--container-bg);
  border: 1px dashed var(--border-color);
  margin-bottom: 4px;
}

.attachments-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.input-main {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.input-bottom-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  min-width: 0;
}

.input-bottom-row > :first-child {
  flex: 1;
}

.input-action-btn {
  flex: none;
  margin: 0 4px 2px 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  cursor: pointer;
  transition: all 0.2s;
  z-index: 1;
}

.btn-send {
  background-color: var(--primary-color);
  color: white;
}

.btn-send:hover:not(:disabled) {
  background-color: var(--primary-hover-color);
  transform: translateY(-1px);
}

.btn-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  transform: none;
}

.btn-abort {
  background-color: var(--error-color);
  color: white;
}

.btn-abort:hover {
  opacity: 0.9;
  transform: translateY(-1px);
}

.native-textarea {
  width: 100%;
  background: transparent;
  border: none;
  outline: none;
  color: var(--el-text-color-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.6;
  padding: 4px 8px 8px;
  resize: none;
  min-height: 36px;
  box-shadow: none;
  overflow-y: auto;
}

.native-textarea:disabled {
  cursor: not-allowed;
  opacity: 0.7;
}

/* 拖拽调整大小手柄 - 位于顶部 */
.resize-handle {
  position: absolute;
  top: -3px;
  left: 50%;
  transform: translateX(-50%);
  width: 94%;
  height: 6px;
  cursor: row-resize;
  z-index: 10;
  border-radius: 3px;
  transition: background-color 0.2s;
}

.resize-handle:hover {
  background-color: rgba(var(--el-color-primary-rgb), 0.3);
}
</style>
