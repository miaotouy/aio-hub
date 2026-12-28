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
  RendererVersion,
  type RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";
import type { TranscriptionConfig as BaseTranscriptionConfig } from "@/shared/transcription/types";
import type { ChatRegexConfig } from "../chat-regex";
import type { ToolDisplayPreferences } from "../tool-display";

/**
 * 聊天场景下的转写配置
 */
export interface ChatTranscriptionConfig extends BaseTranscriptionConfig {
  /** 是否启用转写功能 */
  enabled: boolean;
  /** 转写触发策略 */
  strategy: "smart" | "always";
  /** 在智能模式下，超过N条历史消息后强制转写 */
  forceTranscriptionAfter: number;
  /** 是否自动插入资产占位符 */
  autoInsertPlaceholder: boolean;
  /** 在智能模式下，若已有转写结果，是否优先使用转写内容（而非原文件） */
  smartPrioritizeTranscription: boolean;
}

/**
 * 翻译配置接口
 */
export interface TranslationConfig {
  /** 是否启用翻译功能 */
  enabled: boolean;
  /** 使用的模型标识符（格式: profileId:modelId） */
  modelIdentifier: string;
  /** 消息默认目标语言 */
  messageTargetLang: string;
  /** 输入框默认目标语言 */
  inputTargetLang: string;
  /** 常用目标语言列表 */
  targetLangList: string[];
  /** 翻译提示词 */
  prompt: string;
  /** 温度参数 */
  temperature: number;
  /** 输出上限（token） */
  maxTokens: number;
}

/**
 * 气泡布局配置（IM 风格 / 卡片风格切换）
 */
export interface BubbleLayoutConfig {
  /**
   * 布局模式
   * - card  : 卡片模式（默认，全宽左对齐，保持现有行为）
   * - bubble: 气泡模式（IM 风格，按角色对齐并限制宽度）
   */
  mode: "card" | "bubble";
  /** 连续消息共享身份头和组尾统计。 */
  continuous: boolean;
  /** 用户消息对齐方向 (仅 bubble 模式) */
  userAlign: "left" | "right";
  /** 助手消息对齐方向 (仅 bubble 模式) */
  assistantAlign: "left" | "right";
  /** 系统/压缩消息对齐方向 (居中作为旁白，或靠左) */
  systemAlign: "center" | "left";
  /** 气泡最大宽度百分比 (40-100)，相对消息列表容器 */
  maxWidthPercent: number;
  /** 气泡最大绝对宽度 (px)，作为百分比的上限 */
  maxWidthPx: number;
  /** 系统/压缩消息最大宽度百分比 (居中时使用) */
  systemMaxWidthPercent: number;
  /**
   * 工具消息对齐策略
   * - follow-prev : 跟随上一条消息的对齐方向（独立气泡，与上方消息同侧）
   * - center      : 独立居中显示（旁白式）
   */
  toolAttachment: "follow-prev" | "center";
  /**
   * 头像位置 (仅气泡模式生效，且需要 uiPreferences.showAvatar 为 true)
   * - inside  : 头像在气泡内部 (沿用 MessageHeader 行为)
   * - outside : 头像在气泡外部，独立于气泡左右两侧 (IM 经典)
   *
   * 是否显示头像由 uiPreferences.showAvatar 全局控制
   */
  avatarPlacement: "inside" | "outside";
  /** 外置头像尺寸 (px) */
  avatarSize: number;
  /** 外置头像与气泡的水平间距 (px) */
  avatarGap: number;
  /**
   * 消息头部 (名字/模型信息/时间戳) 位置
   * - inside  : 头部在气泡内部 (默认)
   * - outside : 头部外置到气泡上方 (IM 经典：名字 + 时间在气泡上面，气泡内只有内容)
   *
   * 仅对 user / assistant 普通消息生效；tool / compression 保留各自装饰条
   */
  headerPlacement: "inside" | "outside";
  /** 外置 header 与气泡的垂直间距 (px) */
  headerGap: number;
  /** 气泡圆角 (px) */
  borderRadius: number;
}

/**
 * 侧栏立绘：图片按分组和标识绑定，尺寸、位移及渐隐以百分比保存。
 */
