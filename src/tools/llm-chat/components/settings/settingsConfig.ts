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

import { STREAM_EFFECT_OPTIONS } from "@/shared/rich-text/stream-effects";
import { getModelOutputTokenInputMax } from "@/utils/outputTokenLimits";
import { defineAsyncComponent } from "vue";
import {
  Settings2,
  Paintbrush,
  TextCursorInput,
  Paperclip,
  PanelRight,
  Bot,
  MessageSquareMore,
  Keyboard,
  PenTool,
  TerminalSquare,
  ListTree,
  Palette,
  Globe,
  Regex,
  Languages,
  FileText,
  Network,
  Zap,
  LayoutTemplate,
  Layers,
} from "lucide-vue-next";
import { RecallIcon, WorldbookIcon } from "@aiohub/tool-icons";
import type { SettingsSection } from "./settings-types";
import type { ChatSettings } from "../../../../shared/chat/types/settings";
import { availableVersions } from "@/tools/rich-text-renderer/stores/store";
import AppearanceLink from "./AppearanceLink.vue";
import MessageLayoutControl from "./MessageLayoutControl.vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { DEFAULT_SETTINGS } from "../../../../shared/chat/default-settings";
import { useOcrExtensions } from "@/tools/smart-ocr/platform";
import type { OcrExtension } from "@/shared/ocr/platform";

const ChatAppearanceSettings = defineAsyncComponent(
  () => import("./ChatAppearanceSettings.vue")
);
const RetryStatusCodesEditor = defineAsyncComponent(
  () => import("./RetryStatusCodesEditor.vue")
);

const getOcrExtensions = (): OcrExtension[] => {
  const { ocrExtensions } = useOcrExtensions();
  return ocrExtensions.value;
};

const getSelectedOcrExtension = (
  settings: ChatSettings
): OcrExtension | undefined => {
  const extensionId = settings.transcription.image.ocrPluginExtensionId;
  if (!extensionId) return undefined;
  return getOcrExtensions().find((extension) => extension.id === extensionId);
};

const getSelectedDocumentOcrExtension = (
  settings: ChatSettings
): OcrExtension | undefined => {
  const extensionId = settings.transcription.document.ocrPluginExtensionId;
  if (!extensionId) return undefined;
  return getOcrExtensions().find((extension) => extension.id === extensionId);
};

// 异步加载大型业务组件
const MarkdownStyleEditor = defineAsyncComponent(
  () =>
    import("@/tools/rich-text-renderer/components/style-editor/MarkdownStyleEditor.vue")
);
const ChatRegexEditor = defineAsyncComponent(
  () => import("@/tools/llm-chat/components/common/ChatRegexEditor.vue")
);
const PipelineConfig = defineAsyncComponent(
  () => import("./PipelineConfig.vue")
);
const WorldbookManager = defineAsyncComponent(
  () => import("@/tools/st-worldbook-manager/components/WorldbookManager.vue")
);
const WorldbookSelector = defineAsyncComponent(
  () => import("@/tools/st-worldbook-manager/components/WorldbookSelector.vue")
);
const KbEmbeddingInfo = defineAsyncComponent(
  () => import("./KbEmbeddingInfo.vue")
);
const QuickActionFullManager = defineAsyncComponent(
  () => import("../quick-action/QuickActionFullManager.vue")
);
const QuickActionSelector = defineAsyncComponent(
  () => import("../quick-action/QuickActionSelector.vue")
);

type Requirement = {
  id: string;
  hint: string;
  met: (s: ChatSettings) => boolean;
};

export const INHERIT_TOOL_DISPLAY = "inherit";
const expandCollapseOptions = [
  { label: "展开", value: "expanded" },
  { label: "折叠", value: "collapsed" },
];
function when(...conditions: Requirement[]) {
  return {
    visible: (s: ChatSettings) => conditions.every((c) => c.met(s)),
    prerequisites: (s: ChatSettings) => conditions.filter((c) => !c.met(s)),
  };
}
const needs = {
  longImages: {
    id: "longImageSlicing",
    hint: "开启发送长图时自动切分",
    met: (s) => !!s.requestSettings.longImageSlicing?.enabled,
  },
  retry: {
    id: "maxRetries",
    hint: "将最大重试次数设为至少一次",
    met: (s) => s.requestSettings.maxRetries > 0,
  },
  save: {
    id: "enableIncrementalSave",
    hint: "开启生成中自动保存",
    met: (s) => s.requestSettings.enableIncrementalSave,
  },
  width: {
    id: "enableContentWidthLimit",
    hint: "开启内容宽度限制",
    met: (s) => s.uiPreferences.enableContentWidthLimit,
  },
  scroll: {
    id: "autoScroll",
    hint: "开启自动滚动",
    met: (s) => s.uiPreferences.autoScroll,
  },
  navigator: {
    id: "showMessageNavigator",
    hint: "显示消息导航器",
    met: (s) => s.uiPreferences.showMessageNavigator,
  },
  compact: {
    id: "bubbleMode",
    hint: "开启连续紧凑",
    met: (s) => s.uiPreferences.bubbleLayout.continuous,
  },
  bubble: {
    id: "bubbleMode",
    hint: "切换到气泡布局",
    met: (s) => s.uiPreferences.bubbleLayout.mode === "bubble",
  },
  center: {
    id: "bubbleSystemAlign",
    hint: "将系统消息设为居中",
    met: (s) => s.uiPreferences.bubbleLayout.systemAlign === "center",
  },
  avatar: {
    id: "showAvatar",
    hint: "开启显示头像",
    met: (s) => s.uiPreferences.showAvatar,
  },
  outsideAvatar: {
    id: "bubbleAvatarPlacement",
    hint: "头像位置选择气泡外",
    met: (s) => s.uiPreferences.bubbleLayout.avatarPlacement === "outside",
  },
  outsideHeader: {
    id: "bubbleHeaderPlacement",
    hint: "头部信息选择气泡外",
    met: (s) => s.uiPreferences.bubbleLayout.headerPlacement === "outside",
  },
  animation: {
    id: "enableEnterAnimation",
    hint: "开启入场动画",
    met: (s) => s.uiPreferences.enableEnterAnimation,
  },
  freezer: {
    id: "enableHtmlFreezer",
    hint: "开启HTML冻结",
    met: (s) => s.uiPreferences.enableHtmlFreezer,
  },
  topic: {
    id: "enabled",
    hint: "开启自动生成话题标题",
    met: (s) => s.topicNaming.enabled,
  },
  translate: {
    id: "translationEnabled",
    hint: "开启翻译功能",
    met: (s) => s.translation.enabled,
  },
  transcribe: {
    id: "transEnabled",
    hint: "开启转写功能",
    met: (s) => s.transcription.enabled,
  },
  repetition: {
    id: "transEnableRepetitionDetection",
    hint: "开启重复检测",
    met: (s) => s.transcription.enableRepetitionDetection,
  },
  smart: {
    id: "transStrategy",
    hint: "选择智能转写策略",
    met: (s) => s.transcription.strategy === "smart",
  },
  imageOcr: {
    id: "transImageMode",
    hint: "图片转写选择OCR",
    met: (s) => s.transcription.image.mode === "ocr",
  },
  imagePlugin: {
    id: "transImageOcrEngineType",
    hint: "选择插件引擎",
    met: (s) => s.transcription.image.ocrEngineType === "plugin",
  },
  imageExtension: {
    id: "transImageOcrPluginExtension",
    hint: "选择OCR插件扩展",
    met: (s) => !!s.transcription.image.ocrPluginExtensionId,
  },
  imageProfiles: {
    id: "transImageOcrPluginExtension",
    hint: "选择提供模型档位的扩展",
    met: (s) => (getSelectedOcrExtension(s)?.modelProfiles.length ?? 0) > 0,
  },
  imageLanguages: {
    id: "transImageOcrPluginExtension",
    hint: "选择提供语言选项的扩展",
    met: (s) => (getSelectedOcrExtension(s)?.languages.length ?? 0) > 0,
  },
  imageVlm: {
    id: "transImageMode",
    hint: "图片转写选择视觉大模型",
    met: (s) => s.transcription.image.mode !== "ocr",
  },
  slicer: {
    id: "transEnableSlicer",
    hint: "开启图片切分",
    met: (s) => !!s.transcription.enableImageSlicer,
  },
  audioCompression: {
    id: "transAudioEnableCompression",
    hint: "开启音频压缩",
    met: (s) => s.transcription.audio.enableCompression,
  },
  avCompression: {
    id: "transVideoEnableCompression",
    hint: "开启音频或视频压缩",
    met: (s) =>
      s.transcription.video.enableCompression ||
      s.transcription.audio.enableCompression,
  },
  videoCompression: {
    id: "transVideoEnableCompression",
    hint: "开启视频压缩",
    met: (s) => s.transcription.video.enableCompression,
  },
  docOcr: {
    id: "transDocumentMode",
    hint: "文档转写选择OCR",
    met: (s) => s.transcription.document.mode === "ocr",
  },
  docPlugin: {
    id: "transDocumentOcrEngineType",
    hint: "选择插件引擎",
    met: (s) => s.transcription.document.ocrEngineType === "plugin",
  },
  docExtension: {
    id: "transDocumentOcrPluginExtension",
    hint: "选择OCR插件扩展",
    met: (s) => !!s.transcription.document.ocrPluginExtensionId,
  },
  docProfiles: {
    id: "transDocumentOcrPluginExtension",
    hint: "选择提供模型档位的扩展",
    met: (s) =>
      (getSelectedDocumentOcrExtension(s)?.modelProfiles.length ?? 0) > 0,
  },
  docLanguages: {
    id: "transDocumentOcrPluginExtension",
    hint: "选择提供语言选项的扩展",
    met: (s) => (getSelectedDocumentOcrExtension(s)?.languages.length ?? 0) > 0,
  },
  docVlm: {
    id: "transDocumentMode",
    hint: "文档转写选择大模型",
    met: (s) => s.transcription.document.mode !== "ocr",
  },
  convert: {
    id: "convertHtmlToMd",
    hint: "开启HTML转MD",
    met: (s) => s.contextOptimization.convertHtmlToMd,
  },
} satisfies Record<string, Requirement>;

