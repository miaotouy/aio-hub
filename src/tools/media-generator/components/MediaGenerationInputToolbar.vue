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
import { computed } from "vue";
import { useMediaGenStore } from "../stores/mediaGenStore";
import { isAudioOutputTaskType } from "../types";
import {
  Image as ImageIcon,
  Music,
  Sparkles,
  Wand2,
  MessageSquare,
  History,
  Video,
  Maximize2,
  Minimize2,
  SlidersHorizontal,
} from "lucide-vue-next";
import type { ContextToggleMode } from "../utils/contextToggleUi";
import {
  useInputPanel,
  type InputPanelDefinition,
} from "@/composables/useInputPanel";
import PromptOptimizePanel from "./PromptOptimizePanel.vue";
import QuickPromptLibrary from "./QuickPromptLibrary.vue";
import MediaModelPopover from "./MediaModelPopover.vue";
import MediaParameterInputPanel from "./MediaParameterInputPanel.vue";
import { useMediaGenParameterState } from "../composables/useMediaGenParameterState";
import { summarizeMediaParameters } from "../utils/parameterSummary";

const props = defineProps<{
  disabled?: boolean;
  promptText: string;
  isExpanded: boolean;
  includeContext: boolean;
  showContextToggle?: boolean;
  contextToggleLabel?: string;
  contextToggleTooltip?: string;
  contextToggleMode?: ContextToggleMode;
}>();

const emit = defineEmits<{
  (e: "update:includeContext", value: boolean): void;
  (e: "trigger-attachment"): void;
  (e: "toggle-expand"): void;
}>();

const store = useMediaGenStore();

const parameterState = useMediaGenParameterState();
const parameterSummary = computed(() =>
  summarizeMediaParameters({
    mediaType: parameterState.mediaType.value,
    params: parameterState.params.value,
    defaults: parameterState.defaultParams.value,
    rules: parameterState.paramRules.value,
    provider: parameterState.selectedModelInfo.value?.provider,
    sizeMode: parameterState.sizeMode.value,
    sizeValidationError: parameterState.sizeValidationError.value,
    ...(parameterState.mediaType.value === "speech"
      ? {
          speechVoice: parameterState.speechVoice.value,
          speechFormat: parameterState.speechFormat.value,
          speechSpeed: parameterState.speechSpeed.value,
        }
      : {}),
  })
);
const panel = useInputPanel();
const parameterButton: InputPanelDefinition = {
  id: "media-params",
  title: "生成规格",
  icon: SlidersHorizontal,
  component: MediaParameterInputPanel,
  scroll: "layout",
  maxHeight: 340,
  props: { disabled: computed(() => props.disabled) },
};
const quickPromptButton = computed<InputPanelDefinition>(() => ({
  id: "quick-prompt",
  title: "快捷提示词",
  icon: Wand2,
  component: QuickPromptLibrary,
  scroll: "layout",
  props: {
    activeType: computed(() => store.currentConfig.activeType),
    presets: computed(() => store.settings.sheetPresets),
    disabled: computed(() => props.disabled),
  },
}));
const optimizeButton = computed<InputPanelDefinition>(() => ({
  id: "prompt-optimize",
  title: "提示词优化",
  icon: Sparkles,
  component: PromptOptimizePanel,
  scroll: "layout",
  maxHeight: 320,
  props: {
    promptText: computed(() => props.promptText),
    disabled: computed(() => props.disabled),
  },
}));

defineExpose({ openPlanner: () => panel.open(optimizeButton.value) });
function togglePanel(definition: InputPanelDefinition, event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement;
  panel.toggle(definition, () => trigger);
}

const attachmentButton = computed(() => {
  const activeType = store.currentConfig.activeType;
  const isAudioMode = isAudioOutputTaskType(activeType);
  const isVideoMode = activeType === "video";
  return {
    label: isVideoMode ? "参考素材" : isAudioMode ? "参考音频" : "参考图",
    title: isVideoMode
      ? "添加参考图、参考视频或参考音频"
      : isAudioMode
        ? "添加参考音频"
        : "添加参考图",
    isAudioMode,
    isVideoMode,
  };
});