export type PortraitState = "idle" | "thinking" | "tool" | "reply" | "error";
export type PortraitComposition = Pick<
  SidebarPortraitSettings,
  "x" | "y" | "align" | "vertical" | "scale" | "opacity" | "fade"
>;
export interface SidebarPortraitSettings {
  compositions?: Partial<
    Record<Exclude<PortraitState, "idle">, PortraitComposition>
  >;
  images: Partial<Record<PortraitState, string>>;
  order: "top" | "bottom";
  height: number;
  align: "left" | "center" | "right";
  vertical: "top" | "center" | "bottom";
  scale: number;
  x: number;
  y: number;
  opacity: number;
  fade: number;
}
export interface ChatSettings {
  /** 消息正文续写偏好 */
  continuation: import("@/llm-apis/continuation").ContinuationSettings;
  /** UI 偏好设置 */
  uiPreferences: {
    titleBarActions: boolean;
    chatAppearance?: import("../appearance").AppearanceBook;
    /** 旧构图由外观编辑器按角色读取，首次编辑后写入角色方案。 */
    sidebarPortraits: Record<string, SidebarPortraitSettings>;
    contextUsageDisplay: "number" | "ring";
    simplifyContextUsage: boolean;
    /** 输入区操作位置、顺序与快捷操作展示 */
    inputToolbar: import("./input-toolbar").InputToolbarLayout;
    /** 消息悬停工具栏的常驻操作与展开状态 */
    messageToolbar: import("./message-toolbar").MessageToolbarLayout;
    /** 是否启用流式输出 */
    isStreaming: boolean;
    /** 是否将 VCP 上游流式回复按模型生成与工具结果拆分为消息节点 */
    splitVcpResponses: boolean;
    /** 是否将拆分的 VCP 历史在发送到 VCP 文本渠道时合并回单条 assistant */
    mergeVcpHistory: boolean;
    /** 是否显示消息时间戳 */
    showTimestamp: boolean;
    /** 是否显示 Token 统计 */
    showTokenCount: boolean;
    /** 是否显示块级元素的 Token 计数（代码块、工具调用） */
    showTokenCountForBlocks: boolean;
    /** 是否显示消息字数统计 */
    showCharCount: boolean;
    /** 是否显示头像（卡片模式和气泡模式都生效） */
    showAvatar: boolean;
    /** 是否显示模型信息 */
    showModelInfo: boolean;
    /** 是否显示性能指标 */
    showPerformanceMetrics: boolean;
    /** 是否显示消息生命周期状态 */
    showMessageStatus: boolean;
    /** 是否显示模型选择器 */
    showModelSelector: boolean;
    /** 是否自动滚动到最新消息 */
    autoScroll: boolean;
    /** 自动滚动是否使用平滑效果 */
    smoothAutoScroll: boolean;
    /** 触底吸附距离阈值 (px) */
    autoScrollThreshold: number;
    /** 消息字体大小 (px) */
    fontSize: number;
    /** 消息行高 */
    lineHeight: number;
    /** 消息字间距 (px) */
    letterSpacing: number;
    /** 是否显示消息导航器 */
    showMessageNavigator: boolean;
    /** 紧凑布局中每条提问预览的字符上限 */
    navigatorPreviewLength: number;
    /** 消息渲染器版本 */
    rendererVersion: RendererVersion;
    /** 头部背景不透明度 */
    headerBackgroundOpacity: number;
    /** 头部背景模糊强度 (px) */
    headerBlurIntensity: number;
    /** 搜索最大结果数量 */
    searchResultLimit: number;
    /** 切换会话时自动切换智能体 */
    autoSwitchAgentOnSessionChange: boolean;
    /** 是否默认渲染 HTML 代码块 */
    defaultRenderHtml: boolean;
    /** 是否开启 HTML 预览无边框模式 */
    seamlessMode: boolean;
    /** 代码块是否默认展开 */
    defaultCodeBlockExpanded: boolean;
    /** 工具调用详情、独立记录卡片和失败的展示偏好 */
    toolDisplay?: ToolDisplayPreferences;
    /** 旧版工具调用折叠偏好，仅用于迁移 */
    defaultToolCallCollapsed?: boolean;
    /** 连续紧凑布局下，回复完成后是否自动收起整轮过程 */
    autoCollapseTurnProcess: boolean;
    /** 全局 Markdown 样式 */
    markdownStyle?: RichTextRendererStyleOptions;
    /** 是否启用内容宽度限制 */
    enableContentWidthLimit: boolean;
    /** 内容最大宽度 (px) */
    contentMaxWidth: number;
    /** 正文图片的兜底宽度上限 (px)，0 表示随消息宽度。 */
    messageImageMaxWidth: number;
    /** 渲染器更新节流时间 (ms) */
    rendererThrottleMs: number;
    /** 是否启用流式平滑化 */
    smoothingEnabled: boolean;
    /** 是否启用 AST 更新节流 */
    throttleEnabled: boolean;
    /** 是否启用节点进入动画 */
    enableEnterAnimation: boolean;
    /** 流式文字装饰特效 */
    streamEffect: import("@/shared/rich-text/stream-effects").StreamEffect;
    /** 分离模式下是否显示壁纸 */
    showWallpaperInDetachedMode: boolean;
    /** 是否允许组件分离（显示分离手柄） */
    enableDetachableHandle: boolean;
    /** 虚拟列表预渲染数量 */
    virtualListOverscan: number;
    /** 是否启用 CDN 资源本地化 */
    enableCdnLocalizer: boolean;
    /** 是否允许加载外部资源（如 CDN 脚本、样式） */
    allowExternalScripts: boolean;
    /** 是否允许渲染危险的 HTML 标签（如 script, iframe 等） */
    allowDangerousHtml: boolean;
    /** 是否启用 HTML 预览冻结功能（冻结旧消息的 HTML 预览以节省性能） */
    enableHtmlFreezer: boolean;
    /** 保持 HTML 预览活跃的最近消息数量（基于消息深度） */
    htmlFreezerKeepAliveCount: number;
    /** 是否启用渲染安全护栏 */
    safetyGuardEnabled: boolean;
    /** 是否启用仅显示侧的 VCP 围栏模糊恢复 */
    vcpFuzzyModeEnabled: boolean;
    /** 全局媒体音量 (0-100) */
    globalMediaVolume: number;
    /** 气泡布局配置 */
    bubbleLayout: BubbleLayoutConfig;
    /** 是否在队列完成后自动触发生成，默认 true */
    autoTriggerGenerationAfterQueue: boolean;
    /** 工具审批是否在指定时间后自动拒绝；关闭时一直等待人工处理 */
    toolApprovalTimeoutEnabled: boolean;
    /** 工具审批超时秒数，范围 5 秒至 24 小时 */
    toolApprovalTimeoutSeconds: number;
    /** 队列回复模式：'combined' 合并回复，'chained' 链式独立回复，默认 'combined' */
    queueReplyMode: "combined" | "chained";
    /** 输入框使用原生 textarea（规避 Chromium 149+ IME 回归 Bug） */
    useNativeTextarea: boolean;
  };
  /** 模型偏好设置 */
  modelPreferences: {
    /** 默认 LLM 模型（用于新建会话兜底） */
    defaultModel: string;
  };
  /** 翻译设置 */
  translation: TranslationConfig;
  /** 转写设置 */
  transcription: ChatTranscriptionConfig;
  /** 消息管理设置 */
  messageManagement: {
    /** 是否在删除消息前确认 */
    confirmBeforeDeleteMessage: boolean;
    /** 是否在删除会话前确认 */
    confirmBeforeDeleteSession: boolean;
    /** 是否在清空所有会话前确认 */
    confirmBeforeClearAll: boolean;
  };
  /** 快捷键设置 */
  shortcuts: {
    /** 发送消息快捷键 */
    send: "ctrl+enter" | "enter";
    /** 换行快捷键（与发送互补） */
    newLine: "enter" | "shift+enter";
    /** 撤销操作 */
    undo: string;
    /** 重做操作 */
    redo: string;
  };
  /** 关系图快捷键设置 */
  graphViewShortcuts: {
    /** 拖拽整个子树的修饰键 */
    dragSubtree: "shift" | "alt" | "ctrl" | "none";
    /** 嫁接整个子树的修饰键 */
    graftSubtree: "shift" | "alt" | "ctrl" | "none";
  };
  /** 关系图视图设置 */
  graphView: {
    /** 是否显示背景网格 */
    showBackground: boolean;
    /** 是否显示小地图 */
    showMiniMap: boolean;
    /** 是否显示控制器 */
    showControls: boolean;
    /** 是否显示信息面板 (HUD) */
    showHud: boolean;
    /** 默认布局模式 */
    defaultLayoutMode: "tree" | "physics" | "static";
    /** 控制栏是否展开 */
    isControlsExpanded: boolean;
    /** 节点视觉密度 */
    nodeDensity: "comfortable" | "compact";
    /** 消息内选项的呈现位置 */
    messageActions: "inline" | "floating";
    /** 无分叉同身份消息与工具过程成组 */
    compactGrouping: boolean;
  };
  /** 上下文优化设置 */
  contextOptimization: {
    /** 是否启用 HTML 转 Markdown */
    convertHtmlToMd: boolean;
    /** 倒数第几条消息开始转换 */
    htmlToMdLastMessages: number;
  };
  /** 话题命名设置 */
  topicNaming: {
    /** 是否自动生成话题标题；手动生成始终可用 */
    enabled: boolean;
    /** 使用的模型标识符（格式: profileId:modelId） */
    modelIdentifier: string;
    /** 命名提示词 */
    prompt: string;
    /** 温度参数 */
    temperature: number;
    /** 命名请求输出预算（token）；标题长度在提取后单独限制 */
    maxTokens: number;
    /** 思考模型在 max_tokens 中额外预留的推理空间 */
    thinkingTokenReserve: number;
    /** 是否在话题命名时关闭模型思考 */
    disableThinking: boolean;
    /** 自动触发的完整用户-AI 对话轮数阈值（跳过开场预设） */
    autoTriggerThreshold: number;
    /** 命名时携带的上下文消息数量 */
    contextMessageCount: number;
  };
  /** 请求设置 */
  requestSettings: {
    /** 发送长图时沿空白横带切分，切片逐张应用图片压缩。 */
    longImageSlicing: {
      enabled: boolean;
      aspectRatioThreshold: number;
      minCutHeight: number;
    };
    /** 为无有效文本的媒体附件用户消息补充占位文本，仅影响请求；沿用原图片配置键 */
    imageOnlyMessagePlaceholder: boolean;
    /** 请求超时时间（毫秒） */
    timeout: number;
    /** 最大重试次数 */
    maxRetries: number;
    /** Retry missing replies after completed tools, including reasoning-only output. */
    toolReplyAutoRetry?: boolean;
    /** 重试间隔（毫秒） */
    retryInterval: number;
    /** 重试模式：固定间隔或指数退避 */
    retryMode: "fixed" | "exponential";
    /** 自动重试状态码号段白名单（逗号分隔的区间或单值，2xx/504/524 始终排除） */
    retryStatusCodes: string;
    /** 是否启用生成中的增量保存（防止崩溃/刷新丢失） */
    enableIncrementalSave: boolean;
    /** 增量保存间隔（毫秒） */
    incrementalSaveInterval: number;
  };
  /** 开发者设置 */
  developer: {
    /** 是否启用调试模式 */
    debugModeEnabled: boolean;
    /** 是否强制允许原生窗口缩放（即便组件声明了禁用） */
    forceNativeResize: boolean;
  };
  /** 全局正则管道配置 */
  regexConfig: ChatRegexConfig;
  /** 插件配置存储 */
  plugins: Record<string, any>;
  /** 全局关联的世界书 ID 列表 */
  worldbookIds: string[];
  /** 全局关联的快捷操作组 ID 列表 */
  quickActionSetIds: string[];
  /** 世界书全局设置 */
  worldbook: {
    /** 是否禁用递归扫描 */
    disableRecursion: boolean;
    /** 默认扫描深度 */
    defaultScanDepth: number;
  };
}
