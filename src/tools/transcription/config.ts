// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import {
  Settings2,
  Zap,
  ImageIcon,
  Headphones,
  Video,
  FileText,
} from "lucide-vue-next";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import type { SettingsSection } from "@/types/settings-renderer";
import type { OcrExtension } from "@/shared/ocr/platform";
import { useOcrExtensions } from "@/tools/smart-ocr/platform";

import { DEFAULT_TRANSCRIPTION_CONFIG } from "../../shared/transcription/defaults";
import type { TranscriptionConfig } from "../../shared/transcription/types";

const TRANSCRIPTION_MAX_OUTPUT_TOKENS = 65_536;

const getOcrExtensions = (): OcrExtension[] => {
  const { ocrExtensions } = useOcrExtensions();
  return ocrExtensions.value;
};

const getSelectedOcrExtension = (
  settings: TranscriptionConfig
): OcrExtension | undefined => {
  const extensionId = settings.image.ocrPluginExtensionId;
  if (!extensionId) return undefined;
  return getOcrExtensions().find((extension) => extension.id === extensionId);
};

const getSelectedDocumentOcrExtension = (
  settings: TranscriptionConfig
): OcrExtension | undefined => {
  const extensionId = settings.document.ocrPluginExtensionId;
  if (!extensionId) return undefined;
  return getOcrExtensions().find((extension) => extension.id === extensionId);
};

/**
 * 默认转写配置
 */
export { DEFAULT_TRANSCRIPTION_CONFIG } from "../../shared/transcription/defaults";