const contextToggleLabel = computed(() => props.contextToggleLabel || "上下文");
const contextToggleTooltip = computed(
  () =>
    props.contextToggleTooltip ||
    "Chat / Responses 路由会携带历史消息；普通生成端点仅可把会话中上一轮结果作为参考输入"
);
</script>

<template>
  <div class="input-toolbar">
    <div class="toolbar-left">
      <MediaModelPopover :disabled="props.disabled" />
      <button
        type="button"
        class="tool-btn parameter-capsule"
        :class="{
          'is-active': panel.activePanel.value?.id === 'media-params',
          'has-error': parameterSummary.hasError,
        }"
        :disabled="props.disabled"
        :title="parameterSummary.tooltip"
        aria-label="生成规格"
        :aria-expanded="
          panel.activePanel.value?.id === 'media-params' &&
          !panel.collapsed.value
        "
        :aria-controls="
          panel.activePanel.value?.id === 'media-params'
            ? panel.contentId
            : undefined
        "
        @click="togglePanel(parameterButton, $event)"
      >
        <SlidersHorizontal :size="14" aria-hidden="true" />
        <span class="parameter-summary">{{ parameterSummary.text }}</span>
        <span v-if="parameterSummary.extraCount" class="extra-count"
          >+{{ parameterSummary.extraCount }}</span
        >
      </button>
      <template v-if="props.showContextToggle !== false">
        <el-tooltip
          :content="contextToggleTooltip"
          placement="top"
          :show-after="500"
        >
          <button
            type="button"
            class="tool-btn context-toggle"
            :class="{ 'is-active': props.includeContext }"
            :aria-pressed="props.includeContext"
            :aria-label="contextToggleLabel"
            :disabled="props.disabled"
            @click="emit('update:includeContext', !props.includeContext)"
          >
            <el-icon v-if="props.contextToggleMode === 'conversation'">
              <MessageSquare />
            </el-icon>
            <el-icon v-else><History /></el-icon>
            <span class="context-label">{{ contextToggleLabel }}</span>
          </button>
        </el-tooltip>
      </template>
    </div>
    <div class="toolbar-right">
      <button
        type="button"
        class="tool-btn attachment-tool"
        :disabled="props.disabled"
        @click="emit('trigger-attachment')"
        :title="attachmentButton.title"
        :aria-label="attachmentButton.title"
      >
        <el-icon>
          <Music v-if="attachmentButton.isAudioMode" />
          <Video v-else-if="attachmentButton.isVideoMode" />
          <ImageIcon v-else />
        </el-icon>
        <span class="aux-label">{{ attachmentButton.label }}</span>
      </button>

      <span class="toolbar-divider" aria-hidden="true"></span>

      <button
        type="button"
        class="tool-btn prompt-tool"
        :class="{
          'is-active': panel.activePanel.value?.id === quickPromptButton.id,
        }"
        :disabled="props.disabled"
        :aria-expanded="
          panel.activePanel.value?.id === quickPromptButton.id &&
          !panel.collapsed.value
        "
        :aria-controls="
          panel.activePanel.value?.id === quickPromptButton.id
            ? panel.contentId
            : undefined
        "
        aria-label="快捷提示词"
        title="快捷提示词"
        @click="togglePanel(quickPromptButton, $event)"
      >
        <el-icon><Wand2 /></el-icon>
        <span class="aux-label">快捷提示词</span>
      </button>

      <button
        type="button"
        class="tool-btn prompt-tool"
        :class="{
          'is-active': panel.activePanel.value?.id === optimizeButton.id,
        }"
        :disabled="props.disabled"
        :aria-expanded="
          panel.activePanel.value?.id === optimizeButton.id &&
          !panel.collapsed.value
        "
        :aria-controls="
          panel.activePanel.value?.id === optimizeButton.id
            ? panel.contentId
            : undefined
        "
        aria-label="提示词优化"
        title="提示词优化"
        @click="togglePanel(optimizeButton, $event)"
      >
        <el-icon><Sparkles /></el-icon>
        <span class="aux-label">提示词优化</span>
      </button>
      <button
        type="button"
        class="tool-btn"
        :class="{ 'is-active': props.isExpanded }"
        :aria-expanded="props.isExpanded"
        :aria-label="props.isExpanded ? '收起输入框' : '展开输入框'"
        :title="props.isExpanded ? '收起输入框' : '展开输入框'"
        @click="emit('toggle-expand')"
      >
        <el-icon>
          <Minimize2 v-if="props.isExpanded" />
          <Maximize2 v-else />
        </el-icon>
      </button>
    </div>
  </div>
