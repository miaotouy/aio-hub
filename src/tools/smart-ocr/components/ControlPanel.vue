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
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { getModelOutputTokenInputMax } from "@/utils/outputTokenLimits";

import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { Setting } from "@element-plus/icons-vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { useSettingsNavigator } from "@/composables/useSettingsNavigator";
import type { UploadedImage } from "../types";
import type {
  OcrEngineConfig,
  OcrEngineType,
  SlicerConfig,
} from "../../../shared/ocr/types";
import type { SmartOcrConfig } from "../config/config";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useOcrProfiles } from "@/composables/useOcrProfiles";
import { useOcrExtensions } from "../platform";
import { getTesseractLanguageOptions } from "../config/language-packs";
import { isNativeRuntime } from "@/platform/core/env";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { History } from "lucide-vue-next";

const router = useRouter();

const { navigateToChannels } = useSettingsNavigator();

const props = defineProps<{
  selectedImageId: string | null;
  uploadedImages: UploadedImage[];
  isProcessing: boolean;
  engineConfig: OcrEngineConfig;
  slicerConfig: SlicerConfig;
  fullConfig: SmartOcrConfig;
}>();

const emit = defineEmits<{
  updateEngineConfig: [config: Partial<OcrEngineConfig>];
  updateSlicerConfig: [config: Partial<SlicerConfig>];
  "open-history": [];
}>();

// 使用 composables
const { visionProfiles } = useLlmProfiles();
const { enabledProfiles: ocrProfiles } = useOcrProfiles();
const { ocrExtensions, getOcrExtensionByConfig, getOcrExtensionById } =
  useOcrExtensions();

// 动态获取 Tesseract 语言选项
const desktopLanguageCodes = ref<string[] | null>(null);
const loadingLanguages = ref(false);
const desktop = isNativeRuntime();
const errorHandler = createModuleErrorHandler("smart-ocr/language-packs");
const tesseractLanguageOptions = computed(() =>
  getTesseractLanguageOptions(
    desktop ? (desktopLanguageCodes.value ?? []) : undefined
  )
);
async function loadLanguages() {
  if (!desktop || desktopLanguageCodes.value || loadingLanguages.value) return;
  loadingLanguages.value = true;
  try {
    desktopLanguageCodes.value = await backgroundJsRuntimeBridge.call<string[]>(
      "ocr.listTesseractLanguages",
      null
    );
  } catch (error) {
    errorHandler.handle(error, {
      userMessage: "无法读取 OCR 语言包，请重新打开语言列表重试",
    });
  } finally {
    loadingLanguages.value = false;
  }
}
watch(
  () => props.engineConfig.type,
  (type) => {
    if (type === "tesseract") void loadLanguages();
  },
  { immediate: true }
);
const builtInEngineOptions: Array<{
  label: string;
  value: Exclude<OcrEngineType, "plugin">;
}> = [
  { label: "Native OCR (系统原生)", value: "native" },
  { label: "Tesseract.js (本地)", value: "tesseract" },
  { label: "云端OCR", value: "cloud" },
  { label: "视觉语言模型 (VLM)", value: "vlm" },
];

// 从 props 获取响应式状态
const engineConfig = computed(() => props.engineConfig);
const slicerConfig = computed(() => props.slicerConfig);

const pluginEngineConfig = computed(() =>
  engineConfig.value?.type === "plugin" ? engineConfig.value : null
);

const currentPluginOcrExtension = computed(() => {
  const config = pluginEngineConfig.value;
  if (!config) return null;

  return (
    getOcrExtensionByConfig(config.pluginId, config.contributionId) ?? null
  );
});

const pluginEngineOptions = computed(() =>
  ocrExtensions.value.map((extension) => ({
    label: extension.name,
    value: `plugin:${extension.id}`,
  }))
);