export const settingsConfig: SettingsSection[] = [
  {
    title: "附件发送",
    icon: Paperclip,
    items: [
      {
        id: "longImageSlicing",
        label: "发送长图时自动切分",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "requestSettings.longImageSlicing.enabled",
        hint: "发送前沿图片空白区域切分长图，再分别应用图片压缩。可保留更多文字细节，也可能增加图片数量和 Token 用量。",
        keywords: "request image slice split 长图 切图 切分 附件 压缩",
      },
      {
        id: "longImageAspectRatio",
        label:
          "长宽比阈值（{{ localSettings.requestSettings.longImageSlicing.aspectRatioThreshold }}:1）",
        component: "SliderWithInput",
        props: { min: 1, max: 10, step: 0.5 },
        modelPath: "requestSettings.longImageSlicing.aspectRatioThreshold",
        hint: "图片高度与宽度之比超过此值时尝试切分；缺少合适空白时保留整图。",
        ...when(needs.longImages),
        keywords: "request image slice ratio 长图 长宽比",
      },
      {
        id: "longImageMinCutHeight",
        label: "最小切片高度",
        component: "SliderWithInput",
        props: { min: 100, max: 2000, step: 20 },
        modelPath: "requestSettings.longImageSlicing.minCutHeight",
        hint: "单位为像素。较大的值可以减少碎片，保留段落上下文。",
        ...when(needs.longImages),
        keywords: "request image slice height 长图 切片 高度",
      },
      {
        id: "imageOnlyMessagePlaceholder",
        label: "媒体附件消息补充占位文本",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "requestSettings.imageOnlyMessagePlaceholder",
        hint: "仅发送附件且正文和转写文本为空时，按附件类型补充 [图片]、[音频]、[视频] 或 [文档]，支持混合附件。补充内容仅用于发送请求，聊天记录保持原样；默认开启，可按需关闭。",
        keywords:
          "request image audio video document media placeholder 附件 图片 音频 视频 文档 空文本 占位 兼容 400",
      },
    ],
  },
  {
    title: "默认模型",
    icon: Bot,
    items: [
      {
        id: "defaultModel",
        label: "默认模型",
        component: LlmModelSelector,
        modelPath: "modelPreferences.defaultModel",
        props: {
          capabilities: { embedding: false, rerank: false },
        },
        hint: "新建智能体或会话时默认使用的模型，作为兜底选项",
        keywords: "model default 默认 模型",
        defaultValue: "",
      },
    ],
  },
  {
    title: "请求设置",
    icon: Globe,
    items: [
      {
        id: "splitVcpResponses",
        label: "VCP 消息拆分",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.splitVcpResponses",
        hint: "将 VCP 流式回复中的模型回复与工具结果拆分为独立消息。修改后从下一次请求生效。",
        keywords: "vcp stream split segment 消息 拆分 分段 工具 结果",
      },
      {
        id: "mergeVcpHistory",
        label: "VCP 历史发送合并",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.mergeVcpHistory",
        hint: "发送到 VCP 文本渠道时，将同一次回复拆分出的历史合并回原始顺序。修改后从下一次请求生效。",
        keywords: "vcp history merge replay send 合并 历史 发送 回放",
      },
      {
        id: "timeout",
        label:
          "请求超时 ({{ (localSettings.requestSettings.timeout / 1000).toFixed(0) }}秒)",
        component: "ElSlider",
        props: {
          min: 10000,
          max: 1_200_000,
          step: 5000,
          "format-tooltip": (val: number) => `${(val / 1000).toFixed(0)}秒`,
        },
        modelPath: "requestSettings.timeout",
        hint: "流式聊天在收到响应后停止计时，普通请求按总时长计时。虚拟渠道仍按渠道设置限制每次尝试和总时长。",
        keywords: "request timeout 请求 超时",
      },
      {
        id: "maxRetries",
        label:
          "最大重试次数 ({{ localSettings.requestSettings.maxRetries }}次)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 10,
          step: 1,
          "format-tooltip": (val: number) => `${val}次`,
        },
        modelPath: "requestSettings.maxRetries",
        hint: "请求异常及工具后回复落空的最大重试次数，设为 0 时仅提示失败",
        keywords: "request retry 请求 重试",
      },
      {
        id: "toolReplyAutoRetry",
        label: "工具后回复落空",
        component: "ElRadioGroup",
        modelPath: "requestSettings.toolReplyAutoRetry",
        options: [
          { label: "自动重试", value: true },
          { label: "仅提醒", value: false },
        ],
        hint: "工具结果已返回，模型未生成正文时，从已有结果后重新请求回复；次数与请求重试共用。",
        keywords: "工具 回复 空白 思考 重试 VCP",
      },
      {
        id: "retryInterval",
        label: "重试间隔 ({{ localSettings.requestSettings.retryInterval }}ms)",
        component: "ElSlider",
        props: {
          min: 500,
          max: 5000,
          step: 500,
          "format-tooltip": (val: number) => `${val}ms`,
        },
        modelPath: "requestSettings.retryInterval",
        hint: "请求失败重试之间的等待时间",
        keywords: "request retry interval 重试 间隔",
      },
      {
        id: "retryMode",
        label: "重试模式",
        component: "ElRadioGroup",
        modelPath: "requestSettings.retryMode",
        options: [
          { label: "固定间隔", value: "fixed" },
          { label: "指数退避", value: "exponential" },
        ],
        hint: "固定间隔：每次重试等待相同时间<br/>指数退避：每次重试等待时间翻倍（推荐）",
        keywords: "request retry mode strategy 重试 模式 策略",
      },
      {
        id: "retryStatusCodes",
        label: "自动重试状态码",
        component: RetryStatusCodesEditor,
        modelPath: "requestSettings.retryStatusCodes",
        defaultValue: DEFAULT_SETTINGS.requestSettings.retryStatusCodes,
        hint: "仅当响应状态码命中这些号段时才自动重试；逗号分隔的区间或单值（如 500-503,520）。2xx、504、524 始终排除，超时与网络错误不受此限制。",
        keywords: "request retry status code 重试 状态码 白名单 号段",
        ...when(needs.retry),
      },
      {
        id: "enableIncrementalSave",
        label: "生成中自动保存",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "requestSettings.enableIncrementalSave",
        hint: "消息生成过程中定期保存会话状态，防止崩溃或刷新导致内容丢失",
        keywords: "request save persistence 自动保存 持久化 崩溃 刷新",
      },
      {
        id: "incrementalSaveInterval",
        label:
          "自动保存间隔 ({{ localSettings.requestSettings.incrementalSaveInterval }}ms)",
        component: "ElSlider",
        props: {
          min: 500,
          max: 10000,
          step: 500,
          "format-tooltip": (val: number) => `${val}ms`,
        },
        modelPath: "requestSettings.incrementalSaveInterval",
        hint: "控制生成过程中增量保存的频率",
        keywords: "request save interval 自动保存 间隔",
        ...when(needs.save),
      },
    ],
  },
  {
    title: "聊天工作区",
    icon: PanelRight,
    items: [
      {
        id: "titleBarActions",
        label: "在标题栏切换角色和模型",
        component: "ElSwitch",
        modelPath: "uiPreferences.titleBarActions",
        hint: "窗口变窄时，选择器会自动回到聊天顶栏。",
        keywords: "窗口 标题栏 智能体 模型 选择器",
      },
    ],
  },
  {
    title: "聊天外观",
    icon: Layers,
    items: [
      {
        id: "chatAppearance",
        label: "全局聊天预设",
        component: ChatAppearanceSettings,
        modelPath: "uiPreferences.chatAppearance",
        hint: "切换后，所有跟随全局的角色都会使用这套预设。",
        keywords:
          "主题 正文排版 Markdown 聊天壁纸 全局壁纸 窗口外框 标题栏 模块导航 背景 图片 图层 装饰 位置 对齐 构图 缩放 偏移 不透明度 渐隐 CSS 初雪来信 夜航电台 海岸手记",
      },
      {
        id: "agentAppearance",
        label: "当前角色",
        component: AppearanceLink,
        modelPath: "",
        hint: "为当前角色指定预设、设置立绘或编写专属 CSS。",
        keywords: "智能体 Agent 侧栏 立绘 角色状态 方案 跟随全局 独立外观",
      },
    ],
  },
  {
    title: "工具与记录展示",
    icon: ListTree,
    items: [
      {
        id: "toolDetailDisplay",
        label: "工具调用详情",
        component: "ElSelect",
        modelPath: "uiPreferences.toolDisplay.tool",
        defaultValue: INHERIT_TOOL_DISPLAY,
        options: [
          { label: "跟随默认", value: INHERIT_TOOL_DISPLAY },
          ...expandCollapseOptions,
        ],
        hint: "参数和执行结果默认折叠，展开后可查看详情。",
        keywords: "工具调用折叠 工具调用默认折叠 参数 回执 tool call details",
      },
      {
        id: "recordCardDisplay",
        label: "独立记录卡片",
        component: "ElSelect",
        modelPath: "uiPreferences.toolDisplay.record",
        defaultValue: INHERIT_TOOL_DISPLAY,
        options: [
          { label: "跟随工具推荐", value: INHERIT_TOOL_DISPLAY },
          ...expandCollapseOptions,
          { label: "书写时展开", value: "writing" },
        ],
        hint: "日记和思绪默认展开。选「书写时展开」，写完后自动收起。",
        keywords: "日记 思绪 记录 流式 书写 展开 折叠 record card",
      },
      {
        id: "toolFailureDisplay",
        label: "失败展示",
        component: "ElSelect",
        modelPath: "uiPreferences.toolDisplay.failure",
        defaultValue: INHERIT_TOOL_DISPLAY,
        options: [
          { label: "跟随默认", value: INHERIT_TOOL_DISPLAY },
          { label: "错误摘要", value: "summary" },
          ...expandCollapseOptions,
        ],
        hint: "默认显示错误摘要，也可展开详情或折叠显示。",
        keywords: "错误 失败 摘要 展开 折叠 error failure",
      },
    ],
  },
  {
    title: "界面偏好",
    icon: Settings2,
    items: [
      {
        id: "contextUsageDisplay",
        label: "上下文用量",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.contextUsageDisplay",
        options: [
          { label: "数字", value: "number" },
          { label: "图标＋进度", value: "ring" },
        ],
        hint: "输入框下方显示输入 Token 数或占用比例。整圈对应当前输入上限，刻度表示自动压缩阈值。",
        keywords:
          "token 上下文 用量 进度 输入框 自动压缩 压缩线 进度环 圆环 阈值 刻度",
      },
      {
        id: "simplifyContextUsage",
        label: "简化上下文用量详情",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.simplifyContextUsage",
        hint: "合并显示对话、记忆和预设等用量。工具声明与调用回执单独列出。",
        keywords: "上下文 用量 简化 占比 悬浮 详情 记忆 VCP 召回 token",
      },
      {
        id: "showModelSelector",
        label: "显示模型选择器",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showModelSelector",
        hint: "在头部显示当前模型并允许切换",
        keywords: "ui model selector switch 模型 选择 切换",
      },
      {
        id: "autoScroll",
        label: "自动滚动",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.autoScroll",
        hint: "新消息出现时自动滚动到底部",
        keywords: "ui scroll 滚动",
      },
      {
        id: "smoothAutoScroll",
        label: "平滑滚动",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.smoothAutoScroll",
        hint: "启用后，自动滚动将使用平滑过渡效果",
        keywords: "ui scroll smooth 滚动 平滑",
        ...when(needs.scroll),
      },
      {
        id: "autoScrollThreshold",
        label:
          "触底吸附距离 ({{ localSettings.uiPreferences.autoScrollThreshold }}px)",
        component: "ElSlider",
        props: {
          min: 50,
          max: 500,
          step: 10,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.autoScrollThreshold",
        hint: "当滚动位置距离底部小于此值时，认为用户在查看最新消息，会自动跟随滚动",
        keywords: "ui scroll threshold bottom 滚动 触底 阈值 吸附",
        ...when(needs.scroll),
      },
      {
        id: "showMessageNavigator",
        label: "显示消息导航器",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showMessageNavigator",
        hint: "在聊天区域显示消息刻度、跳转按钮与压缩历史入口",
        keywords: "ui navigator 导航",
      },
      {
        id: "navigatorPreviewLength",
        label:
          "刻度预览字数 ({{ localSettings.uiPreferences.navigatorPreviewLength }})",
        component: "ElSlider",
        props: { min: 20, max: 160, step: 1 },
        modelPath: "uiPreferences.navigatorPreviewLength",
        hint: "悬停在刻度上时，超出此字数的内容以省略号收尾",
        keywords: "导航 刻度 悬停 提问 预览 长度 截断",
        ...when(needs.navigator),
      },
      {
        id: "autoSwitchAgentOnSessionChange",
        label: "自动切换智能体",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.autoSwitchAgentOnSessionChange",
        hint: "切换会话时，自动切换到该会话使用的智能体",
        keywords: "ui agent switch session 智能体 切换 会话",
      },
      {
        id: "headerBackgroundOpacity",
        label:
          "头部背景不透明度 ({{ (localSettings.uiPreferences.headerBackgroundOpacity * 100).toFixed(0) }}%)",
        component: "ElSlider",
        props: { min: 0, max: 1, step: 0.05 },
        modelPath: "uiPreferences.headerBackgroundOpacity",
        hint: "控制聊天区域顶部的透明度，独立于全局设置",
        keywords: "ui header background opacity 透明度",
      },
      {
        id: "headerBlurIntensity",
        label:
          "头部背景模糊 ({{ localSettings.uiPreferences.headerBlurIntensity }}px)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 50,
          step: 1,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.headerBlurIntensity",
        hint: "控制聊天区域顶部的背景模糊强度，独立于全局设置",
        keywords: "ui header blur 模糊",
      },
      {
        id: "enableDetachableHandle",
        label: "允许悬浮窗分离",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.enableDetachableHandle",
        hint: "是否在组件（如输入框、对话区）上显示悬浮窗手柄。关闭后，非悬浮状态下将隐藏手柄。",
        keywords: "ui detach handle 分离 悬浮窗 手柄",
      },
      {
        id: "showWallpaperInDetachedMode",
        label: "悬浮窗模式下显示壁纸",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showWallpaperInDetachedMode",
        hint: "分离聊天区或输入框时，在悬浮窗内显示当前聊天壁纸。",
        keywords: "ui wallpaper background detached 分离 悬浮窗 壁纸 背景",
      },
      {
        id: "useNativeTextarea",
        label: "使用原生输入框",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.useNativeTextarea",
        hint: "规避 Chromium 149+ 中文输入首次丢失 Bug。纯文本输入框，无语法高亮和宏补全。",
        keywords:
          "ui native textarea ime bug chromium 149 输入 中文 textarea 原生 输入框",
      },
    ],
  },
  {
    title: "消息外观",
    icon: LayoutTemplate,
    items: [
      {
        id: "bubbleMode",
        label: "布局模式",
        component: MessageLayoutControl,
        modelPath: "uiPreferences.bubbleLayout",
        hint: "连续紧凑时，相邻回复共用头像和名称。右键单段可操作该条消息。",
        keywords:
          "bubble layout card compact continuous 气泡 卡片 布局 连续 紧凑 分组 右键",
      },
      {
        id: "autoCollapseTurnProcess",
        label: "自动折叠整轮过程",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.autoCollapseTurnProcess",
        hint: "回复完成后收起过程，保留内容充实的正文与最终回复；关闭后过程保持展开，仍可手动收起。",
        keywords: "auto collapse turn process 自动 折叠 整轮 过程 展开",
        ...when(needs.compact),
      },
      {
        id: "fontSize",
        groupCollapsible: { name: "text", title: "文字与间距" },
        label: "字体大小 ({{ localSettings.uiPreferences.fontSize }}px)",
        component: "ElSlider",
        props: {
          min: 12,
          max: 20,
          step: 1,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.fontSize",
        hint: "",
        keywords: "ui font size 字体",
      },
      {
        id: "lineHeight",
        groupCollapsible: { name: "text", title: "文字与间距" },
        label: "行高 ({{ localSettings.uiPreferences.lineHeight }})",
        component: "ElSlider",
        props: { min: 1.2, max: 2.0, step: 0.1 },
        modelPath: "uiPreferences.lineHeight",
        hint: "",
        keywords: "ui line height 行高",
      },
      {
        id: "letterSpacing",
        groupCollapsible: { name: "text", title: "文字与间距" },
        label: "字间距 ({{ localSettings.uiPreferences.letterSpacing }}px)",
        component: "ElSlider",
        props: {
          min: -0.5,
          max: 5,
          step: 0.1,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.letterSpacing",
        hint: "调节文字之间的横向间距，解决文字拥挤问题",
        keywords: "ui letter spacing 字间距 间距",
      },
      {
        id: "enableContentWidthLimit",
        groupCollapsible: { name: "text", title: "文字与间距" },
        label: "限制内容宽度",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.enableContentWidthLimit",
        hint: "启用后，消息内容将居中显示并限制最大宽度",
        keywords: "ui width limit 宽度 限制 居中",
      },
      {
        id: "contentMaxWidth",
        groupCollapsible: { name: "text", title: "文字与间距" },
        label:
          "内容最大宽度 ({{ localSettings.uiPreferences.contentMaxWidth }}px)",
        component: "ElSlider",
        props: {
          min: 300,
          max: 2600,
          step: 50,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.contentMaxWidth",
        hint: "设置消息内容区域的最大宽度",
        keywords: "ui width max 宽度 最大",
        ...when(needs.width),
      },
      {
        id: "messageImageMaxWidth",
        label: "图片宽度上限（px）",
        component: "ElInputNumber",
        modelPath: "uiPreferences.messageImageMaxWidth",
        props: { min: 0, max: 4000, step: 40 },
        hint: "适用于正文中未指定宽度的图片。设为 0 时随消息宽度显示。",
        keywords: "image max width 图片 宽度 尺寸 QQ 粘贴",
      },
      {
        id: "bubbleUserAlign",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label: "用户消息对齐",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.bubbleLayout.userAlign",
        options: [
          { label: "靠左", value: "left" },
          { label: "靠右", value: "right" },
        ],
        hint: "",
        keywords: "bubble user align 气泡 用户 对齐",
        ...when(needs.bubble),
      },
      {
        id: "bubbleAssistantAlign",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label: "助手消息对齐",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.bubbleLayout.assistantAlign",
        options: [
          { label: "靠左", value: "left" },
          { label: "靠右", value: "right" },
        ],
        hint: "",
        keywords: "bubble assistant align 气泡 助手 对齐",
        ...when(needs.bubble),
      },
      {
        id: "bubbleSystemAlign",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label: "系统 / 压缩消息位置",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.bubbleLayout.systemAlign",
        options: [
          { label: "居中 (旁白)", value: "center" },
          { label: "靠左", value: "left" },
        ],
        hint: "压缩节点也跟随此设置",
        keywords: "bubble system compression align 系统 压缩 居中 旁白",
        ...when(needs.bubble),
      },
      {
        id: "bubbleMaxWidthPercent",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label:
          "气泡最大宽度 ({{ localSettings.uiPreferences.bubbleLayout.maxWidthPercent }}%)",
        component: "ElSlider",
        props: {
          min: 40,
          max: 100,
          step: 5,
          "format-tooltip": (val: number) => `${val}%`,
        },
        modelPath: "uiPreferences.bubbleLayout.maxWidthPercent",
        hint: "相对于消息列表容器的最大宽度百分比",
        keywords: "bubble width percent 气泡 宽度 百分比",
        ...when(needs.bubble),
      },
      {
        id: "bubbleMaxWidthPx",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label:
          "气泡最大绝对宽度 ({{ localSettings.uiPreferences.bubbleLayout.maxWidthPx }}px)",
        component: "ElSlider",
        props: {
          min: 300,
          max: 1400,
          step: 20,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.bubbleLayout.maxWidthPx",
        hint: "气泡最大宽度的绝对上限（作为百分比的兜底）",
        keywords: "bubble max width 气泡 最大 宽度 像素",
        ...when(needs.bubble),
      },
      {
        id: "bubbleSystemMaxWidthPercent",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label:
          "系统消息最大宽度 ({{ localSettings.uiPreferences.bubbleLayout.systemMaxWidthPercent }}%)",
        component: "ElSlider",
        props: {
          min: 30,
          max: 90,
          step: 5,
          "format-tooltip": (val: number) => `${val}%`,
        },
        modelPath: "uiPreferences.bubbleLayout.systemMaxWidthPercent",
        hint: "居中显示的系统/压缩消息的宽度",
        keywords: "bubble system width 系统 宽度",
        ...when(needs.bubble, needs.center),
      },
      {
        id: "bubbleToolAttachment",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label: "工具消息对齐",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.bubbleLayout.toolAttachment",
        options: [
          { label: "跟随上方消息方向 (推荐)", value: "follow-prev" },
          { label: "独立居中", value: "center" },
        ],
        hint: "跟随模式下，工具调用会自动与上方消息（助手 / 用户嫁接 / 工具链）同侧对齐；居中模式下作为旁白独立显示",
        keywords: "bubble tool align follow center 工具 对齐 跟随 居中 嫁接",
        ...when(needs.bubble),
      },
      {
        id: "bubbleBorderRadius",
        groupCollapsible: { name: "bubble", title: "对齐、宽度与圆角" },
        label:
          "气泡圆角 ({{ localSettings.uiPreferences.bubbleLayout.borderRadius }}px)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 24,
          step: 1,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.bubbleLayout.borderRadius",
        hint: "",
        keywords: "bubble border radius 气泡 圆角",
        ...when(needs.bubble),
      },
      {
        id: "showAvatar",
        groupCollapsible: { name: "avatar", title: "头像" },
        label: "显示头像",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showAvatar",
        hint: "在消息中显示用户/智能体头像。关闭后卡片模式和气泡模式都不再显示头像。",
        keywords: "ui avatar 头像 显示 隐藏",
      },
      {
        id: "bubbleAvatarPlacement",
        groupCollapsible: { name: "avatar", title: "头像" },
        label: "头像位置",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.bubbleLayout.avatarPlacement",
        options: [
          { label: "气泡内 (默认)", value: "inside" },
          { label: "气泡外 (IM 经典)", value: "outside" },
        ],
        hint: "外置头像跟随气泡排列在左右两侧，粘附和居中消息隐藏头像。",
        keywords: "bubble avatar placement 气泡 头像 位置",
        ...when(needs.bubble, needs.avatar),
      },
      {
        id: "bubbleAvatarSize",
        groupCollapsible: { name: "avatar", title: "头像" },
        label:
          "外置头像尺寸 ({{ localSettings.uiPreferences.bubbleLayout.avatarSize }}px)",
        component: "ElSlider",
        props: {
          min: 24,
          max: 56,
          step: 2,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.bubbleLayout.avatarSize",
        hint: "",
        keywords: "bubble avatar size 头像 尺寸",
        ...when(needs.bubble, needs.avatar, needs.outsideAvatar),
      },
      {
        id: "bubbleAvatarGap",
        groupCollapsible: { name: "avatar", title: "头像" },
        label:
          "头像与气泡间距 ({{ localSettings.uiPreferences.bubbleLayout.avatarGap }}px)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 20,
          step: 2,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.bubbleLayout.avatarGap",
        hint: "",
        keywords: "bubble avatar gap 头像 间距",
        ...when(needs.bubble, needs.avatar, needs.outsideAvatar),
      },
      {
        id: "showTimestamp",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示时间戳",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showTimestamp",
        hint: "在消息中显示发送时间",
        keywords: "ui time date 消息 发送时间",
      },
      {
        id: "showTokenCount",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示消息 Token 统计",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showTokenCount",
        hint: "显示消息总体的 Token 使用情况",
        keywords: "ui token usage 统计",
      },
      {
        id: "showTokenCountForBlocks",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示块级 Token 统计",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showTokenCountForBlocks",
        hint: "在代码块和工具调用标题栏显示字数和 Token 估算",
        keywords: "ui token usage block code tool 统计 块",
      },
      {
        id: "showCharCount",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示消息字数",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showCharCount",
        hint: "在消息底部显示内容字数统计",
        keywords: "ui char count word 字数 字符 统计",
      },
      {
        id: "showModelInfo",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示模型信息",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showModelInfo",
        hint: "在消息中显示使用的模型",
        keywords: "ui model name 模型",
      },
      {
        id: "showPerformanceMetrics",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示性能指标",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showPerformanceMetrics",
        hint: "在消息底部显示生成速度、首字延迟和总耗时",
        keywords: "ui performance metrics speed latency 性能 速度 延迟",
      },
      {
        id: "showMessageStatus",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "显示消息状态",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.showMessageStatus",
        hint: "显示生成中、等待、排队、错误和异常回复等消息状态",
        keywords:
          "message status chat generating waiting queued error abnormal 消息 状态 生成 等待 排队 错误 异常",
      },
      {
        id: "bubbleHeaderPlacement",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label: "头部信息位置",
        component: "ElRadioGroup",
        modelPath: "uiPreferences.bubbleLayout.headerPlacement",
        options: [
          { label: "气泡内 (默认)", value: "inside" },
          { label: "气泡外 (IM 经典)", value: "outside" },
        ],
        hint: "外置模式下，名字、模型信息、时间戳会渲染在气泡上方，气泡内只剩消息内容；仅对用户/助手消息生效，工具调用与压缩节点保持原样",
        keywords:
          "bubble header placement 头部 名字 时间 外置 IM 标头 标题 信息",
        ...when(needs.bubble),
      },
      {
        id: "bubbleHeaderGap",
        groupCollapsible: { name: "headers", title: "头部与统计" },
        label:
          "头部与气泡间距 ({{ localSettings.uiPreferences.bubbleLayout.headerGap }}px)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 16,
          step: 1,
          "format-tooltip": (val: number) => `${val}px`,
        },
        modelPath: "uiPreferences.bubbleLayout.headerGap",
        hint: "",
        keywords: "bubble header gap 头部 间距",
        ...when(needs.bubble, needs.outsideHeader),
      },
    ],
  },
  {
    title: "渲染设置",
    icon: Paintbrush,
    items: [
      {
        id: "rendererVersion",
        label: "消息渲染器",
        component: "ElSelect",
        props: {
          placeholder: "选择渲染器版本",
          style: { width: "100%" },
        },
        options: availableVersions
          .filter((v: any) => v.enabled)
          .map((v: any) => ({
            label: v.name,
            value: v.version,
            tags: v.tags,
            description: v.description,
          })),
        modelPath: "uiPreferences.rendererVersion",
        hint: "",
        keywords: "ui renderer markdown parser 渲染器 解析器",
      },
      {
        id: "throttleEnabled",
        label: "启用渲染节流",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.throttleEnabled",
        hint: "开启后，流式 AST 更新将按设定频率节流；关闭后，将随 rAF 即时更新",
        keywords: "ui renderer throttle ast 节流 性能",
      },
      {
        id: "rendererThrottleMs",
        label:
          "渲染节流 ({{ localSettings.uiPreferences.rendererThrottleMs }}ms)",
        component: "ElSlider",
        props: {
          min: 16,
          max: 512,
          step: 8,
          "format-tooltip": (val: number) => `${val}ms`,
        },
        modelPath: "uiPreferences.rendererThrottleMs",
        hint: "控制流式消息渲染的最小更新间隔，数值越小越实时，但性能开销越大",
        keywords: "ui renderer throttle ast 节流 性能",
      },
      {
        id: "smoothingEnabled",
        label: "流式平滑化",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.smoothingEnabled",
        hint: "开启后，通过对流式输出进行语义分块平滑，使打字机效果更自然，会增加性能开销",
        keywords: "ui renderer smoothing stream 平滑 流式 打字机 性能",
      },
      {
        id: "virtualListOverscan",
        label:
          "消息列表渲染 ({{ localSettings.uiPreferences.virtualListOverscan }}条)",
        component: "ElSlider",
        props: {
          min: 5,
          max: 100,
          step: 5,
          "format-tooltip": (val: number) => `${val}条`,
        },
        modelPath: "uiPreferences.virtualListOverscan",
        hint: "预渲染消息列表可视区域外的消息数量，数值越大滚动越平滑，但内存占用越高。如果遇到长消息导致滚动条抖动，可适当增大此值。",
        keywords: "ui virtual list overscan 虚拟 消息 列表 预渲染 滚动 性能",
      },
      {
        id: "safetyGuardEnabled",
        label: "渲染安全护栏",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.safetyGuardEnabled",
        hint: "开启后将启用多项性能和安全限制（如节点数上限、解析超时检测等），遇到正常内容被误伤时可以关闭此选项",
        keywords: "ui renderer safety guard guardrails 渲染 安全 护栏 限制",
      },
      {
        id: "vcpFuzzyModeEnabled",
        label: "VCP 围栏模糊模式",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.vcpFuzzyModeEnabled",
        hint: "开启后，渲染器会尝试恢复唯一且结构可验证的 VCP ESCAPE 错误闭合，并显示围栏错误提示；不会放宽工具执行解析。",
        keywords: "ui renderer vcp fuzzy fence 围栏 模糊 容错 修复",
      },
      {
        id: "enableEnterAnimation",
        label: "节点进入动画",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.enableEnterAnimation",
        hint: "为基础消息节点启用入场动画，同时控制流式文字特效。",
        keywords: "ui animation effect 动画 特效",
      },
      {
        id: "streamEffect",
        label: "流式文字特效",
        component: "ElSelect",
        options: STREAM_EFFECT_OPTIONS.map(({ label, value }) => ({
          label,
          value,
        })),
        modelPath: "uiPreferences.streamEffect",
        hint: "为新增文字选择图形、粒子或晕染效果，跟随系统的减少动态效果偏好。",
        ...when(needs.animation),
        keywords: "ui streaming animation particles 流式 动画 粒子 星屑 字幕",
      },
      {
        id: "defaultRenderHtml",
        label: "自动渲染 HTML",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.defaultRenderHtml",
        hint: "检测到 HTML 代码块时自动开启预览模式",
        keywords: "ui html render preview 预览 渲染",
      },
      {
        id: "defaultCodeBlockExpanded",
        label: "代码块默认展开",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.defaultCodeBlockExpanded",
        hint: "开启后，消息中的代码块将默认处于展开状态",
        keywords: "ui code block expand 展开 代码块",
      },
      {
        id: "seamlessMode",
        label: "HTML 预览无边框模式",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.seamlessMode",
        hint: "开启后， HTML 预览将移除外框和头部，直接嵌入消息流中",
        keywords: "ui html seamless preview 无缝 预览",
      },
      {
        id: "enableCdnLocalizer",
        label: "CDN 资源本地化",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.enableCdnLocalizer",
        hint: "开启后，HTML 预览将自动拦截常用 CDN 资源并重定向到本地库，解决离线渲染问题",
        keywords: "ui html cdn localizer 资源 本地化 离线",
      },
      {
        id: "allowExternalScripts",
        label: "允许 HTML 外部资源",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.allowExternalScripts",
        hint: "允许 HTML 预览加载外部 CDN 脚本和样式。关闭后将应用严格的 CSP 策略以增强安全性。",
        keywords: "ui html external script cdn csp 安全 脚本 外部",
      },
      {
        id: "allowDangerousHtml",
        label: "允许危险 HTML 标签",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.allowDangerousHtml",
        hint: "允许渲染黑名单中的 HTML 标签（如 script, iframe, form 等）。开启后可能存在安全风险，请仅在信任 AI 输出的情况下使用。",
        keywords: "ui html dangerous blacklist script iframe 安全 黑名单",
      },
      {
        id: "enableHtmlFreezer",
        label: "HTML 预览冻结",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "uiPreferences.enableHtmlFreezer",
        hint: "启用后，将自动冻结非最新的 HTML 预览容器，显著降低连续生成单页应用时的 CPU 和内存开销",
        keywords: "ui html freezer performance freeze 冻结 性能 优化",
      },
      {
        id: "htmlFreezerKeepAliveCount",
        label:
          "消息保持活动数 ({{ localSettings.uiPreferences.htmlFreezerKeepAliveCount }}条)",
        component: "ElSlider",
        props: {
          min: 1,
          max: 20,
          step: 1,
          "format-tooltip": (val: number) => `${val}条消息`,
        },
        modelPath: "uiPreferences.htmlFreezerKeepAliveCount",
        hint: "设置保持 HTML 预览活跃的最近消息数量。例如设为 5，则最近 5 条消息的 HTML 预览保持活跃，更早的消息将被冻结以节省性能",
        keywords: "ui html freezer count keepalive 保持 数量 冻结 消息",
        ...when(needs.freezer),
      },
      {
        id: "globalMediaVolume",
        label:
          "媒体主音量 ({{ localSettings.uiPreferences.globalMediaVolume }}%)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 100,
          step: 1,
          "format-tooltip": (val: number) => `${val}%`,
        },
        modelPath: "uiPreferences.globalMediaVolume",
        hint: "控制聊天消息中嵌入音频（如 BGM）的全局最大音量",
        keywords: "ui media audio volume 音量 媒体 音乐",
      },
    ],
  },
  {
    title: "会话管理",
    icon: MessageSquareMore,
    items: [
      {
        id: "searchResultLimit",
        label:
          "会话搜索最大结果 ({{ localSettings.uiPreferences.searchResultLimit }}条)",
        component: "ElSlider",
        props: {
          min: 50,
          max: 1000,
          step: 50,
          "format-tooltip": (val: number) => `${val}条`,
        },
        modelPath: "uiPreferences.searchResultLimit",
        hint: "搜索会话时返回的最大结果数量，超过此数量的结果将被截断",
        keywords: "search limit result 搜索 最大 结果 数量",
      },
      {
        id: "confirmBeforeDeleteMessage",
        label: "删除消息确认",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "messageManagement.confirmBeforeDeleteMessage",
        hint: "删除单条消息前显示确认对话框",
        keywords: "delete message 删除 消息 确认",
      },
      {
        id: "confirmBeforeDeleteSession",
        label: "删除会话确认",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "messageManagement.confirmBeforeDeleteSession",
        hint: "删除整个会话前显示确认对话框",
        keywords: "delete session 删除 会话 确认",
      },
      {
        id: "confirmBeforeClearAll",
        label: "清空所有确认",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "messageManagement.confirmBeforeClearAll",
        hint: "清空所有会话前显示确认对话框",
        keywords: "clear all 清空 确认",
      },
    ],
  },
  {
    title: "快捷键",
    icon: Keyboard,
    items: [
      {
        id: "send",
        label: "发送消息",
        component: "ElRadioGroup",
        modelPath: "shortcuts.send",
        options: [
          { label: "Ctrl/Cmd + Enter", value: "ctrl+enter" },
          { label: "Enter", value: "enter" },
        ],
        hint: "换行键将自动设置为 {{ localSettings.shortcuts.send === 'ctrl+enter' ? 'Enter' : 'Shift + Enter' }}",
        keywords: "shortcut keybinding 发送 快捷键",
      },
      {
        id: "undo",
        label: "撤销操作",
        component: "ElRadioGroup",
        modelPath: "shortcuts.undo",
        options: [
          { label: "Ctrl/Cmd + Z", value: "ctrl+z" },
          { label: "Alt + Z", value: "alt+z" },
          { label: "Ctrl/Cmd + U", value: "ctrl+u" },
          { label: "Alt + Backspace", value: "alt+backspace" },
          { label: "无", value: "none" },
        ],
        hint: "在高级关系图中撤销上一步操作。",
        keywords: "shortcut keybinding graph undo aoe 快捷键 关系图 撤销",
      },
      {
        id: "redo",
        label: "重做操作",
        component: "ElRadioGroup",
        modelPath: "shortcuts.redo",
        options: [
          { label: "Ctrl/Cmd + Shift + Z", value: "ctrl+shift+z" },
          { label: "Ctrl/Cmd + Y", value: "ctrl+y" },
          { label: "Alt + Shift + Z", value: "alt+shift+z" },
          { label: "Ctrl/Cmd + Shift + Y", value: "ctrl+shift+y" },
          { label: "Alt + Shift + Backspace", value: "alt+shift+backspace" },
          { label: "无", value: "none" },
        ],
        hint: "在高级关系图中重做已撤销的操作。",
        keywords: "shortcut keybinding graph redo aoe 快捷键 关系图 重做",
      },
      {
        id: "dragSubtree",
        label: "拖拽子树修饰键",
        component: "ElRadioGroup",
        modelPath: "graphViewShortcuts.dragSubtree",
        options: [
          { label: "Alt", value: "alt" },
          { label: "Shift", value: "shift" },
          { label: "Ctrl/Cmd", value: "ctrl" },
          { label: "无", value: "none" },
        ],
        hint: "在高级关系图中，按住此键拖拽节点可移动整个子树。",
        keywords: "shortcut keybinding graph drag aoe 快捷键 关系图 拖拽 子树",
      },
      {
        id: "graftSubtree",
        label: "嫁接子树修饰键",
        component: "ElRadioGroup",
        modelPath: "graphViewShortcuts.graftSubtree",
        options: [
          { label: "Alt", value: "alt" },
          { label: "Shift", value: "shift" },
          { label: "Ctrl/Cmd", value: "ctrl" },
          { label: "无", value: "none" },
        ],
        hint: "在高级关系图中，按住此键进行连线可嫁接整个子树。",
        keywords: "shortcut keybinding graph graft aoe 快捷键 关系图 嫁接 子树",
      },
    ],
  },
  {
    title: "话题命名",
    icon: PenTool,
    items: [
      {
        id: "enabled",
        label: "自动生成话题标题",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "topicNaming.enabled",
        hint: "对话达到设定轮数后自动生成标题，随时可在会话菜单中手动生成",
        keywords: "topic naming title 话题 命名",
      },
      {
        id: "modelIdentifier",
        label: "命名模型",
        component: LlmModelSelector,
        modelPath: "topicNaming.modelIdentifier",
        props: {
          capabilities: { embedding: false, rerank: false },
        },
        hint: "用于生成会话标题的 LLM 模型。留空则使用全局默认模型。可按需关闭命名请求的思考，以避免短输出被推理过程挤占。",
        keywords: "topic naming model 话题 命名 模型",

        defaultValue: "",
      },
      {
        id: "prompt",
        label: "命名提示词",
        component: "PromptEditor",
        props: {
          rows: 4,
          placeholder: "输入用于生成标题的提示词",
          defaultValue: DEFAULT_SETTINGS.topicNaming.prompt,
        },
        modelPath: "topicNaming.prompt",
        hint: "使用 <code>{context}</code> 占位符来指定对话内容的位置。<br />例如：<code>请为以下对话生成标题：\\n\\n{context}</code><br />如不使用占位符，对话内容将自动追加到提示词末尾。",
        keywords: "topic naming prompt 话题 命名 提示词",
      },
      {
        id: "temperature",
        label: "温度 ({{ localSettings.topicNaming.temperature }})",
        component: "SliderWithInput",
        props: { min: 0, max: 2, step: 0.1, "show-tooltip": true },
        modelPath: "topicNaming.temperature",
        hint: "",
        keywords: "topic naming temperature 话题 命名 温度",
      },
      {
        id: "maxTokens",
        label: "请求输出上限",
        component: "SliderWithInput",
        props: (settings) => ({
          min: 1,
          max: getModelOutputTokenInputMax(
            settings.topicNaming.modelIdentifier
          ),
          step: 1,
        }),
        modelPath: "topicNaming.maxTokens",
        hint: "命名请求的输出预算，默认 4096 tokens。标题在提取后统一裁剪到 50 个字符；思考额外预留由下方设置控制。",
        keywords: "topic naming max tokens 话题 命名 token",
      },
      {
        id: "thinkingTokenReserve",
        label:
          "思考额外预留 ({{ localSettings.topicNaming.thinkingTokenReserve }})",
        component: "SliderWithInput",
        props: { min: 0, max: 16384, step: 256 },
        modelPath: "topicNaming.thinkingTokenReserve",
        hint: "思考模型的 reasoning tokens 也会计入 max_tokens。建议至少预留 4096；关闭思考时首次按输出上限请求，失败重试时增加预留空间。",
        keywords:
          "topic naming thinking reasoning reserve tokens 话题 命名 思考 推理 预留",
      },
      {
        id: "disableThinking",
        label: "命名时关闭思考",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "topicNaming.disableThinking",
        hint: "开启后，命名请求会在渠道和模型支持时显式关闭思考，避免短标题输出被推理过程占满。",
        keywords:
          "topic naming disable thinking reasoning 话题 命名 关闭 思考 推理",
      },
      {
        id: "autoTriggerThreshold",
        label: "自动触发阈值",
        component: "SliderWithInput",
        props: { min: 1, max: 10, step: 1 },
        modelPath: "topicNaming.autoTriggerThreshold",
        hint: "当前分支中，用户发言与 AI 完整回复达到此轮数时自动生成标题，开场预设消息跳过计数",
        keywords: "topic naming trigger threshold 话题 命名 自动",
        ...when(needs.topic),
      },
      {
        id: "contextMessageCount",
        label: "上下文消息数",
        component: "SliderWithInput",
        props: { min: 2, max: 20, step: 2 },
        modelPath: "topicNaming.contextMessageCount",
        hint: "生成标题时引用的最近消息数量",
        keywords: "topic naming context message 话题 命名 上下文",
      },
    ],
  },
  {
    title: "翻译助手",
    icon: Languages,
    items: [
      {
        id: "translationEnabled",
        label: "启用翻译功能",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "translation.enabled",
        hint: "开启后，可在消息菜单和输入框中使用翻译功能",
        keywords: "translation enable 翻译 启用",
      },
      {
        id: "transModel",
        label: "翻译模型",
        component: LlmModelSelector,
        modelPath: "translation.modelIdentifier",
        props: {
          capabilities: { embedding: false, rerank: false },
        },
        hint: "用于执行翻译任务的 LLM 模型。留空则使用全局默认模型。",
        keywords: "translation model 翻译 模型",
        ...when(needs.translate),
        defaultValue: "",
      },
      {
        id: "transTargetLangList",
        label: "常用语言列表",
        component: "ElSelect",
        props: {
          multiple: true,
          filterable: true,
          allowCreate: true,
          defaultFirstOption: true,
          placeholder: "输入语言并回车添加",
        },
        modelPath: "translation.targetLangList",
        hint: "设置常用的翻译目标语言列表",
        keywords: "translation languages list 翻译 语言列表",
        ...when(needs.translate),
      },
      {
        id: "transMessageTargetLang",
        label: "消息目标语言",
        component: "ElSelect",
        props: {
          placeholder: "选择消息默认目标语言",
        },
        modelPath: "translation.messageTargetLang",
        hint: "翻译接收到的消息时默认使用的目标语言（通常是母语）",
        keywords: "translation target language message 翻译 目标语言 消息",
        ...when(needs.translate),
        options: (settings) =>
          settings.translation.targetLangList.map((lang) => ({
            label: lang,
            value: lang,
          })),
      },
      {
        id: "transInputTargetLang",
        label: "输入目标语言",
        component: "ElSelect",
        props: {
          placeholder: "选择输入框默认目标语言",
        },
        modelPath: "translation.inputTargetLang",
        hint: "翻译输入框内容时默认使用的目标语言（通常是外语）",
        keywords: "translation target language input 翻译 目标语言 输入",
        ...when(needs.translate),
        options: (settings) =>
          settings.translation.targetLangList.map((lang) => ({
            label: lang,
            value: lang,
          })),
      },
      {
        id: "transPrompt",
        label: "翻译提示词",
        component: "PromptEditor",
        props: {
          rows: 4,
          placeholder: "输入翻译提示词",
          defaultValue: DEFAULT_SETTINGS.translation.prompt,
        },
        modelPath: "translation.prompt",
        hint: "使用 <code>{text}</code> 代表原文，<code>{targetLang}</code> 代表目标语言，<code>{thinkTags}</code> 代表需要保护的思考块标签（XML 标签本身保持不变，标签内的内容会被翻译）。<br />例如：<code>Translate to {targetLang}:\\n\\n{text}</code>",
        keywords: "translation prompt 翻译 提示词",
        ...when(needs.translate),
      },
      {
        id: "transTemperature",
        label: "温度 ({{ localSettings.translation.temperature }})",
        component: "SliderWithInput",
        props: { min: 0, max: 2, step: 0.1, "show-tooltip": true },
        modelPath: "translation.temperature",
        hint: "较低的温度会产生更确定性的翻译结果",
        keywords: "translation temperature 翻译 温度",
        ...when(needs.translate),
      },
      {
        id: "transMaxTokens",
        label: "输出上限",
        component: "SliderWithInput",
        props: (settings) => ({
          min: 0,
          max: getModelOutputTokenInputMax(
            settings.translation.modelIdentifier
          ),
          step: 1,
        }),
        modelPath: "translation.maxTokens",
        hint: "翻译结果的最大 token 数",
        keywords: "translation max tokens 翻译 上限",
        ...when(needs.translate),
      },
    ],
  },
  {
    title: "附件转写",
    icon: FileText,
    items: [
      // 1. 基础服务配置
      {
        id: "transEnabled",
        label: "启用转写功能",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.enabled",
        hint: "开启后，可对图片/音频/PDF附件进行转写，提取文本内容",
        keywords: "transcription enable 启用 转写 pdf",
      },
      {
        id: "transModel",
        label: "兜底转写模型",
        component: LlmModelSelector,
        props: {
          capabilities: {
            vision: true,
            audio: true,
            embedding: false,
            rerank: false,
          },
        },
        modelPath: "transcription.modelIdentifier",
        hint: "当具体分类（如图片、视频）未配置独立模型时，将使用此模型作为保底",
        keywords: "transcription model 转写 模型 兜底",
        ...when(needs.transcribe),
        defaultValue: "",
      },
      {
        id: "transEnableRepetitionDetection",
        label: "启用复读处理",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.enableRepetitionDetection",
        hint: "自动检测并处理模型输出中的循环复读现象",
        keywords: "transcription repetition loop 复读 循环",
        ...when(needs.transcribe),
      },
      {
        id: "transRepetitionConsecutiveThreshold",
        label:
          "连续重复阈值 ({{ localSettings.transcription.repetitionConfig.consecutiveThreshold }}次)",
        component: "SliderWithInput",
        props: { min: 2, max: 20, step: 1 },
        modelPath: "transcription.repetitionConfig.consecutiveThreshold",
        hint: "同一行或同一句话连续出现的次数超过此值将视为复读（群聊截图等真实复读内容建议调大）",
        keywords:
          "transcription repetition threshold consecutive 复读 阈值 连续",
        ...when(needs.transcribe, needs.repetition),
      },
      {
        id: "transRepetitionGlobalThreshold",
        label:
          "全局片段阈值 ({{ localSettings.transcription.repetitionConfig.globalThreshold }}次)",
        component: "SliderWithInput",
        props: { min: 2, max: 50, step: 1 },
        modelPath: "transcription.repetitionConfig.globalThreshold",
        hint: "文本中任意片段出现的总次数超过此值将视为复读（群聊截图等真实复读内容建议调大）",
        keywords: "transcription repetition threshold global 复读 阈值 全局",
        ...when(needs.transcribe, needs.repetition),
      },
      {
        id: "transRepetitionWhitelist",
        label: "复读白名单",
        component: "ElSelect",
        props: {
          multiple: true,
          filterable: true,
          allowCreate: true,
          defaultFirstOption: true,
          placeholder: "输入不触发检测的片段并回车",
        },
        modelPath: "transcription.repetitionConfig.whitelist",
        hint: "包含这些片段的内容将不会被判定为复读（常用于固定格式的转写）",
        keywords: "transcription repetition whitelist 复读 白名单",
        ...when(needs.transcribe, needs.repetition),
      },
      {
        id: "transStrategy",
        label: "转写触发策略",
        component: "ElSelect",
        modelPath: "transcription.strategy",
        options: [
          {
            label: "智能判断 (Smart)",
            value: "smart",
            description:
              "根据当前模型能力判断：模型支持该附件类型则直接发送，不支持则自动转写",
          },
          {
            label: "总是转写 (Always)",
            value: "always",
            description: "无论模型是否支持，都强制转写所有支持的附件",
          },
        ],
        hint: "控制何时触发附件转写功能",
        keywords: "transcription strategy 策略 触发",
        ...when(needs.transcribe),
      },
      {
        id: "transForceAfter",
        label:
          "强制转写阈值 ({{ localSettings.transcription.forceTranscriptionAfter }}条)",
        component: "SliderWithInput",
        props: {
          min: 0,
          max: 50,
          step: 1,
          "format-tooltip": (val: number) =>
            val > 0 ? `倒数${val}条后` : "不启用",
        },
        modelPath: "transcription.forceTranscriptionAfter",
        hint: "在智能模式下，强制转写早于最新 N 条消息的附件。0 表示不启用。",
        keywords: "transcription force smart 强制 智能",
        ...when(needs.transcribe, needs.smart),
      },
      {
        id: "transSmartPrioritizeTranscription",
        label: "智能模式优先使用转写",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.smartPrioritizeTranscription",
        hint: "在智能模式下，若附件已有转写结果，是否优先发送转写文本（而非原文件）。关闭后，若模型原生支持该模态，将优先发送原文件。",
        keywords: "transcription smart prioritize transcription 智能 优先 转写",
        ...when(needs.transcribe, needs.smart),
      },
      {
        id: "transAutoStartOnImport",
        label: "导入时自动开始",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.autoStartOnImport",
        hint: "附件导入时，根据上述策略自动开始转写任务（利用编辑时间后台处理）",
        keywords: "transcription auto import 自动 导入",
        ...when(needs.transcribe),
      },
      {
        id: "transAutoInsertPlaceholder",
        label: "自动插入资产占位符",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.autoInsertPlaceholder",
        hint: "导入附件时自动在输入内容插入【file::...】占位符，转写将优先注入占位位置。",
        keywords: "transcription placeholder asset 占位符 资产 自动 插入",
        ...when(needs.transcribe),
      },
      // 2. 性能与并发控制
      {
        id: "transMaxConcurrentTasks",
        label:
          "最大并发任务数 ({{ localSettings.transcription.maxConcurrentTasks }})",
        component: "ElSlider",
        props: {
          min: 1,
          max: 15,
          step: 1,
          "format-tooltip": (val: number) => `${val}个`,
        },
        modelPath: "transcription.maxConcurrentTasks",
        hint: "同时进行的转写任务数量，建议不要设置过高以免影响性能",
        keywords: "transcription concurrent task 并发 任务",
        ...when(needs.transcribe),
        groupCollapsible: {
          name: "concurrencyConfig",
          title: "并发与性能控制",
        },
      },
      {
        id: "transExecutionDelay",
        label:
          "任务执行延迟 ({{ localSettings.transcription.executionDelay }}ms)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 10000,
          step: 100,
          "format-tooltip": (val: number) => `${val}ms`,
        },
        modelPath: "transcription.executionDelay",
        hint: "每个任务开始前的等待时间，用于控制请求频率，避免触发 API 速率限制 (429 错误)",
        keywords: "transcription delay rate limit 延迟 速率",
        ...when(needs.transcribe),
        groupCollapsible: {
          name: "concurrencyConfig",
          title: "并发与性能控制",
        },
      },
      {
        id: "transMaxRetries",
        label: "最大重试次数 ({{ localSettings.transcription.maxRetries }})",
        component: "ElSlider",
        props: {
          min: 0,
          max: 5,
          step: 1,
          "format-tooltip": (val: number) => `${val}次`,
        },
        modelPath: "transcription.maxRetries",
        hint: "转写失败时的自动重试次数",
        keywords: "transcription retry 重试",
        ...when(needs.transcribe),
        groupCollapsible: {
          name: "concurrencyConfig",
          title: "并发与性能控制",
        },
      },
      {
        id: "transTimeout",
        label: "任务等待超时 ({{ localSettings.transcription.timeout }}秒)",
        component: "SliderWithInput",
        props: {
          min: 30,
          max: 600,
          step: 1,
          "format-tooltip": (val: number) => `${val}秒`,
        },
        modelPath: "transcription.timeout",
        hint: "转写任务的最大等待时间。在“等待发送”模式下，超时将直接发送原始附件；在“先发送”模式下，超时将停止后台等待并标记为超时。",
        keywords: "transcription timeout 超时",
        ...when(needs.transcribe),
        groupCollapsible: {
          name: "concurrencyConfig",
          title: "并发与性能控制",
        },
      },

      // 3. 图片转写配置
      {
        id: "transImageMode",
        label: "图片转写模式",
        component: "ElRadioGroup",
        props: { type: "button" },
        options: [
          { label: "视觉大模型 (VLM)", value: "vlm" },
          { label: "纯文字提取 (OCR)", value: "ocr" },
        ],
        modelPath: "transcription.image.mode",
        hint: "VLM 适合图片理解和描述；OCR 适合截图、代码、文档扫描等纯文字提取场景。",
        keywords: "transcription image mode vlm ocr 图片 转写 模式",
        ...when(needs.transcribe),
        defaultValue: DEFAULT_SETTINGS.transcription.image.mode,
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageOcrEngineType",
        label: "OCR 引擎",
        component: "ElSelect",
        props: { placeholder: "选择 OCR 引擎" },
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
        modelPath: "transcription.image.ocrEngineType",
        hint: "OCR 模式会复用智能 OCR 的对应引擎配置。",
        keywords: "transcription image ocr engine 图片 引擎",
        ...when(needs.transcribe, needs.imageOcr),
        defaultValue: DEFAULT_SETTINGS.transcription.image.ocrEngineType,
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageOcrPluginExtension",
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
        modelPath: "transcription.image.ocrPluginExtensionId",
        hint: "指定聊天转写使用的 OCR 插件扩展；留空则使用智能 OCR 中配置的插件引擎。",
        keywords: "transcription image ocr plugin extension 插件 扩展",
        ...when(needs.transcribe, needs.imageOcr, needs.imagePlugin),
        defaultValue: DEFAULT_SETTINGS.transcription.image.ocrPluginExtensionId,
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageOcrPluginModelProfile",
        label: "插件模型 Profile",
        component: "ElSelect",
        props: {
          placeholder: "跟随插件默认模型",
          clearable: true,
        },
        options: (settings) =>
          (getSelectedOcrExtension(settings)?.modelProfiles ?? []).map(
            (profile) => ({
              label: profile.name,
              value: profile.id,
            })
          ),
        modelPath: "transcription.image.ocrPluginModelProfile",
        hint: "选择插件暴露的模型档位；留空则使用插件默认值。",
        keywords: "transcription image ocr plugin model profile 插件 模型",
        ...when(
          needs.transcribe,
          needs.imageOcr,
          needs.imagePlugin,
          needs.imageExtension,
          needs.imageProfiles
        ),
        defaultValue:
          DEFAULT_SETTINGS.transcription.image.ocrPluginModelProfile,
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageOcrPluginLanguage",
        label: "插件识别语言",
        component: "ElSelect",
        props: {
          placeholder: "跟随插件默认语言",
          clearable: true,
        },
        options: (settings) =>
          (getSelectedOcrExtension(settings)?.languages ?? []).map(
            (language) => ({
              label: language.name,
              value: language.id,
            })
          ),
        modelPath: "transcription.image.ocrPluginLanguage",
        hint: "选择插件暴露的识别语言；留空则使用插件默认值。",
        keywords: "transcription image ocr plugin language 插件 语言",
        ...when(
          needs.transcribe,
          needs.imageOcr,
          needs.imagePlugin,
          needs.imageExtension,
          needs.imageLanguages
        ),
        defaultValue: DEFAULT_SETTINGS.transcription.image.ocrPluginLanguage,
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageOcrBatchSize",
        label:
          "OCR 分批大小 ({{ localSettings.transcription.image.ocrBatchSize }}切片/批)",
        component: "SliderWithInput",
        props: { min: 1, max: 10, step: 1 },
        modelPath: "transcription.image.ocrBatchSize",
        defaultValue: DEFAULT_SETTINGS.transcription.image.ocrBatchSize,
        hint: "控制每次提交给 OCR 引擎的图片切片数。较小的值可以避免本地引擎过载和内存溢出，并能更及时地响应取消操作。",
        keywords: "transcription image ocr batch size 分批 大小 切片数",
        ...when(needs.transcribe, needs.imageOcr),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageModel",
        label: "图片转写模型",
        component: LlmModelSelector,
        props: {
          capabilities: { vision: true, embedding: false, rerank: false },
        },
        modelPath: "transcription.image.modelIdentifier",
        hint: "专门用于图片转写的模型。留空则使用上述兜底模型。",
        keywords: "transcription image model 图片 转写 模型",
        ...when(needs.transcribe, needs.imageVlm),
        defaultValue: "",
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImagePrompt",
        label: "图片 Prompt",
        component: "PromptEditor",
        props: {
          rows: 6,
          placeholder: "输入图片转写提示词",
          defaultValue: DEFAULT_SETTINGS.transcription.image.customPrompt,
        },
        modelPath: "transcription.image.customPrompt",
        hint: "用于指导模型如何转写图片内容。<br />支持占位符：<code>{filename}</code> - 附件的原始文件名。",
        keywords: "transcription image prompt 图片 提示词 filename 文件名",
        ...when(needs.transcribe, needs.imageVlm),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageTemperature",
        label: "图片温度 ({{ localSettings.transcription.image.temperature }})",
        component: "SliderWithInput",
        props: { min: 0, max: 2, step: 0.1, "show-tooltip": true },
        modelPath: "transcription.image.temperature",
        hint: "较低的温度会产生更确定性的转写结果",
        keywords: "transcription image temperature 图片 转写 温度",
        ...when(needs.transcribe, needs.imageVlm),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transImageMaxTokens",
        label: "图片输出上限",
        component: "SliderWithInput",
        props: (settings) => ({
          min: 0,
          max: getModelOutputTokenInputMax(
            settings.transcription.image.modelIdentifier ||
              settings.transcription.modelIdentifier
          ),
          step: 1,
        }),
        modelPath: "transcription.image.maxTokens",
        hint: "图片转写结果的最大 token 数",
        keywords: "transcription image max tokens 图片 转写 上限",
        ...when(needs.transcribe, needs.imageVlm),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transEnableSlicer",
        label: "图片智能切图",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.enableImageSlicer",
        hint: "开启后，对于长图将自动检测空白区域进行切分，提高识别准确率",
        keywords: "transcription slicer 图片 切图 智能",
        ...when(needs.transcribe),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transSlicerAspectRatio",
        label:
          "切图长宽比阈值 ({{ localSettings.transcription.imageSlicerConfig.aspectRatioThreshold }}:1)",
        component: "SliderWithInput",
        props: { min: 1, max: 10, step: 0.5 },
        modelPath: "transcription.imageSlicerConfig.aspectRatioThreshold",
        hint: "图片的长宽比超过此值时才会触发智能切图",
        keywords: "transcription slicer aspect ratio 长宽比",
        ...when(needs.transcribe, needs.slicer),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },
      {
        id: "transSlicerMinCutHeight",
        label:
          "最小切片高度 ({{ localSettings.transcription.imageSlicerConfig.minCutHeight }}px)",
        component: "SliderWithInput",
        props: { min: 100, max: 2000, step: 20 },
        modelPath: "transcription.imageSlicerConfig.minCutHeight",
        hint: "控制切片的最小高度。设置较大的值可以防止切图太碎，保持上下文连贯。建议 400-800px。",
        keywords: "transcription slicer min height 切片 高度",
        ...when(needs.transcribe, needs.slicer),
        groupCollapsible: { name: "imageConfig", title: "图片转写配置" },
      },

      // 4. 音频转写配置
      {
        id: "transAudioModel",
        label: "音频转写模型",
        component: LlmModelSelector,
        props: {
          capabilities: { audio: true, embedding: false, rerank: false },
        },
        modelPath: "transcription.audio.modelIdentifier",
        hint: "专门用于音频转写的模型。留空则使用上述兜底模型。",
        keywords: "transcription audio model 音频 转写 模型",
        ...when(needs.transcribe),
        defaultValue: "",
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },
      {
        id: "transAudioPrompt",
        label: "音频 Prompt",
        component: "PromptEditor",
        props: {
          rows: 6,
          placeholder: "输入音频转写提示词",
          defaultValue: DEFAULT_SETTINGS.transcription.audio.customPrompt,
        },
        modelPath: "transcription.audio.customPrompt",
        hint: "用于指导模型如何转写音频内容。<br />支持占位符：<code>{filename}</code> - 附件的原始文件名。",
        keywords: "transcription audio prompt 音频 提示词 filename 文件名",
        ...when(needs.transcribe),
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },
      {
        id: "transAudioTemperature",
        label: "音频温度 ({{ localSettings.transcription.audio.temperature }})",
        component: "SliderWithInput",
        props: { min: 0, max: 2, step: 0.1, "show-tooltip": true },
        modelPath: "transcription.audio.temperature",
        hint: "较低的温度会产生更确定性的转写结果",
        keywords: "transcription audio temperature 音频 转写 温度",
        ...when(needs.transcribe),
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },
      {
        id: "transAudioMaxTokens",
        label: "音频输出上限",
        component: "SliderWithInput",
        props: (settings) => ({
          min: 0,
          max: getModelOutputTokenInputMax(
            settings.transcription.audio.modelIdentifier ||
              settings.transcription.modelIdentifier
          ),
          step: 1,
        }),
        modelPath: "transcription.audio.maxTokens",
        hint: "音频转写结果的最大 token 数",
        keywords: "transcription audio max tokens 音频 转写 上限",
        ...when(needs.transcribe),
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },
      {
        id: "transAudioEnableCompression",
        label: "启用音频压缩",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.audio.enableCompression",
        hint: "开启后，当音频体积超过限制时，将尝试自动压缩以减少上传体积（需配置 FFmpeg）。",
        keywords: "transcription audio compression 压缩",
        ...when(needs.transcribe),
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },
      {
        id: "transAudioMaxDirectSize",
        label:
          "音频体积限制 ({{ localSettings.transcription.audio.maxDirectSizeMB }}MB)",
        component: "SliderWithInput",
        props: { min: 1, max: 50, step: 1 },
        modelPath: "transcription.audio.maxDirectSizeMB",
        hint: "音频体积限制，超过将尝试压缩。",
        keywords: "transcription audio size 体积 限制",
        ...when(needs.transcribe, needs.audioCompression),
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },
      {
        id: "transAudioBitrate",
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
        modelPath: "transcription.audio.bitrate",
        hint: "压缩后的音频比特率。较低的比特率可以显著减小体积，但会损失音质。",
        keywords: "transcription audio bitrate 比特率",
        ...when(needs.transcribe, needs.audioCompression),
        groupCollapsible: { name: "audioConfig", title: "音频转写配置" },
      },

      // 5. 视频转写配置
      {
        id: "transVideoModel",
        label: "视频转写模型",
        component: LlmModelSelector,
        props: {
          capabilities: { video: true, embedding: false, rerank: false },
        },
        modelPath: "transcription.video.modelIdentifier",
        hint: "专门用于视频转写的模型。留空则使用上述兜底模型。",
        keywords: "transcription video model 视频 转写 模型",
        ...when(needs.transcribe),
        defaultValue: "",
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoPrompt",
        label: "视频 Prompt",
        component: "PromptEditor",
        props: {
          rows: 6,
          placeholder: "输入视频转写提示词",
          defaultValue: DEFAULT_SETTINGS.transcription.video.customPrompt,
        },
        modelPath: "transcription.video.customPrompt",
        hint: "用于指导模型如何转写视频内容。<br />支持占位符：<code>{filename}</code> - 附件的原始文件名。",
        keywords: "transcription video prompt 视频 提示词 filename 文件名",
        ...when(needs.transcribe),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoTemperature",
        label: "视频温度 ({{ localSettings.transcription.video.temperature }})",
        component: "SliderWithInput",
        props: { min: 0, max: 2, step: 0.1, "show-tooltip": true },
        modelPath: "transcription.video.temperature",
        hint: "较低的温度会产生更确定性的转写结果",
        keywords: "transcription video temperature 视频 转写 温度",
        ...when(needs.transcribe),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoMaxTokens",
        label: "视频输出上限",
        component: "SliderWithInput",
        props: (settings) => ({
          min: 0,
          max: getModelOutputTokenInputMax(
            settings.transcription.video.modelIdentifier ||
              settings.transcription.modelIdentifier
          ),
          step: 1,
        }),
        modelPath: "transcription.video.maxTokens",
        hint: "视频转写结果的最大 token 数",
        keywords: "transcription video max tokens 视频 转写 上限",
        ...when(needs.transcribe),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoEnableCompression",
        label: "启用视频压缩",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.video.enableCompression",
        hint: "开启后，当视频体积超过限制时，将尝试自动调整码率以满足体积要求（需配置 FFmpeg）。",
        keywords: "transcription video compression enable 启用 压缩",
        ...when(needs.transcribe),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transFFmpegPath",
        label: "FFmpeg 路径",
        component: "FileSelector",
        modelPath: "transcription.ffmpegPath",
        hint: "留空将跟随全局运行环境中的 FFmpeg 路径；填写后仅覆盖聊天转写。",
        keywords: "transcription ffmpeg path video 视频 路径",
        ...when(needs.transcribe, needs.avCompression),
        defaultValue: "",
        action: "selectFFmpegPath",
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoMaxDirectSize",
        label:
          "视频体积限制 ({{ localSettings.transcription.video.maxDirectSizeMB }}MB)",
        component: "SliderWithInput",
        props: {
          min: 1,
          max: 100,
          step: 1,
          "format-tooltip": (val: number) => `${val}MB`,
        },
        modelPath: "transcription.video.maxDirectSizeMB",
        hint: "视频的体积阈值。小于此大小直接上传；启用压缩后，超过此大小将尝试压缩至此体积以内。<br /><span style='color: var(--el-color-warning)'>注意：Base64 编码会使上传体积增加约 33%，建议设置略低于 API 的实际限制。</span>",
        keywords: "transcription video size limit 视频 大小 阈值 限制",
        ...when(needs.transcribe, needs.videoCompression),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoMaxFps",
        label:
          "视频帧率限制 ({{ localSettings.transcription.video.maxFps }} FPS)",
        component: "SliderWithInput",
        props: {
          min: 1,
          max: 60,
          step: 1,
          "format-tooltip": (val: number) => `${val} FPS`,
        },
        modelPath: "transcription.video.maxFps",
        hint: "限制视频的最大帧率。较低的帧率（如 5 FPS）可显著减小体积且通常不影响 AI 理解。",
        keywords: "transcription video fps frame rate 视频 帧率",
        ...when(needs.transcribe, needs.videoCompression),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoMaxResolution",
        label:
          "视频尺寸限制 ({{ localSettings.transcription.video.maxResolution }}p)",
        component: "SliderWithInput",
        props: {
          min: 360,
          max: 2160,
          step: 120,
          "format-tooltip": (val: number) => `${val}p`,
        },
        modelPath: "transcription.video.maxResolution",
        hint: "限制视频的最大短边尺寸（如 720p）。超过此尺寸的视频将被等比缩放。",
        keywords: "transcription video resolution size 视频 分辨率 尺寸",
        ...when(needs.transcribe, needs.videoCompression),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoEnableGpu",
        label: "启用 GPU 加速",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.video.enableGpu",
        hint: "使用 NVIDIA GPU (h264_nvenc) 加速压缩，需硬件支持。",
        keywords: "transcription video gpu hardware acceleration 硬件加速",
        ...when(needs.transcribe, needs.videoCompression),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },
      {
        id: "transVideoAutoAdjustResolution",
        label: "自动调整分辨率",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "transcription.video.autoAdjustResolution",
        hint: "当目标体积过小时，自动降低分辨率以保持画质清晰度。",
        keywords: "transcription video auto resolution 自动 分辨率",
        ...when(needs.transcribe, needs.videoCompression),
        groupCollapsible: { name: "videoConfig", title: "视频转写配置" },
      },

      // 6. 文档转写配置
      {
        id: "transDocumentMode",
        label: "文档转写模式",
        component: "ElRadioGroup",
        props: { type: "button" },
        options: [
          { label: "智能解析 (LLM)", value: "llm" },
          { label: "纯文字提取 (OCR)", value: "ocr" },
        ],
        modelPath: "transcription.document.mode",
        hint: "LLM 模式适合文档理解、总结和结构化提取；OCR 模式适合扫描版 PDF、双栏排版或大体积文档的纯文字提取。",
        keywords: "transcription document mode llm ocr 文档 转写 模式",
        ...when(needs.transcribe),
        defaultValue: DEFAULT_SETTINGS.transcription.document.mode,
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentOcrEngineType",
        label: "OCR 引擎",
        component: "ElSelect",
        props: { placeholder: "选择 OCR 引擎" },
        options: [
          {
            label: "跟随图片转写配置",
            value: "default",
            description: "使用图片转写中配置的 OCR 引擎与参数。",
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
        modelPath: "transcription.document.ocrEngineType",
        hint: "OCR 模式会复用智能 OCR 的对应引擎配置。",
        keywords: "transcription document ocr engine 文档 引擎",
        ...when(needs.transcribe, needs.docOcr),
        defaultValue: DEFAULT_SETTINGS.transcription.document.ocrEngineType,
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentOcrPluginExtension",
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
        modelPath: "transcription.document.ocrPluginExtensionId",
        hint: "指定聊天转写使用的 OCR 插件扩展；留空则使用智能 OCR 中配置的插件引擎。",
        keywords: "transcription document ocr plugin extension 插件 扩展",
        ...when(needs.transcribe, needs.docOcr, needs.docPlugin),
        defaultValue:
          DEFAULT_SETTINGS.transcription.document.ocrPluginExtensionId,
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentOcrPluginModelProfile",
        label: "插件模型 Profile",
        component: "ElSelect",
        props: {
          placeholder: "跟随插件默认模型",
          clearable: true,
        },
        options: (settings) =>
          (getSelectedDocumentOcrExtension(settings)?.modelProfiles ?? []).map(
            (profile) => ({
              label: profile.name,
              value: profile.id,
            })
          ),
        modelPath: "transcription.document.ocrPluginModelProfile",
        hint: "选择插件暴露的模型档位；留空则使用插件默认值。",
        keywords: "transcription document ocr plugin model profile 插件 模型",
        ...when(
          needs.transcribe,
          needs.docOcr,
          needs.docPlugin,
          needs.docExtension,
          needs.docProfiles
        ),
        defaultValue:
          DEFAULT_SETTINGS.transcription.document.ocrPluginModelProfile,
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentOcrPluginLanguage",
        label: "插件识别语言",
        component: "ElSelect",
        props: {
          placeholder: "跟随插件默认语言",
          clearable: true,
        },
        options: (settings) =>
          (getSelectedDocumentOcrExtension(settings)?.languages ?? []).map(
            (language) => ({
              label: language.name,
              value: language.id,
            })
          ),
        modelPath: "transcription.document.ocrPluginLanguage",
        hint: "选择插件暴露的识别语言；留空则使用插件默认值。",
        keywords: "transcription document ocr plugin language 插件 语言",
        ...when(
          needs.transcribe,
          needs.docOcr,
          needs.docPlugin,
          needs.docExtension,
          needs.docLanguages
        ),
        defaultValue: DEFAULT_SETTINGS.transcription.document.ocrPluginLanguage,
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentOcrBatchSize",
        label:
          "OCR 分批大小 ({{ localSettings.transcription.document.ocrBatchSize }}页/批)",
        component: "SliderWithInput",
        props: { min: 1, max: 10, step: 1 },
        modelPath: "transcription.document.ocrBatchSize",
        defaultValue: DEFAULT_SETTINGS.transcription.document.ocrBatchSize,
        hint: "控制每次提交给 OCR 引擎的图片页数。较小的值可以避免本地引擎过载和内存溢出，并能更及时地响应取消操作。",
        keywords: "transcription document ocr batch size 分批 大小 页数",
        ...when(needs.transcribe, needs.docOcr),
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentModel",
        label: "文档转写模型",
        component: LlmModelSelector,
        props: {
          capabilities: { document: true, embedding: false, rerank: false },
        },
        modelPath: "transcription.document.modelIdentifier",
        hint: "专门用于文档（PDF/Word等）转写的模型。留空则使用上述兜底模型。",
        keywords: "transcription document model 文档 转写 模型",
        ...when(needs.transcribe, needs.docVlm),
        defaultValue: "",
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentPrompt",
        label: "文档 Prompt",
        component: "PromptEditor",
        props: {
          rows: 6,
          placeholder: "输入文档转写提示词",
          defaultValue: DEFAULT_SETTINGS.transcription.document.customPrompt,
        },
        modelPath: "transcription.document.customPrompt",
        hint: "用于指导模型如何解析和转录文档内容。<br />支持占位符：<code>{filename}</code> - 附件的原始文件名。",
        keywords: "transcription document prompt 文档 提示词 filename 文件名",
        ...when(needs.transcribe, needs.docVlm),
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentTemperature",
        label:
          "文档温度 ({{ localSettings.transcription.document.temperature }})",
        component: "SliderWithInput",
        props: { min: 0, max: 2, step: 0.1, "show-tooltip": true },
        modelPath: "transcription.document.temperature",
        hint: "较低的温度会产生更确定性的转写结果",
        keywords: "transcription document temperature 文档 转写 温度",
        ...when(needs.transcribe, needs.docVlm),
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
      {
        id: "transDocumentMaxTokens",
        label: "文档输出上限",
        component: "SliderWithInput",
        props: (settings) => ({
          min: 0,
          max: getModelOutputTokenInputMax(
            settings.transcription.document.modelIdentifier ||
              settings.transcription.modelIdentifier
          ),
          step: 1,
        }),
        modelPath: "transcription.document.maxTokens",
        hint: "文档转写结果的最大 token 数",
        keywords: "transcription document max tokens 文档 转写 上限",
        ...when(needs.transcribe, needs.docVlm),
        groupCollapsible: { name: "documentConfig", title: "文档转写配置" },
      },
    ],
  },
  {
    title: "文本处理",
    icon: Regex,
    items: [
      {
        id: "convertHtmlToMd",
        label: "HTML 转 MD",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "contextOptimization.convertHtmlToMd",
        hint: "开启后，较旧的历史消息如果包含 HTML 标签，将被自动转换为 Markdown 以节约 Token。建议在处理包含大量 HTML 的 Web 搜索结果时开启。",
        keywords: "optimization html markdown token 优化 转换",
      },
      {
        id: "htmlToMdLastMessages",
        label:
          "转换阈值 ({{ localSettings.contextOptimization.htmlToMdLastMessages }}条)",
        component: "ElSlider",
        props: {
          min: 0,
          max: 50,
          step: 1,
          "format-tooltip": (val: number) =>
            val > 0 ? `倒数${val}条后转换` : "全部转换",
        },
        modelPath: "contextOptimization.htmlToMdLastMessages",
        hint: "设置保持原始 HTML 的最近消息数量。例如设为 5，则最近 5 条消息保持原样，更早的消息如果包含 HTML 将被转换。设为 0 则转换所有包含 HTML 的历史消息。",
        keywords: "optimization html markdown threshold 优化 转换 阈值",
        ...when(needs.convert),
      },
      {
        id: "regexBindingMode",
        label: "正则规则绑定模式",
        component: "ElRadioGroup",
        modelPath: "regexConfig.bindingMode",
        options: [
          { label: "跟随消息配置", value: "message" },
          { label: "使用当前会话配置", value: "session" },
        ],
        hint: "控制正则规则使用哪套配置：<br/>• <strong>跟随消息配置</strong>：每条消息使用其生成时的 Agent/User 配置（消息绑定）<br/>• <strong>使用当前会话配置</strong>：所有消息使用当前会话的 Agent/User 配置（会话绑定）",
        keywords: "regex binding mode 绑定 模式 消息 会话",
        layout: "block",
      },
      {
        id: "regexConfig",
        label: "全局文本替换",
        component: ChatRegexEditor,
        props: {
          "editor-height": "500px",
        },
        modelPath: "regexConfig",
        hint: "配置全局生效的文本替换规则（支持正则），可用于清洗消息内容或增强角色扮演体验。这些规则将应用于所有会话。",
        keywords: "regex replace rule pattern 正则 替换 规则",
        collapsible: {
          title: "点击展开编辑规则",
          name: "regexOptions",
          style: { minHeight: "400px" },
          defaultValue: [],
        },
      },
    ],
  },
  {
    title: "思绪设置",
    icon: RecallIcon,
    items: [
      {
        id: "kbEmbeddingModelInfo",
        label: "当前 Embedding 模型",
        component: KbEmbeddingInfo,
        modelPath: "",
        hint: "",
        keywords: "recall knowledge base embedding model 思绪 知识库 向量 模型",
      },
    ],
  },
  {
    title: "世界书",
    icon: WorldbookIcon,
    items: [
      {
        id: "globalWorldbookIds",
        label: "全局关联世界书",
        component: WorldbookSelector,
        modelPath: "worldbookIds",
        hint: "在这里选择的世界书将全局生效，应用于所有会话和所有角色。",
        keywords: "global worldbook ids 全局 世界书 关联",
        layout: "block",
      },
      {
        id: "worldbookDisableRecursion",
        label: "禁用递归扫描",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "worldbook.disableRecursion",
        hint: "开启后，世界书条目内容将不再触发进一步的递归匹配",
        keywords: "worldbook recursion disable 世界书 递归 禁用",
      },
      {
        id: "worldbookDefaultScanDepth",
        label:
          "默认扫描深度 ({{ localSettings.worldbook.defaultScanDepth }}条)",
        component: "ElSlider",
        props: { min: 0, max: 100, step: 1 },
        modelPath: "worldbook.defaultScanDepth",
        hint: "默认回溯多少条历史消息进行关键词匹配。智能体设置中可单独覆盖此值。",
        keywords: "worldbook scan depth 世界书 扫描 深度",
      },
      {
        id: "worldbookManager",
        label: "世界书库管理",
        component: WorldbookManager,
        modelPath: "", // 内部管理自己的状态
        hint: "管理已导入的世界书（Lorebook/World Info）。在这里可以导入 SillyTavern 格式的 JSON 文件。",
        keywords: "worldbook lorebook world info 世界书 设定 导入",
      },
    ],
  },
  {
    title: "快捷操作",
    icon: Zap,
    items: [
      {
        id: "globalQuickActionSetIds",
        label: "全局关联快捷操作",
        component: QuickActionSelector,
        modelPath: "quickActionSetIds",
        hint: "在这里选择的快捷操作组将全局生效，出现在所有会话的工具栏中。",
        keywords: "global quick action ids 全局 快捷操作 关联",
        layout: "block",
      },
      {
        id: "quickActionManager",
        label: "快捷操作库管理",
        component: QuickActionFullManager,
        modelPath: "", // 内部管理自己的状态
        hint: "管理自定义的快捷操作组。你可以创建宏、包装器或一键发送的常用指令。",
        keywords: "quick action manager 快捷操作 管理 宏",
      },
    ],
  },
  {
    title: "样式设置",
    icon: Palette,
    items: [
      {
        id: "markdownStyle",
        label: "全局消息样式",
        component: MarkdownStyleEditor,
        props: {
          followPageScroll: true,
        },
        modelPath: "uiPreferences.markdownStyle",
        defaultValue: {},
        hint: "切换主题后仍沿用这里的设置。只想调整当前预设时，请到聊天外观中编辑「正文排版」。",
        keywords: "ui markdown style css 样式 正文排版 标题 字重 引用 代码块 表格",
      },
    ],
  },
  {
    title: "上下文管道",
    icon: Network,
    items: [
      {
        id: "pipelineConfig",
        label: "上下文管道配置",
        component: PipelineConfig,
        modelPath: "", // This component manages its own state via Pinia
        hint: "管理用于构建请求上下文的处理器系列。",
        keywords: "context pipeline processor 上下文 管道 处理器",
        collapsible: {
          title: "点击展开配置上下文管道",
          name: "pipelineConfig",
          style: { minHeight: "300px" },
          useLoading: true,
        },
      },
    ],
  },
  {
    title: "续写设置",
    icon: TextCursorInput,
    items: [
      {
        id: "continuationMode",
        label: "续写方式",
        component: "ElRadioGroup",
        modelPath: "continuation.mode",
        options: [
          { label: "自动选择", value: "auto" },
          { label: "始终使用提示词", value: "prompt" },
        ],
        hint: "自动选择会优先使用模型支持的原生前缀续写，其余情况使用提示词接续。网关兼容性或接缝效果欠佳时，可改用提示词。适用于助手消息续写。",
        keywords: "continuation prefix prefill 续写 接力 前缀 提示词",
      },
      {
        id: "continuationThinking",
        label: "DeepSeek 思考模式",
        component: "ElRadioGroup",
        modelPath: "continuation.deepseekThinking",
        options: [
          { label: "跟随模型", value: "inherit" },
          { label: "开启", value: "enabled" },
          { label: "关闭", value: "disabled" },
        ],
        hint: "仅覆盖本次 DeepSeek 正文续写的思考开关，原生续写与提示词续写均适用。其他模型沿用自身参数；思考开关的支持情况由上游服务决定。",
        keywords: "continuation deepseek thinking 续写 接力 思考 推理",
      },
      {
        id: "continuationPrompt",
        label: "续写提示词",
        component: "PromptEditor",
        modelPath: "continuation.prompt",
        props: {
          rows: 5,
          placeholder: "输入续写指令",
          defaultValue: DEFAULT_SETTINGS.continuation.prompt,
        },
        hint: "用于提示词续写。系统会在指令末尾自动附上原文末尾片段，供模型定位接续位置。建议保留从断点追加、补完未结束结构、仅输出新增正文的要求。清空后使用默认指令。",
        keywords: "continuation prompt 续写 接力 提示词 指令 定位",
      },
      {
        id: "continuationTailLength",
        label: "末尾定位长度",
        component: "ElInputNumber",
        modelPath: "continuation.tailLength",
        props: { min: 100, max: 16000, step: 100 },
        hint: "提示词续写额外引用的原文末尾长度，默认 1200。完整原文仍按上下文流程发送，较长的定位片段会增加输入用量。",
        keywords: "continuation tail anchor 续写 末尾 定位 长度",
      },
      {
        id: "continuationDeduplicate",
        label: "去除开头重复内容",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "continuation.deduplicate",
        hint: "自动移除回复开头完整复述的原文或较长的精确重叠，保留短词、空白和代码符号。关闭后按模型返回的正文原样追加。",
        keywords: "continuation overlap deduplicate 续写 去重 重复 接缝",
      },
    ],
  },
  {
    title: "开发者选项",
    icon: TerminalSquare,
    items: [
      {
        id: "debugModeEnabled",
        label: "启用调试模式",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "developer.debugModeEnabled",
        hint: "启用后，将在高级关系图等区域显示用于调试的额外按钮和信息。",
        keywords: "developer debug 开发者 调试",
      },
      {
        id: "forceNativeResize",
        label: "强制允许原生缩放",
        layout: "inline",
        component: "ElSwitch",
        modelPath: "developer.forceNativeResize",
        hint: "即便组件声明了禁用原生缩放（如输入框），开启此项后依然可以从窗口边缘调整尺寸，方便调试。",
        keywords: "developer debug native resize 开发者 调试 缩放 窗口",
      },
    ],
  },
];