</template>

<style scoped>
.input-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  min-width: 0;
  gap: 6px 8px;
  padding: 0 4px;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  flex-wrap: nowrap;
  min-width: 0;
  align-items: center;
  gap: 6px;
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: transparent;
  border: var(--border-width) solid transparent;
  min-width: 28px;
  height: 28px;
  padding: 0 7px;
  border-radius: 8px;
  color: var(--el-text-color-regular);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  transition:
    background-color 0.2s,
    border-color 0.2s,
    color 0.2s;
}

.tool-btn :deep(.el-icon) {
  display: flex;
  align-items: center;
  justify-content: center;
}

.tool-btn span {
  line-height: 1;
  display: inline-flex;
  align-items: center;
}

.tool-btn.is-active,
.tool-btn:hover:not(:disabled) {
  background-color: var(--el-fill-color-light);
  color: var(--el-color-primary);
}

.tool-btn:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 1px;
}

.tool-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.toolbar-right {
  margin-left: auto;
  flex: none;
  flex-wrap: nowrap;
}
.toolbar-left {
  flex: 1 1 0;
  flex-wrap: nowrap;
}
.toolbar-left > :first-child {
  flex: 0 1 auto;
}
.context-toggle {
  flex: none;
  padding: 0 10px;
  border-radius: 999px;
  background: transparent;
  border-color: transparent;
  color: var(--el-text-color-secondary);
}
.context-toggle:hover:not(:disabled) {
  background: color-mix(in srgb, var(--el-fill-color-light) 70%, transparent);
  color: var(--el-text-color-primary);
}
.context-toggle.is-active {
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-primary) 32%, transparent);
  color: var(--el-color-primary);
}
.attachment-tool {
  padding-inline: 8px;
}
.toolbar-divider {
  width: 1px;
  height: 14px;
  margin: 0 2px;
  background: var(--border-color);
  flex: none;
}
.parameter-capsule {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 240px;
  padding: 0 10px;
  gap: 6px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 999px;
  background: color-mix(in srgb, var(--el-fill-color-light) 70%, transparent);
  color: var(--el-text-color-primary);
}
.parameter-capsule > svg {
  flex: none;
  color: var(--el-text-color-secondary);
  transition: color 0.2s;
}
.parameter-capsule:hover:not(:disabled),
.parameter-capsule.is-active {
  background: var(--el-fill-color-light);
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, var(--border-color));
}
.parameter-capsule.is-active {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
.parameter-capsule.is-active > svg {
  color: var(--el-color-primary);
}
.tool-btn .parameter-summary {
  display: block;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}
.extra-count {
  flex: none;
  padding: 0 5px;
  height: 16px;
  line-height: 16px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--el-color-primary) 18%, transparent);
  color: var(--el-color-primary);
  font-size: 10.5px;
  font-weight: 600;
}
.parameter-capsule.has-error {
  color: var(--el-color-danger);
  border-color: var(--el-color-danger);
}
.parameter-capsule.has-error > svg {
  color: var(--el-color-danger);
}
@container media-composer (max-width: 960px) {
  .prompt-tool .aux-label {
    display: none;
  }
}
@container media-composer (max-width: 760px) {
  .attachment-tool .aux-label {
    display: none;
  }
  .attachment-tool {
    padding-inline: 6px;
  }
}
@container media-composer (max-width: 600px) {
  .context-toggle .context-label {
    display: none;
  }
}
@container media-composer (max-width: 480px) {
  .input-toolbar {
    flex-wrap: wrap;
    gap: 4px;
    padding: 0;
  }
  .toolbar-left,
  .toolbar-right {
    gap: 4px;
  }
  .toolbar-left {
    flex: 1 1 100%;
    flex-wrap: wrap;
  }
  .parameter-capsule {
    max-width: min(210px, 50cqi);
    padding-inline: 7px;
    gap: 4px;
  }
}
</style>