const pluginStatus = computed(() => {
  const extension = currentPluginOcrExtension.value;

  if (!extension) {
    return {
      installed: false,
      enabled: false,
      broken: false,
      failureReason: undefined,
      name: "插件 OCR",
      devMode: false,
    };
  }

  return {
    installed: true,
    enabled: extension.enabled,
    broken: extension.broken,
    failureReason: extension.failureReason,
    name: extension.name,
    devMode: extension.devMode,
  };
});

const pluginStatusHint = computed(() => {
  if (!pluginEngineConfig.value) return "";
  if (ocrExtensions.value.length === 0) {
    return "未安装提供 OCR 引擎的插件，请先在插件管理中导入插件 ZIP";
  }
  if (!pluginStatus.value.installed) {
    return "当前 OCR 插件引擎不可用，请重新选择已安装的 OCR 扩展";
  }
  const devSuffix = pluginStatus.value.devMode ? " [开发版]" : "";
  if (pluginStatus.value.broken) {
    return `${pluginStatus.value.name}${devSuffix} 当前不可用：${pluginStatus.value.failureReason || "未记录具体故障原因，请查看插件管理与应用日志"}`;
  }
  if (!pluginStatus.value.enabled) {
    return `${pluginStatus.value.name}${devSuffix} 插件未启用，请先在插件管理中启用`;
  }
  return `${pluginStatus.value.name}${devSuffix} 已启用`;
});

// 引擎类型
const engineType = computed(() => engineConfig.value?.type ?? "native");

const selectedEngineValue = computed({
  get: () => {
    if (engineConfig.value?.type !== "plugin") {
      return engineConfig.value?.type ?? "native";
    }

    const extension = currentPluginOcrExtension.value;
    return extension ? `plugin:${extension.id}` : "plugin-missing";
  },
  set: (value: string) => {
    if (value.startsWith("plugin:")) {
      const extension = getOcrExtensionById(value.replace(/^plugin:/, ""));
      if (!extension) return;

      emit("updateEngineConfig", {
        type: "plugin",
        pluginId: extension.pluginId,
        contributionId: extension.contributionId,
        modelProfile:
          extension.defaultModelProfile ?? extension.modelProfiles[0]?.id,
        language: extension.defaultLanguage ?? extension.languages[0]?.id,
      });
      return;
    }

    if (value !== "plugin-missing") {
      emit("updateEngineConfig", { type: value as OcrEngineType });
    }
  },
});
// Tesseract 语言
const engineLanguage = computed({
  get: () =>
    engineConfig.value?.type === "tesseract" ? engineConfig.value.language : "",
  set: (value) => {
    emit("updateEngineConfig", { language: value });
  },
});

// Tesseract 并发数
const tesseractConcurrency = computed({
  get: () =>
    engineConfig.value?.type === "tesseract"
      ? (engineConfig.value.concurrency ?? 4)
      : 4,
  set: (value) => {
    emit("updateEngineConfig", { concurrency: value });
  },
});

// VLM 提示词
const enginePrompt = computed({
  get: () =>
    engineConfig.value?.type === "vlm" ? engineConfig.value.prompt : "",
  set: (value) => {
    emit("updateEngineConfig", { prompt: value });
  },
});

// VLM 温度
const engineTemperature = computed({
  get: () =>
    engineConfig.value?.type === "vlm"
      ? (engineConfig.value.temperature ?? 0.7)
      : 0.7,
  set: (value) => {
    emit("updateEngineConfig", { temperature: value });
  },
});

// VLM 最大 Token
const engineOutputLimit = computed(() => {
  const config = engineConfig.value;
  return getModelOutputTokenInputMax(
    config.type === "vlm" ? `${config.profileId}:${config.modelId}` : undefined
  );
});
const engineMaxTokens = computed({
  get: () =>
    engineConfig.value?.type === "vlm"
      ? (engineConfig.value.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS)
      : DEFAULT_MAX_OUTPUT_TOKENS,
  set: (value) => {
    emit("updateEngineConfig", { maxTokens: value });
  },
});