export const transcriptionSettingsConfig: SettingsSection<TranscriptionConfig>[] =
  [
    {
      title: "基础服务配置",
      icon: Settings2,
      items: [
        {
          id: "modelIdentifier",
          label: "兜底转写模型",
          component: LlmModelSelector,
          props: {
            capabilities: {
              vision: true,
              audio: true,
              embedding: false,
              rerank: false,
            },
            placeholder: "选择全局兜底多模态模型",
          },
          modelPath: "modelIdentifier",
          hint: "当具体分类（如图片、视频）未配置独立模型时，将使用此模型作为保底",
          keywords: "model default 默认 模型",
        },
        {
          id: "autoStartOnImport",
          label: "自动开始转写",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "autoStartOnImport",
          hint: "文件导入资产库后立即加入转写队列",
          keywords: "auto start 自动 导入",
        },
        {
          id: "enableRepetitionDetection",
          label: "启用复读处理",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "enableRepetitionDetection",
          hint: "自动检测并处理模型输出中的循环复读现象",
          keywords: "repetition loop 复读 循环",
        },
        {
          id: "repetitionConsecutiveThreshold",
          label:
            "连续重复阈值 ({{ localSettings.repetitionConfig.consecutiveThreshold }}次)",
          component: "SliderWithInput",
          props: { min: 2, max: 20, step: 1 },
          modelPath: "repetitionConfig.consecutiveThreshold",
          hint: "同一行或同一句话连续出现的次数超过此值将视为复读（群聊截图等真实复读内容建议调大）",
          keywords: "repetition threshold consecutive 复读 阈值 连续",
          visible: (s) => s.enableRepetitionDetection,
        },
        {
          id: "repetitionGlobalThreshold",
          label:
            "全局片段阈值 ({{ localSettings.repetitionConfig.globalThreshold }}次)",
          component: "SliderWithInput",
          props: { min: 2, max: 50, step: 1 },
          modelPath: "repetitionConfig.globalThreshold",
          hint: "文本中任意片段出现的总次数超过此值将视为复读（群聊截图等真实复读内容建议调大）",
          keywords: "repetition threshold global 复读 阈值 全局",
          visible: (s) => s.enableRepetitionDetection,
        },
        {
          id: "repetitionWhitelist",
          label: "复读白名单",
          component: "ElSelect",
          props: {
            multiple: true,
            filterable: true,
            allowCreate: true,
            defaultFirstOption: true,
            placeholder: "输入不触发检测的片段并回车",
          },
          modelPath: "repetitionConfig.whitelist",
          hint: "包含这些片段的内容将不会被判定为复读（常用于固定格式的转写）",
          keywords: "repetition whitelist 复读 白名单",
          visible: (s) => s.enableRepetitionDetection,
        },
        {
          id: "enableRefusalDetection",
          label: "启用模型拒绝/异常检测",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "enableRefusalDetection",
          hint: "自动识别模型自称纯文本模型、触发安全围栏拒绝或返回内嵌报错的情况，并将转写结果标记为警告",
          keywords: "refusal reject refusal 拒绝 异常 报错 安全围栏 纯文本模型",
        },
        {
          id: "refusalKeywords",
          label: "自定义拒绝关键词",
          component: "ElSelect",
          props: {
            multiple: true,
            filterable: true,
            allowCreate: true,
            defaultFirstOption: true,
            placeholder: "输入额外的拒绝检测关键词并回车",
          },
          modelPath: "refusalKeywords",
          hint: "结果中包含这些关键词时将被判定为模型拒绝（在内置检测规则之外补充）",
          keywords: "refusal keywords 拒绝 关键词 自定义",
          visible: (s) => s.enableRefusalDetection,
        },
        {
          id: "customPrompt",
          label: "通用转写 Prompt",
          component: "PromptEditor",
          props: {
            rows: 6,
            placeholder: "输入通用转写提示词",
            defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.customPrompt,
          },
          modelPath: "customPrompt",
          hint: "当具体分类（如图片、视频）未配置独立 Prompt 时，将使用此提示词。支持变量: {filename}",
          keywords: "prompt default 默认 提示词",
        },
      ],
    },
    {
      title: "性能与并发控制",
      icon: Zap,
      items: [
        {
          id: "maxConcurrentTasks",
          label: "最大并发任务数 ({{ localSettings.maxConcurrentTasks }})",
          component: "SliderWithInput",
          props: { min: 1, max: 8, step: 1 },
          modelPath: "maxConcurrentTasks",
          hint: "同时进行的转写任务数量",
          keywords: "concurrent task 并发 任务",
        },
        {
          id: "executionDelay",
          label: "执行延迟 ({{ localSettings.executionDelay }}ms)",
          component: "SliderWithInput",
          props: { min: 0, max: 5000, step: 100 },
          modelPath: "executionDelay",
          hint: "每个任务开始前的等待时间，用于控制请求频率",
          keywords: "delay 延迟",
        },
        {
          id: "maxRetries",
          label: "最大重试次数 ({{ localSettings.maxRetries }}次)",
          component: "SliderWithInput",
          props: { min: 0, max: 10, step: 1 },
          modelPath: "maxRetries",
          hint: "转写失败时的自动重试次数",
          keywords: "retry 重试",
        },
        {
          id: "timeout",
          label: "超时时间 ({{ localSettings.timeout }}秒)",
          component: "SliderWithInput",
          props: { min: 30, max: 600, step: 1 },
          modelPath: "timeout",
          hint: "单个转写任务的最大等待时间",
          keywords: "timeout 超时",
        },
      ],
    },
    {
      title: "图片转写配置",
      icon: ImageIcon,
      items: [
        {
          id: "imageMode",
          label: "图片转写模式",
          component: "ElRadioGroup",
          props: { type: "button" },
          options: [
            { label: "视觉大模型 (VLM)", value: "vlm" },
            { label: "纯文字提取 (OCR)", value: "ocr" },
          ],
          modelPath: "image.mode",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.image.mode,
          hint: "VLM 适合图片理解和描述；OCR 适合截图、代码、文档扫描等纯文字提取场景。",
          keywords: "image mode vlm ocr 图片 模式",
        },
        {
          id: "imageOcrEngineType",
          label: "OCR 引擎",
          component: "ElSelect",
          props: {
            placeholder: "选择 OCR 引擎",
          },
          options: [
            {
              label: "跟随智能 OCR 默认设置",
              value: "default",
              description: "使用 Smart OCR 工具当前选择的引擎与配置。",
            },
            {
              label: "Tesseract.js",
              value: "tesseract",
              description: "本地 Tesseract 识别，适合中英文截图和文档。",
            },
            {
              label: "Native OCR",
              value: "native",
              description: "调用系统原生 OCR 能力，速度快，依赖平台支持。",
            },
            {
              label: "Cloud OCR",
              value: "cloud",
              description: "使用 Smart OCR 中配置的云端 OCR 服务。",
            },
            {
              label: "Plugin OCR",
              value: "plugin",
              description: "使用 Smart OCR 中配置的 OCR 扩展插件。",
            },
          ],
          modelPath: "image.ocrEngineType",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.image.ocrEngineType,
          hint: "OCR 模式会复用智能 OCR 的对应引擎配置。",
          keywords: "image ocr engine 图片 引擎",
          visible: (s) => s.image.mode === "ocr",
        },
        {
          id: "imageOcrPluginExtension",
          label: "OCR 插件扩展",
          component: "ElSelect",
          props: {
            placeholder: "选择 OCR 插件扩展",
            filterable: true,
            clearable: true,
          },
          options: () => {
            const extensions = getOcrExtensions();
            if (extensions.length === 0) {
              return [
                {
                  label: "未发现可用 OCR 插件",
                  value: "",
                  description: "请先在插件管理中安装并启用 OCR 扩展插件。",
                },
              ];
            }

            return extensions.map((extension) => ({
              label: extension.name,
              value: extension.id,
              description: `${extension.pluginName} / ${extension.method}${
                extension.enabled && !extension.broken ? "" : "（当前不可用）"
              }`,
            }));
          },
          modelPath: "image.ocrPluginExtensionId",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.image.ocrPluginExtensionId,
          hint: "指定本工具使用的 OCR 插件扩展；留空则使用智能 OCR 中配置的插件引擎。",
          keywords: "image ocr plugin extension 插件 扩展",
          visible: (s) =>
            s.image.mode === "ocr" && s.image.ocrEngineType === "plugin",
        },
        {
          id: "imageOcrPluginModelProfile",
          label: "插件模型 Profile",
          component: "ElSelect",
          props: {
            placeholder: "跟随插件默认模型",
            clearable: true,
          },
          options: (s) =>
            (getSelectedOcrExtension(s)?.modelProfiles ?? []).map(
              (profile) => ({
                label: profile.name,
                value: profile.id,
              })
            ),
          modelPath: "image.ocrPluginModelProfile",
          defaultValue:
            DEFAULT_TRANSCRIPTION_CONFIG.image.ocrPluginModelProfile,
          hint: "选择插件暴露的模型档位；留空则使用插件默认值。",
          keywords: "image ocr plugin model profile 插件 模型",
          visible: (s) =>
            s.image.mode === "ocr" &&
            s.image.ocrEngineType === "plugin" &&
            !!s.image.ocrPluginExtensionId &&
            (getSelectedOcrExtension(s)?.modelProfiles.length ?? 0) > 0,
        },
        {
          id: "imageOcrPluginLanguage",
          label: "插件识别语言",
          component: "ElSelect",
          props: {
            placeholder: "跟随插件默认语言",
            clearable: true,
          },
          options: (s) =>
            (getSelectedOcrExtension(s)?.languages ?? []).map((language) => ({
              label: language.name,
              value: language.id,
            })),
          modelPath: "image.ocrPluginLanguage",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.image.ocrPluginLanguage,
          hint: "选择插件暴露的识别语言；留空则使用插件默认值。",
          keywords: "image ocr plugin language 插件 语言",
          visible: (s) =>
            s.image.mode === "ocr" &&
            s.image.ocrEngineType === "plugin" &&
            !!s.image.ocrPluginExtensionId &&
            (getSelectedOcrExtension(s)?.languages.length ?? 0) > 0,
        },
        {
          id: "imageOcrBatchSize",
          label: "OCR 分批大小 ({{ localSettings.image.ocrBatchSize }}切片/批)",
          component: "SliderWithInput",
          props: { min: 1, max: 10, step: 1 },
          modelPath: "image.ocrBatchSize",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.image.ocrBatchSize,
          hint: "控制每次提交给 OCR 引擎的图片切片数。较小的值可以避免本地引擎过载和内存溢出，并能更及时地响应取消操作。",
          keywords: "image ocr batch size 分批 大小 切片数",
          visible: (s) => s.image.mode === "ocr",
        },
        {
          id: "imageModel",
          label: "图片模型",
          component: LlmModelSelector,
          props: {
            capabilities: { vision: true, embedding: false, rerank: false },
          },
          modelPath: "image.modelIdentifier",
          hint: "专门用于图片转写的模型。留空则使用上述兜底模型。",
          keywords: "image model 图片 模型",
          visible: (s) => s.image.mode !== "ocr",
        },
        {
          id: "imagePrompt",
          label: "图片 Prompt",
          component: "PromptEditor",
          props: {
            rows: 6,
            placeholder: "输入图片转写提示词",
            defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.image.customPrompt,
          },
          modelPath: "image.customPrompt",
          hint: "用于指导模型如何转写图片内容",
          keywords: "image prompt 图片 提示词",
          visible: (s) => s.image.mode !== "ocr",
        },
        {
          id: "imageTemperature",
          label: "温度 ({{ localSettings.image.temperature }})",
          component: "SliderWithInput",
          props: { min: 0, max: 2, step: 0.1 },
          modelPath: "image.temperature",
          hint: "较低的温度会产生更确定性的转写结果",
          keywords: "image temperature 图片 温度",
          visible: (s) => s.image.mode !== "ocr",
        },
        {
          id: "imageMaxTokens",
          label: "最大 Token",
          component: "SliderWithInput",
          props: { min: 256, max: TRANSCRIPTION_MAX_OUTPUT_TOKENS, step: 256 },
          modelPath: "image.maxTokens",
          hint: "图片转写结果的最大 token 数",
          keywords: "image max tokens 图片",
          visible: (s) => s.image.mode !== "ocr",
        },
        {
          id: "enableImageSlicer",
          label: "启用切片器",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "enableImageSlicer",
          hint: "",
          keywords: "image slicer 切片",
        },
        {
          id: "aspectRatioThreshold",
          label:
            "宽高比阈值 ({{ localSettings.imageSlicerConfig.aspectRatioThreshold }}:1)",
          component: "SliderWithInput",
          props: { min: 1, max: 10, step: 0.5 },
          modelPath: "imageSlicerConfig.aspectRatioThreshold",
          hint: "图片的长宽比超过此值时才会触发智能切图",
          keywords: "aspect ratio 宽高比",
          visible: (s) => s.enableImageSlicer,
        },
        {
          id: "minCutHeight",
          label:
            "最小切片高度 ({{ localSettings.imageSlicerConfig.minCutHeight }}px)",
          component: "SliderWithInput",
          props: { min: 100, max: 2000, step: 100 },
          modelPath: "imageSlicerConfig.minCutHeight",
          hint: "控制切片的最小高度，防止切图太碎",
          keywords: "min cut height 切片 高度",
          visible: (s) => s.enableImageSlicer,
        },
      ],
    },
    {
      title: "音频转写配置",
      icon: Headphones,
      items: [
        {
          id: "audioModel",
          label: "音频模型",
          component: LlmModelSelector,
          props: {
            capabilities: { audio: true, embedding: false, rerank: false },
          },
          modelPath: "audio.modelIdentifier",
          hint: "专门用于音频转写的模型。支持多模态模型 (如 GPT-4o-Audio) 与专用 ASR/STT 模型 (如 audio.cpp)。留空则使用上述兜底模型。",
          keywords: "audio model 音频 模型",
        },
        {
          id: "audioPrompt",
          label: "音频 Prompt",
          component: "PromptEditor",
          props: {
            rows: 6,
            placeholder: "输入音频转写提示词",
            defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.audio.customPrompt,
          },
          modelPath: "audio.customPrompt",
          hint: "用于指导模型如何转写音频内容",
          keywords: "audio prompt 音频 提示词",
        },
        {
          id: "audioTemperature",
          label: "温度 ({{ localSettings.audio.temperature }})",
          component: "SliderWithInput",
          props: { min: 0, max: 2, step: 0.1 },
          modelPath: "audio.temperature",
          hint: "较低的温度会产生更确定性的转写结果",
          keywords: "audio temperature 音频 温度",
        },
        {
          id: "audioMaxTokens",
          label: "最大 Token",
          component: "SliderWithInput",
          props: { min: 256, max: TRANSCRIPTION_MAX_OUTPUT_TOKENS, step: 256 },
          modelPath: "audio.maxTokens",
          hint: "音频转写结果的最大 token 数",
          keywords: "audio max tokens 音频",
        },
        {
          id: "audioEnableCompression",
          label: "启用音频压缩",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "audio.enableCompression",
          hint: "开启后，当音频体积超过限制时，将尝试自动压缩以减少上传体积（需配置 FFmpeg）。",
          keywords: "audio compression 压缩",
        },
        {
          id: "audioMaxDirectSizeMB",
          label: "体积限制 ({{ localSettings.audio.maxDirectSizeMB }}MB)",
          component: "SliderWithInput",
          props: { min: 1, max: 50, step: 1 },
          modelPath: "audio.maxDirectSizeMB",
          hint: "音频体积限制，超过将尝试压缩。",
          keywords: "audio size 体积 限制",
        },
        {
          id: "audioBitrate",
          label: "目标比特率",
          component: "ElSelect",
          props: {
            options: [
              { label: "32 kbps (极低)", value: "32k" },
              { label: "64 kbps (低)", value: "64k" },
              { label: "128 kbps (标准)", value: "128k" },
              { label: "192 kbps (高)", value: "192k" },
            ],
          },
          modelPath: "audio.bitrate",
          hint: "压缩后的音频比特率。较低的比特率可以显著减小体积，但会损失音质。",
          keywords: "audio bitrate 比特率",
          visible: (s) => s.audio.enableCompression,
        },
      ],
    },
    {
      title: "视频转写配置",
      icon: Video,
      items: [
        {
          id: "videoModel",
          label: "视频模型",
          component: LlmModelSelector,
          props: {
            capabilities: {
              video: true,
              vision: true,
              embedding: false,
              rerank: false,
            },
          },
          modelPath: "video.modelIdentifier",
          hint: "专门用于视频转写的模型。留空则使用上述兜底模型。",
          keywords: "video model 视频 模型",
        },
        {
          id: "videoPrompt",
          label: "视频 Prompt",
          component: "PromptEditor",
          props: {
            rows: 6,
            placeholder: "输入视频转写提示词",
            defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.video.customPrompt,
          },
          modelPath: "video.customPrompt",
          hint: "用于指导模型如何转写视频内容",
          keywords: "video prompt 视频 提示词",
        },
        {
          id: "videoTemperature",
          label: "温度 ({{ localSettings.video.temperature }})",
          component: "SliderWithInput",
          props: { min: 0, max: 2, step: 0.1 },
          modelPath: "video.temperature",
          hint: "较低的温度会产生更确定性的转写结果",
          keywords: "video temperature 视频 温度",
        },
        {
          id: "videoMaxTokens",
          label: "最大 Token",
          component: "SliderWithInput",
          props: { min: 256, max: TRANSCRIPTION_MAX_OUTPUT_TOKENS, step: 256 },
          modelPath: "video.maxTokens",
          hint: "视频转写结果的最大 token 数",
          keywords: "video max tokens 视频",
        },
        {
          id: "ffmpegPath",
          label: "FFmpeg 路径",
          component: "FileSelector",
          modelPath: "ffmpegPath",
          hint: "留空将跟随全局运行环境中的 FFmpeg 路径。",
          keywords: "ffmpeg path 路径",
          action: "selectFFmpegPath",
        },
        {
          id: "enableCompression",
          label: "启用视频压缩",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "video.enableCompression",
          hint: "",
          keywords: "video compression 压缩",
        },
        {
          id: "maxDirectSizeMB",
          label: "体积限制 ({{ localSettings.video.maxDirectSizeMB }}MB)",
          component: "SliderWithInput",
          props: { min: 1, max: 100, step: 1 },
          modelPath: "video.maxDirectSizeMB",
          hint: "视频体积限制，超过将尝试压缩。<br /><span style='color: var(--el-color-warning)'>注意：Base64 编码会使上传体积增加约 33%，请预留空间。</span>",
          keywords: "video size 体积 限制",
        },
        {
          id: "maxFps",
          label: "最大帧率 ({{ localSettings.video.maxFps }} FPS)",
          component: "SliderWithInput",
          props: { min: 1, max: 60, step: 1 },
          modelPath: "video.maxFps",
          hint: "限制视频的最大帧率",
          keywords: "video fps 帧率",
          visible: (s) => s.video.enableCompression,
        },
        {
          id: "maxResolution",
          label: "最大分辨率 ({{ localSettings.video.maxResolution }}p)",
          component: "SliderWithInput",
          props: { min: 360, max: 2160, step: 120 },
          modelPath: "video.maxResolution",
          hint: "限制视频的最大分辨率",
          keywords: "video resolution 分辨率",
          visible: (s) => s.video.enableCompression,
        },
        {
          id: "enableGpu",
          label: "启用 GPU 加速",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "video.enableGpu",
          hint: "使用 NVIDIA GPU (h264_nvenc) 加速压缩，需硬件支持",
          keywords: "gpu hardware acceleration 硬件加速",
          visible: (s) => s.video.enableCompression,
        },
        {
          id: "autoAdjustResolution",
          label: "自动调整分辨率",
          layout: "inline",
          component: "ElSwitch",
          modelPath: "video.autoAdjustResolution",
          hint: "当目标体积过小时，自动降低分辨率以保持画质清晰度",
          keywords: "auto resolution 自动 分辨率",
          visible: (s) => s.video.enableCompression,
        },
      ],
    },
    {
      title: "文档转写配置",
      icon: FileText,
      items: [
        {
          id: "documentMode",
          label: "文档转写模式",
          component: "ElRadioGroup",
          props: { type: "button" },
          options: [
            { label: "大模型智能解析 (LLM)", value: "llm" },
            { label: "纯文字提取 (OCR)", value: "ocr" },
          ],
          modelPath: "document.mode",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.document.mode,
          hint: "LLM 适合结构化解析、表格还原和公式提取；OCR 适合扫描版、双栏或大体积 PDF 的纯文字提取。",
          keywords: "document mode llm ocr 文档 模式",
        },
        {
          id: "documentOcrEngineType",
          label: "OCR 引擎",
          component: "ElSelect",
          props: {
            placeholder: "选择 OCR 引擎",
          },
          options: [
            {
              label: "跟随图片转写配置",
              value: "default",
              description: "使用【图片转写配置】中选择的引擎与配置。",
            },
            {
              label: "Tesseract.js",
              value: "tesseract",
              description: "本地 Tesseract 识别，适合中英文截图和文档。",
            },
            {
              label: "Native OCR",
              value: "native",
              description: "调用系统原生 OCR 能力，速度快，依赖平台支持。",
            },
            {
              label: "Cloud OCR",
              value: "cloud",
              description: "使用 Smart OCR 中配置的云端 OCR 服务。",
            },
            {
              label: "Plugin OCR",
              value: "plugin",
              description: "使用 Smart OCR 中配置的 OCR 扩展插件。",
            },
          ],
          modelPath: "document.ocrEngineType",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.document.ocrEngineType,
          hint: "OCR 模式会复用智能 OCR 的对应引擎配置。",
          keywords: "document ocr engine 文档 引擎",
          visible: (s) => s.document.mode === "ocr",
        },
        {
          id: "documentOcrPluginExtension",
          label: "OCR 插件扩展",
          component: "ElSelect",
          props: {
            placeholder: "选择 OCR 插件扩展",
            filterable: true,
            clearable: true,
          },
          options: () => {
            const extensions = getOcrExtensions();
            if (extensions.length === 0) {
              return [
                {
                  label: "未发现可用 OCR 插件",
                  value: "",
                  description: "请先在插件管理中安装并启用 OCR 扩展插件。",
                },
              ];
            }

            return extensions.map((extension) => ({
              label: extension.name,
              value: extension.id,
              description: `${extension.pluginName} / ${extension.method}${
                extension.enabled && !extension.broken ? "" : "（当前不可用）"
              }`,
            }));
          },
          modelPath: "document.ocrPluginExtensionId",
          defaultValue:
            DEFAULT_TRANSCRIPTION_CONFIG.document.ocrPluginExtensionId,
          hint: "指定本工具使用的 OCR 插件扩展；留空则使用智能 OCR 中配置的插件引擎。",
          keywords: "document ocr plugin extension 插件 扩展",
          visible: (s) =>
            s.document.mode === "ocr" && s.document.ocrEngineType === "plugin",
        },
        {
          id: "documentOcrPluginModelProfile",
          label: "插件模型 Profile",
          component: "ElSelect",
          props: {
            placeholder: "跟随插件默认模型",
            clearable: true,
          },
          options: (s) =>
            (getSelectedDocumentOcrExtension(s)?.modelProfiles ?? []).map(
              (profile) => ({
                label: profile.name,
                value: profile.id,
              })
            ),
          modelPath: "document.ocrPluginModelProfile",
          defaultValue:
            DEFAULT_TRANSCRIPTION_CONFIG.document.ocrPluginModelProfile,
          hint: "选择插件暴露的模型档位；留空则使用插件默认值。",
          keywords: "document ocr plugin model profile 插件 模型",
          visible: (s) =>
            s.document.mode === "ocr" &&
            s.document.ocrEngineType === "plugin" &&
            !!s.document.ocrPluginExtensionId &&
            (getSelectedDocumentOcrExtension(s)?.modelProfiles.length ?? 0) > 0,
        },
        {
          id: "documentOcrPluginLanguage",
          label: "插件识别语言",
          component: "ElSelect",
          props: {
            placeholder: "跟随插件默认语言",
            clearable: true,
          },
          options: (s) =>
            (getSelectedDocumentOcrExtension(s)?.languages ?? []).map(
              (language) => ({
                label: language.name,
                value: language.id,
              })
            ),
          modelPath: "document.ocrPluginLanguage",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.document.ocrPluginLanguage,
          hint: "选择插件暴露的识别语言；留空则使用插件默认值。",
          keywords: "document ocr plugin language 插件 语言",
          visible: (s) =>
            s.document.mode === "ocr" &&
            s.document.ocrEngineType === "plugin" &&
            !!s.document.ocrPluginExtensionId &&
            (getSelectedDocumentOcrExtension(s)?.languages.length ?? 0) > 0,
        },
        {
          id: "documentOcrBatchSize",
          label:
            "OCR 分批大小 ({{ localSettings.document.ocrBatchSize }}页/批)",
          component: "SliderWithInput",
          props: { min: 1, max: 10, step: 1 },
          modelPath: "document.ocrBatchSize",
          defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.document.ocrBatchSize,
          hint: "控制每次提交给 OCR 引擎的图片页数。较小的值可以避免本地引擎过载和内存溢出，并能更及时地响应取消操作。",
          keywords: "document ocr batch size 分批 大小 页数",
          visible: (s) => s.document.mode === "ocr",
        },
        {
          id: "documentModel",
          label: "文档模型",
          component: LlmModelSelector,
          props: {
            capabilities: {
              document: true,
              vision: true,
              embedding: false,
              rerank: false,
            },
          },
          modelPath: "document.modelIdentifier",
          hint: "专门用于文档转写的模型。留空则使用上述兜底模型。",
          keywords: "document model 文档 模型",
          visible: (s) => s.document.mode !== "ocr",
        },
        {
          id: "documentPrompt",
          label: "文档 Prompt",
          component: "PromptEditor",
          props: {
            rows: 6,
            placeholder: "输入文档转写提示词",
            defaultValue: DEFAULT_TRANSCRIPTION_CONFIG.document.customPrompt,
          },
          modelPath: "document.customPrompt",
          hint: "用于指导模型如何解析和转录文档内容",
          keywords: "document prompt 文档 提示词",
          visible: (s) => s.document.mode !== "ocr",
        },
        {
          id: "documentTemperature",
          label: "温度 ({{ localSettings.document.temperature }})",
          component: "SliderWithInput",
          props: { min: 0, max: 2, step: 0.1 },
          modelPath: "document.temperature",
          hint: "较低的温度会产生更确定性的转写结果",
          keywords: "document temperature 文档 温度",
          visible: (s) => s.document.mode !== "ocr",
        },
        {
          id: "documentMaxTokens",
          label: "最大 Token",
          component: "SliderWithInput",
          props: { min: 256, max: TRANSCRIPTION_MAX_OUTPUT_TOKENS, step: 1024 },
          modelPath: "document.maxTokens",
          hint: "文档转写结果的最大 token 数",
          keywords: "document max tokens 文档",
          visible: (s) => s.document.mode !== "ocr",
        },
      ],
    },
  ];