// VLM 并发数
const engineConcurrency = computed({
  get: () =>
    engineConfig.value?.type === "vlm"
      ? (engineConfig.value.concurrency ?? 3)
      : 3,
  set: (value) => {
    emit("updateEngineConfig", { concurrency: value });
  },
});

// VLM 请求延迟
const engineDelay = computed({
  get: () =>
    engineConfig.value?.type === "vlm" ? (engineConfig.value.delay ?? 0) : 0,
  set: (value) => {
    emit("updateEngineConfig", { delay: value });
  },
});

// Cloud OCR 选中的服务
const cloudActiveProfileId = computed({
  get: () =>
    engineConfig.value?.type === "cloud"
      ? engineConfig.value.activeProfileId
      : "",
  set: (value) => {
    emit("updateEngineConfig", { activeProfileId: value });
  },
});

// 插件 OCR 模型配置
const pluginModelProfileOptions = computed(
  () => currentPluginOcrExtension.value?.modelProfiles ?? []
);

const pluginModelProfile = computed({
  get: () => {
    const extension = currentPluginOcrExtension.value;
    if (engineConfig.value?.type !== "plugin" || !extension) return "";

    return (
      engineConfig.value.modelProfile ??
      extension.defaultModelProfile ??
      extension.modelProfiles[0]?.id ??
      ""
    );
  },
  set: (value) => {
    emit("updateEngineConfig", { modelProfile: value });
  },
});

// 插件 OCR 识别语言
const pluginLanguageOptions = computed(
  () => currentPluginOcrExtension.value?.languages ?? []
);

const pluginLanguage = computed({
  get: () => {
    const extension = currentPluginOcrExtension.value;
    if (engineConfig.value?.type !== "plugin" || !extension) return "";

    return (
      engineConfig.value.language ??
      extension.defaultLanguage ??
      extension.languages[0]?.id ??
      ""
    );
  },
  set: (value) => {
    emit("updateEngineConfig", { language: value });
  },
});

// 切图启用
const slicerEnabled = computed({
  get: () => slicerConfig.value.enabled,
  set: (value) => {
    emit("updateSlicerConfig", { enabled: value });
  },
});

// 切图长宽比阈值
const slicerAspectRatioThreshold = computed({
  get: () => slicerConfig.value.aspectRatioThreshold,
  set: (value) => {
    emit("updateSlicerConfig", { aspectRatioThreshold: value });
  },
});

// 切图空白阈值
const slicerBlankThreshold = computed({
  get: () => slicerConfig.value.blankThreshold,
  set: (value) => {
    emit("updateSlicerConfig", { blankThreshold: value });
  },
});

// 切图最小空白高度
const slicerMinBlankHeight = computed({
  get: () => slicerConfig.value.minBlankHeight,
  set: (value) => {
    emit("updateSlicerConfig", { minBlankHeight: value });
  },
});

// 切图最小切割高度
const slicerMinCutHeight = computed({
  get: () => slicerConfig.value.minCutHeight,
  set: (value) => {
    emit("updateSlicerConfig", { minCutHeight: value });
  },
});

// 切割线偏移
const slicerCutLineOffset = computed({
  get: () => slicerConfig.value.cutLineOffset,
  set: (value) => {
    emit("updateSlicerConfig", { cutLineOffset: value });
  },
});

// 当前选中的模型组合值
const selectedModelCombo = computed({
  get: () => {
    const config = engineConfig.value;
    if (config?.type !== "vlm" || !config.profileId || !config.modelId)
      return "";
    return `${config.profileId}:${config.modelId}`;
  },
  set: (value: string) => {
    if (!value) return;
    const firstColonIndex = value.indexOf(":");
    const profileId = value.substring(0, firstColonIndex);
    const modelId = value.substring(firstColonIndex + 1);
    if (engineConfig.value?.type === "vlm") {
      emit("updateEngineConfig", { profileId, modelId });
    }
  },
});

const configureEngine = () => {
  const { type } = engineConfig.value;
  if (type === "plugin") return router.push("/extensions");
  return navigateToChannels(type === "cloud" ? "ocr-service" : "llm-service");
};
</script>

<template>
  <div class="control-panel">
    <div class="panel-header">
      <h3>控制面板</h3>
      <el-button
        circle
        size="small"
        @click="emit('open-history')"
        title="历史记录"
      >
        <History :size="16" />
      </el-button>
    </div>

    <div class="panel-content">
      <!-- OCR引擎选择 -->
      <div class="section-block">
        <div class="section-header">
          <div class="section-title">
            <el-icon><Setting /></el-icon>
            <span>OCR引擎</span>
          </div>
          <el-button
            type="primary"
            text
            size="small"
            :title="
              engineType === 'cloud'
                ? '打开 OCR 渠道'
                : engineType === 'plugin'
                  ? '打开插件管理'
                  : '打开模型渠道'
            "
            @click="configureEngine"
          >
            配置
          </el-button>
        </div>

        <el-form label-position="top" size="small" class="section-form">
          <el-form-item label="引擎类型">
            <el-select v-model="selectedEngineValue" style="width: 100%">
              <el-option
                v-for="option in builtInEngineOptions"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
              <el-option
                v-for="option in pluginEngineOptions"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
              <el-option
                v-if="engineType === 'plugin' && !currentPluginOcrExtension"
                label="插件 OCR (未安装)"
                value="plugin-missing"
                disabled
              />
            </el-select>
            <div
              v-if="engineType === 'vlm' && visionProfiles.length === 0"
              class="warning-hint"
            >
              <el-text size="small" type="warning">
                请先在模型渠道中添加视觉模型
              </el-text>
              <el-button
                type="warning"
                text
                size="small"
                @click="navigateToChannels('llm-service')"
              >
                前往配置
              </el-button>
            </div>
            <div
              v-if="engineType === 'cloud' && ocrProfiles.length === 0"
              class="warning-hint"
            >
              <el-text size="small" type="warning">
                请先添加云端 OCR 渠道
              </el-text>
              <el-button
                type="warning"
                text
                size="small"
                @click="navigateToChannels('ocr-service')"
              >
                前往配置
              </el-button>
            </div>
            <div
              v-if="engineType === 'plugin'"
              class="warning-hint"
              :class="{
                'is-success': pluginStatus.enabled && !pluginStatus.broken,
              }"
            >
              <el-text
                size="small"
                :type="
                  pluginStatus.enabled && !pluginStatus.broken
                    ? 'success'
                    : 'warning'
                "
              >
                {{ pluginStatusHint }}
              </el-text>
              <el-button
                type="warning"
                text
                size="small"
                @click="router.push('/extensions')"
              >
                插件管理
              </el-button>
            </div>
          </el-form-item>

          <template
            v-if="
              engineType === 'plugin' &&
              pluginEngineConfig &&
              currentPluginOcrExtension
            "
          >
            <el-form-item
              v-if="pluginModelProfileOptions.length > 0"
              label="模型 Profile"
            >
              <el-select v-model="pluginModelProfile" style="width: 100%">
                <el-option
                  v-for="option in pluginModelProfileOptions"
                  :key="option.id"
                  :label="option.name"
                  :value="option.id"
                />
              </el-select>
            </el-form-item>
            <el-form-item
              v-if="pluginLanguageOptions.length > 0"
              label="识别语言"
            >
              <el-select v-model="pluginLanguage" style="width: 100%">
                <el-option
                  v-for="option in pluginLanguageOptions"
                  :key="option.id"
                  :label="option.name"
                  :value="option.id"
                />
              </el-select>
            </el-form-item>
            <el-form-item>
              <el-text size="small" type="info">
                通过插件契约调用
                {{ pluginEngineConfig.pluginId }} /
                {{ pluginEngineConfig.contributionId }}
              </el-text>
            </el-form-item>
          </template>

          <el-form-item v-if="engineType === 'tesseract'" label="识别语言">
            <el-select
              v-model="engineLanguage"
              style="width: 100%"
              :loading="loadingLanguages"
              @visible-change="(open: boolean) => open && loadLanguages()"
            >
              <el-option
                v-for="option in tesseractLanguageOptions"
                :key="option.id"
                :label="option.name"
                :value="option.id"
              />
            </el-select>
          </el-form-item>

          <el-form-item v-if="engineType === 'tesseract'">
            <template #label>
              <el-tooltip
                content="同时处理的图片块数量。增加并发数可以显著提高识别速度"
                placement="top"
                :show-after="300"
              >
                <span
                  >并发数 <el-icon><i-ep-question-filled /></el-icon
                ></span>
              </el-tooltip>
            </template>
            <el-slider
              v-model="tesseractConcurrency"
              :min="1"
              :max="24"
              :step="1"
              show-input
              :show-input-controls="false"
            />
            <el-text size="small" type="info">
              同时处理 {{ tesseractConcurrency }} 个图片块，提高识别速度
            </el-text>
          </el-form-item>

          <el-form-item v-if="engineType === 'cloud'" label="云端服务">
            <el-select
              v-model="cloudActiveProfileId"
              style="width: 100%"
              placeholder="选择云端 OCR 服务"
              :disabled="ocrProfiles.length === 0"
            >
              <el-option
                v-for="profile in ocrProfiles"
                :key="profile.id"
                :label="profile.name"
                :value="profile.id"
              />
            </el-select>
            <div v-if="ocrProfiles.length === 0" class="warning-hint">
              <el-text size="small" type="warning">
                请先添加云端 OCR 渠道
              </el-text>
              <el-button
                type="warning"
                text
                size="small"
                @click="navigateToChannels('ocr-service')"
              >
                前往配置
              </el-button>
            </div>
          </el-form-item>

          <template v-if="engineType === 'vlm'">
            <el-form-item label="视觉模型">
              <LlmModelSelector
                :clearable="false"
                v-model="selectedModelCombo"
                :capabilities="{
                  vision: true,
                  embedding: false,
                  rerank: false,
                }"
                :disabled="visionProfiles.length === 0"
              />
            </el-form-item>

            <el-form-item label="识别提示词">
              <el-input
                v-model="enginePrompt"
                type="textarea"
                :rows="3"
                placeholder="输入 OCR 识别的提示词"
              />
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="控制输出的随机性和创造性。较低的值（如0.2）输出更确定和聚焦，较高的值（如1.5）输出更多样化和创造性"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >温度参数 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="engineTemperature"
                :min="0"
                :max="2"
                :step="0.1"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                较低的温度让输出更确定，较高的温度让输出更随机
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="限制模型单次响应生成的最大 token 数量。1 token 约等于 0.75 个英文单词或 0.5 个中文字符"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >最大 Token 数 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-input-number
                v-model="engineMaxTokens"
                :min="100"
                :max="engineOutputLimit"
                :step="1"
                style="width: 100%"
              />
              <el-text size="small" type="info">
                限制模型生成的最大 token 数量
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="同时处理的图片块数量。增加并发数可以提高处理速度，但可能会增加 API 限流风险"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >并发数 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="engineConcurrency"
                :min="1"
                :max="10"
                :step="1"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                同时处理 {{ engineConcurrency }} 个图片块，提高识别速度
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="每个请求之间的等待时间，用于避免触发 API 速率限制。如果遇到限流错误，可适当增加延迟"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >请求延迟 (ms) <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="engineDelay"
                :min="0"
                :max="5000"
                :step="100"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                每个请求之间延迟 {{ engineDelay }}ms，避免触发 API 限流
              </el-text>
            </el-form-item>
          </template>
        </el-form>
      </div>

      <!-- 智能切图配置 -->
      <div class="section-block">
        <div class="section-header">
          <div class="section-title">
            <el-icon><i-ep-scissor /></el-icon>
            <span>智能切图</span>
          </div>
        </div>

        <el-form label-position="top" size="small" class="section-form">
          <el-form-item>
            <el-switch
              v-model="slicerEnabled"
              active-text="启用"
              inactive-text="禁用"
            />
          </el-form-item>

          <template v-if="slicerEnabled">
            <el-form-item>
              <template #label>
                <el-tooltip
                  content="当图片的高宽比（高度÷宽度）超过此阈值时，会自动触发智能切图以提高识别效果"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >长宽比阈值 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="slicerAspectRatioThreshold"
                :min="2"
                :max="10"
                :step="0.5"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                当图片高度/宽度 >
                {{ slicerAspectRatioThreshold }} 时自动触发切图
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="用于检测图片中的空白区域。值越小，检测越严格；值越大，检测越宽松"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >空白行阈值 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="slicerBlankThreshold"
                :min="0.01"
                :max="1"
                :step="0.01"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                自动阈值的 {{ (slicerBlankThreshold * 100).toFixed(0) }}%
                视为空白行（越小越严格，颜色越单一方差越小）
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="空白区域需要达到的最小高度才会被识别为切割点，避免对细小间隙进行切割"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >最小空白高度 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="slicerMinBlankHeight"
                :min="10"
                :max="50"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                空白区域至少 {{ slicerMinBlankHeight }}px 才切割
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="切割后每个图片块的最小高度。如果切割后的块小于此值，将与相邻块合并，避免产生过小的碎片"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >最小切割高度 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="slicerMinCutHeight"
                :min="20"
                :max="1000"
                :step="10"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                切割块的最小高度
                {{ slicerMinCutHeight }}px，小于此值的块将与相邻块合并
              </el-text>
            </el-form-item>

            <el-form-item>
              <template #label>
                <el-tooltip
                  content="微调切割线的位置。负值向上偏移，正值向下偏移，0 表示在空白区域中心切割"
                  placement="top"
                  :show-after="300"
                >
                  <span
                    >切割线偏移 <el-icon><i-ep-question-filled /></el-icon
                  ></span>
                </el-tooltip>
              </template>
              <el-slider
                v-model="slicerCutLineOffset"
                :min="-1"
                :max="1"
                :step="0.1"
                show-input
                :show-input-controls="false"
              />
              <el-text size="small" type="info">
                调整切割位置：{{
                  slicerCutLineOffset < 0
                    ? "向上偏移"
                    : slicerCutLineOffset > 0
                      ? "向下偏移"
                      : "居中"
                }}
              </el-text>
            </el-form-item>
          </template>
        </el-form>
      </div>
    </div>
  </div>
</template>

<style scoped>
.control-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: var(--card-bg);
  flex-shrink: 0;
  backdrop-filter: blur(var(--ui-blur));
}

.panel-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-color);
}

.panel-content {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
}

/* 区块样式 */
.section-block {
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  margin-bottom: 12px;
  overflow: hidden;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}

.section-block:last-child {
  margin-bottom: 0;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: var(--bg-color);
}

.section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 14px;
  color: var(--text-color);
}

.section-form {
  padding: 12px;
}

.panel-footer {
  padding: 12px;
  border-top: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}

.button-group {
  display: flex;
  gap: 12px;
}

.button-group:not(.has-batch) {
  flex-direction: column;
}

.button-group.has-batch {
  flex-direction: row;
  align-items: center;
}

.button-group .el-button {
  flex: 1;
}

.button-group:not(.has-batch) .el-button {
  width: 100%;
}

/* Element Plus 组件样式覆盖 */
:deep(.el-form-item) {
  margin-bottom: 14px;
}

:deep(.el-form-item:last-child) {
  margin-bottom: 0;
}

:deep(.el-form-item__label) {
  font-weight: 500;
  color: var(--text-color);
}

/* 调整滑块和输入框的宽度占比 */
:deep(.el-slider .el-input-number) {
  width: 65px;
}

/* 警告提示样式 */
.warning-hint {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.warning-hint .el-button {
  padding: 0 4px;
  height: auto;
}
</style>
