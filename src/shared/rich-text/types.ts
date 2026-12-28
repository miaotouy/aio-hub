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

import type { Ref, VNode } from "vue";
import type { ToolDisplayContext } from "../chat/tool-display";

/**
 * 富文本渲染引擎 - 核心类型定义
 *
 * 基于架构文档的设计，实现 AST 节点和 Patch 指令系统
 */

// ============ AST 节点相关类型 ============

/**
 * 节点元数据
 * range 仅用于调试和窗口计算，不参与寻址
 */
export interface NodeMeta {
  range: { start: number; end: number };
  status?: "stable" | "pending";
}

/**
 * 基础 AST 节点接口
 */
export interface BaseAstNode {
  id: string; // 稳定ID，使用单调计数器生成
  type: string; // 节点类型标识
  children?: AstNode[]; // 子节点
  meta: NodeMeta; // 元数据
  /** 性能优化：快速指纹，用于 Diff 算法跳过无效比较 */
  _fp?: string;
}

/**
 * 纯文本节点（内联）
 */
export interface TextNode extends BaseAstNode {
  type: "text";
  props: {
    content: string;
  };
  children?: never;
}

/**
 * 粗体节点（内联）
 */
export interface StrongNode extends BaseAstNode {
  type: "strong";
  props: Record<string, never>;
  children: AstNode[];
}

/**
 * 斜体节点（内联）
 */
export interface EmNode extends BaseAstNode {
  type: "em";
  props: Record<string, never>;
  children: AstNode[];
}

/**
 * 删除线节点（内联）
 */
export interface StrikethroughNode extends BaseAstNode {
  type: "strikethrough";
  props: Record<string, never>;
  children: AstNode[];
}

/**
 * 引号节点（内联）
 * 用于包裹被引号括起来的内容，如 "Hello" 或 “你好”
 */
export interface QuoteNode extends BaseAstNode {
  type: "quote";
  props: {
    startMarker: string;
    endMarker: string;
  };
  children: AstNode[];
}

/**
 * 段落节点
 */
export interface ParagraphNode extends BaseAstNode {
  type: "paragraph";
  props: Record<string, never>;
  children: AstNode[]; // 包含内联元素
}

/**
 * 标题节点
 */
export interface HeadingNode extends BaseAstNode {
  type: "heading";
  props: {
    level: number; // 1-6
  };
  children: AstNode[]; // 包含内联元素
}

/**
 * 代码块节点
 */
export interface CodeBlockNode extends BaseAstNode {
  type: "code_block";
  props: {
    language?: string;
    content: string;
    /** 代码块是否已闭合（流式传输中可能未闭合） */
    closed?: boolean;
  };
  children?: never;
}

/**
 * Mermaid 图表节点
 */
export interface MermaidNode extends BaseAstNode {
  type: "mermaid";
  props: {
    content: string;
  };
  children?: never;
}

/**
 * LLM 思考节点（块级）
 * 用于包裹 LLM 的 Chain of Thought（CoT）推理过程
 */
export interface LlmThinkNode extends BaseAstNode {
  type: "llm_think";
  props: {
    rawTagName: string; // 原始标签名，如 'think', 'guguthink'
    ruleId: string; // 命中的规则标识
    displayName: string; // 用于 UI 显示的名称
    collapsedByDefault: boolean; // 是否默认折叠
    rawContent?: string; // 原始文本内容，用于查看未渲染的内容
    isThinking?: boolean; // 是否正在思考中（用于显示动画效果）
  };
  children: AstNode[]; // 内部可以包含任何 AST 节点
}

/**
 * 行内代码节点
 */
export interface InlineCodeNode extends BaseAstNode {
  type: "inline_code";
  props: {
    content: string;
  };
  children?: never;
}

/**
 * 列表节点
 */
export interface ListNode extends BaseAstNode {
  type: "list";
  props: {
    ordered: boolean; // 是否为有序列表
    start?: number; // 起始序号（有序列表）
  };
  children: AstNode[]; // 列表项
}

/**
 * 列表项节点
 */
export interface ListItemNode extends BaseAstNode {
  type: "list_item";
  props: Record<string, never>;
  children: AstNode[];
}

/**
 * 链接节点（内联）
 */
export interface LinkNode extends BaseAstNode {
  type: "link";
  props: {
    href: string;
    title?: string;
  };
  children: AstNode[]; // 链接文本
}

/**
 * 图片节点
 */
export interface ImageNode extends BaseAstNode {
  type: "image";
  props: {
    src: string;
    alt?: string;
    title?: string;
  };
  children?: never;
}

/**
 * 视频节点
 */
export interface VideoNode extends BaseAstNode {
  type: "video";
  props: {
    src: string;
    title?: string;
    poster?: string;
    autoplay?: boolean;
    loop?: boolean;
    muted?: boolean;
    controls?: boolean;
  };
  children?: never;
}

/**
 * 音频节点
 */
export interface AudioNode extends BaseAstNode {
  type: "audio";
  props: {
    src: string;
    title?: string;
    artist?: string;
    poster?: string;
    autoplay?: boolean;
    loop?: boolean;
    muted?: boolean;
    controls?: boolean;
  };
  children?: never;
}

/**
 * 引用块节点
 */
export interface BlockquoteNode extends BaseAstNode {
  type: "blockquote";
  props: Record<string, never>;
  children: AstNode[];
}

/**
 * Alert 警告块节点 (GitHub 风格)
 * > [!NOTE]
 * > content
 */
export interface AlertNode extends BaseAstNode {
  type: "alert";
  props: {
    alertType: "note" | "tip" | "important" | "warning" | "caution";
  };
  children: AstNode[];
}

/**
 * 水平线节点
 */
export interface HrNode extends BaseAstNode {
  type: "hr";
  props: Record<string, never>;
  children?: never;
}

/**
 * 硬换行节点 (GFM style)
 */
export interface HardBreakNode extends BaseAstNode {
  type: "hard_break";
  props: Record<string, never>;
  children?: never;
}

/**
 * HTML 块级节点
 * 用于渲染 HTML 块级标签（如 <div>, <p>, <section> 等）
 */
export interface HtmlBlockNode extends BaseAstNode {
  type: "html_block";
  props: {
    content: string; // 原始 HTML 内容
  };
  children?: never;
}

/**
 * HTML 内联节点
 * 用于渲染 HTML 内联标签（如 <span>, <b>, <i> 等）
 */
export interface HtmlInlineNode extends BaseAstNode {
  type: "html_inline";
  props: {
    content: string; // 原始 HTML 内容
  };
  children?: never;
}
/**
 * 通用 HTML 节点
 * 用于解析和表示结构化的 HTML 标签，内部可包含混合内容
 */
export interface GenericHtmlNode extends BaseAstNode {
  type: "generic_html";
  props: {
    tagName: string; // e.g., 'div', 'p', 'span'
    attributes: Record<string, string>; // e.g., { style: '...', class: '...' }
  };
  children: AstNode[]; // 内部可以包含任何其他 AST 节点！
}

/**
 * 表格节点
 */
export interface TableNode extends BaseAstNode {
  type: "table";
  props: {
    align?: ("left" | "center" | "right")[];
  };
  children: AstNode[]; // thead 和 tbody
}

/**
 * 表格行节点
 */
export interface TableRowNode extends BaseAstNode {
  type: "table_row";
  props: {
    isHeader?: boolean;
  };
  children: AstNode[]; // td 或 th
}

/**
 * 表格单元格节点
 */
export interface TableCellNode extends BaseAstNode {
  type: "table_cell";
  props: {
    align?: "left" | "center" | "right";
    isHeader?: boolean;
  };
  children: AstNode[]; // 包含内联元素
}

/**
 * KaTeX 行内公式节点
 * 用于渲染行内数学公式，语法：$...$
 */
export interface KatexInlineNode extends BaseAstNode {
  type: "katex_inline";
  props: {
    content: string; // LaTeX 公式内容
  };
  children?: never;
}

/**
 * KaTeX 块级公式节点
 * 用于渲染块级数学公式，语法：$$...$$
 */
export interface KatexBlockNode extends BaseAstNode {
  type: "katex_block";
  props: {
    content: string; // LaTeX 公式内容
  };
  children?: never;
}

/**
 * 联合类型:所有支持的 AST 节点类型
 */
export type AstNode =
  // 内联节点
  | TextNode
  | StrongNode
  | EmNode
  | StrikethroughNode
  | QuoteNode
  | InlineCodeNode
  | LinkNode
  | HtmlInlineNode
  | HardBreakNode
  | GenericHtmlNode // V2 架构新增
  | KatexInlineNode // KaTeX 行内公式

  // 块级节点
  | ParagraphNode
  | HeadingNode
  | CodeBlockNode
  | MermaidNode
  | LlmThinkNode // LLM 思考节点
  | ListNode
  | ListItemNode
  | ImageNode
  | VideoNode
  | AudioNode
  | BlockquoteNode
  | AlertNode
  | HrNode
  | HtmlBlockNode
  | TableNode
  | TableRowNode
  | TableCellNode
  | KatexBlockNode // KaTeX 块级公式
  | ActionButtonNode
  | SessionVariableNode
  | VcpToolNode
  | VcpRoleNode
  | VcpDailyNoteNode;

/**
 * 可交互按钮节点
 * 用于渲染用户可点击的动作按钮
 */
export interface ActionButtonNode extends BaseAstNode {
  type: "action_button";
  props: {
    /** 动作类型：'send' 直接发送, 'input' 插入到输入框, 'copy' 复制 */
    action: "send" | "input" | "copy";
    /** 按钮显示文本 */
    label: string;
    /** 点击时的实际内容 */
    content: string;
    /** 内联样式，当存在时，将完全替换组件的默认样式 */
    style?: string;
  };
  children?: never;
}

/**
 * 会话变量节点
 * 用于渲染 <svar> 标签
 */
export interface SessionVariableNode extends BaseAstNode {
  type: "session_variable";
  props: {
    name: string;
    op: string;
    value: string;
  };
  children?: never;
}

/**
 * VCP 角色节点
 * 用于包裹角色分割的内容
 */
export interface VcpRoleNode extends BaseAstNode {
  type: "vcp_role";
  props: {
    role: "user" | "assistant" | "system";
    variant?: "tool_summary" | "tool_batch";
    batchContent?: string;
    summaryItems?: Array<{
      label: string;
      toolName: string;
      status: "success" | "error" | "info";
      statusLabel: string;
    }>;
    closed: boolean;
  };
  children: AstNode[];
}

/**
 * VCP 日记节点
 */
export interface DailyNoteDisplay {
  command: "create" | "update";
  author: string;
  date: string;
  title: string;
  folder: string;
  content: string;
  tag: string;
  target: string;
  replace?: string;
}

export interface VcpDailyNoteNode extends BaseAstNode {
  type: "vcp_daily_note";
  props: {
    closed: boolean;
    note?: DailyNoteDisplay;
  };
  children: AstNode[];
}

/**
 * VCP 工具节点
 * 用于渲染 VCP (Virtual Character Protocol) 工具调用格式
 * 格式示例：
 * <<<[TOOL_REQUEST]>>>
 * maid:「始」[咕咕]咕咕「末」
 * tool_name:「始」DailyNote「末」
 * command:「始」create「末」
 * ...
 * <<<[END_TOOL_REQUEST]>>>
 */
export interface VcpToolNode extends BaseAstNode {
  type: "vcp_tool";
  props: {
    /** 原始完整文本，用于调试 */
    raw: string;
    /** 是否已闭合（流式传输中可能未闭合） */
    closed: boolean;
    /** 解析后的工具名称 */
    tool_name: string;
    pendingIdentity?: "tool_name" | "command";
    /** 解析后的命令 */
    command: string;
    /** 解析后的 maid（可选） */
    maid?: string;
    /** 其他参数键值对 */
    args: Record<string, string>;
    /** 是否默认折叠 */
    collapsedByDefault?: boolean;
    /** 是否正在执行中（用于动画显示） */
    isPending?: boolean;
    /** 是否为调用结果汇总 */
    isResult?: boolean;
    /** 执行状态 (SUCCESS/ERROR) */
    status?: string;
    /** 返回内容 */
    resultContent?: string;
    /** 渲染侧检测并修复了错误围栏时的诊断信息 */
    fenceError?: string;
  };
  children?: never;
}

// ============ Patch 指令相关类型 ============

/**
 * 文本追加指令
 */
export interface TextAppendPatch {
  op: "text-append";
  id: string;
  text: string;
}

/**
 * 属性设置指令
 */
export interface SetPropPatch {
  op: "set-prop";
  id: string;
  key: string;
  value: unknown;
}

/**
 * 节点替换指令
 */
export interface ReplaceNodePatch {
  op: "replace-node";
  id: string;
  newNode: AstNode;
}

/**
 * 在指定节点之后插入
 */
export interface InsertAfterPatch {
  op: "insert-after";
  id: string;
  newNode: AstNode;
}

/**
 * 在指定节点之前插入
 */
export interface InsertBeforePatch {
  op: "insert-before";
  id: string;
  newNode: AstNode;
}

/**
 * 删除节点指令
 */
export interface RemoveNodePatch {
  op: "remove-node";
  id: string;
}

/**
 * 替换子节点范围
 */
export interface ReplaceChildrenRangePatch {
  op: "replace-children-range";
  parentId: string;
  start: number;
  deleteCount: number;
  newChildren: AstNode[];
}

/**
 * 替换根节点
 */
export interface ReplaceRootPatch {
  op: "replace-root";
  newRoot: AstNode[];
}

/**
 * 联合类型：所有 Patch 指令
 */
export type Patch =
  | TextAppendPatch
  | SetPropPatch
  | ReplaceNodePatch
  | InsertAfterPatch
  | InsertBeforePatch
  | RemoveNodePatch
  | ReplaceChildrenRangePatch
  | ReplaceRootPatch;

// ============ 节点索引相关类型 ============

/**
 * 节点索引信息
 */
export interface NodeIndex {
  node: AstNode;
  parentId?: string;
  path: number[];
}

/**
 * 节点映射表类型
 */
export type NodeMap = Map<string, NodeIndex>;

// ============ 流式处理相关类型 ============

/**
 * StreamProcessor 配置选项
 */
export interface StreamProcessorOptions {
  onPatch: (patches: Patch[]) => void;
  /** LLM 思考标签名集合（仅 V2 使用） */
  llmThinkTagNames?: Set<string>;
  /** LLM 思考规则配置（仅 V2 使用） */
  llmThinkRules?: LlmThinkRule[];
  /** 工具调用默认折叠 */
  defaultToolCallCollapsed?: boolean;
  /** 是否启用安全护栏（默认 true） */
  safetyGuardEnabled?: boolean;
  /** 是否启用仅显示侧的 VCP 围栏模糊恢复 */
  vcpFuzzyModeEnabled?: boolean;
}

/**
 * 流数据源接口
 */
export interface StreamSource {
  subscribe: (callback: (chunk: string) => void) => () => void;
  onComplete?: (callback: () => void) => () => void;
}

// ============ LLM 思考节点配置 ============

/**
 * LLM 思考标签规则
 * 用于配置哪些 XML 标签应该被识别为"思考节点"
 */
export interface LlmThinkRule {
  /** 规则唯一标识，如 'anthropic-cot', 'gugu-think' */
  id: string;
  /** 规则类型，目前只支持 'xml_tag' */
  kind: "xml_tag";
  /** XML 标签名，如 'thinking', 'guguthink' */
  tagName: string;
  /** 用于 UI 显示的名称，如 "Claude 思考过程" */
  displayName: string;
  /** 是否默认折叠，默认 true */
  collapsedByDefault?: boolean;
}

// ============ 配置管理相关类型 ============

import type { ChatRegexConfig } from "@/shared/chat/chat-regex";

/**
 * 渲染器版本枚举
 *
 * 各版本的详细描述和元数据请参考 store.ts 中的 availableVersions
 */
export enum RendererVersion {
  V1_MARKDOWN_IT = "v1-markdown-it",
  V2_CUSTOM_PARSER = "v2-custom-parser",
  PURE_MARKDOWN_IT = "pure-markdown-it",
  HYBRID_V3 = "hybrid-v3",
}

/**
 * 渲染器版本元数据
 */
export interface RendererVersionMeta {
  /** 版本标识 */
  version: RendererVersion;
  /** 显示名称 */
  name: string;
  /** 描述信息 */
  description: string;
  /** 是否可用 */
  enabled: boolean;
  /** 特性标签 */
  tags?: string[];
}

/**
 * 复制选项配置
 */
export interface CopyOptions {
  includeConfig: boolean;
  includeOriginal: boolean;
  includeHtml: boolean;
  includeNormalizedOriginal: boolean;
  includeNormalizedRendered: boolean;
  includeComparison: boolean;
  includeStyleConfig: boolean;
  includeBlockInfo: boolean;
}

/**
 * 测试页面配置
 */
export interface TesterConfig {
  /** 配置版本号 */
  version: string;
  /** 输入栏是否折叠 */
  isInputCollapsed: boolean;
  /** 配置侧边栏是否折叠 */
  isConfigCollapsed?: boolean;
  /** 布局模式 */
  layoutMode?: "split" | "input-only" | "preview-only" | "curtain";
  /** 当前选中的预设 ID */
  selectedPreset: string;
  /** 流式输出是否启用 */
  streamEnabled: boolean;
  /** 是否同步输入进度（打字机效果） */
  syncInputProgress?: boolean;
  /** 流式输出速度（字符/秒） */
  streamSpeed: number;
  /** 初始延迟（毫秒） */
  initialDelay: number;
  /** AST 更新节流时间（毫秒） */
  throttleMs?: number;
  /** 是否启用渲染安全护栏 */
  safetyGuardEnabled?: boolean;
  /** 波动模式是否启用 */
  fluctuationEnabled: boolean;
  /** 延迟波动范围 */
  delayFluctuation: {
    min: number;
    max: number;
  };
  /** 字符数波动范围 */
  charsFluctuation: {
    min: number;
    max: number;
  };
  /** 输入内容 */
  inputContent: string;
  /** 是否启用流式平滑化 */
  smoothingEnabled?: boolean;
  /** 是否启用 AST 更新节流 */
  throttleEnabled?: boolean;
  /** 是否启用高级调试日志（刷屏警告） */
  verboseLogging?: boolean;
  /** 是否自动滚动到底部 */
  autoScroll: boolean;
  /** 是否可视化块状态 */
  visualizeBlockStatus: boolean;
  /** 当前使用的渲染器版本 */
  rendererVersion: RendererVersion;
  /** LLM 思考块规则配置 */
  llmThinkRules: LlmThinkRule[];
  /** 富文本样式配置 */
  richTextStyleOptions: RichTextRendererStyleOptions;
  /** 复制选项配置 */
  copyOptions: CopyOptions;
  /** 是否默认渲染 HTML 代码块 */
  defaultRenderHtml?: boolean;
  /** 代码块默认展开 */
  defaultCodeBlockExpanded?: boolean;
  /** 工具调用默认折叠 */
  defaultToolCallCollapsed?: boolean;
  /** 是否允许渲染危险的 HTML 标签 */
  allowDangerousHtml?: boolean;
  /** HTML 预览无边框模式 */
  seamlessMode?: boolean;
  /** 是否启用 CDN 资源本地化 */
  enableCdnLocalizer?: boolean;
  /** 是否启用节点进入动画 */
  enableEnterAnimation?: boolean;
  /** 流式新增文字的装饰特效 */
  streamEffect?: import("./stream-effects").StreamEffect;
  /** 是否启用仅显示侧的 VCP 围栏模糊恢复 */
  vcpFuzzyModeEnabled?: boolean;
  /** 是否模拟元数据 */
  simulateMeta?: boolean;
  /** 选中的分词器 */
  selectedTokenizer?: string;
  /** 正则配置 */
  regexConfig?: ChatRegexConfig;
  /** 选中的档案类型 */
  profileType?: "agent" | "user";
  /** 选中的档案 ID */
  selectedProfileId?: string;
}

/**
 * 测试用的档案信息
 */
export interface TesterProfile {
  id: string;
  name: string;
  avatar?: string;
  type: "agent" | "user";
}

// ============ 样式配置相关类型 ============

/**
 * Markdown 元素样式配置项
 * 用于生成 CSS 变量，支持颜色、发光等效果
 */
export interface MarkdownStyleOption {
  /** 旧版角色按整个元素替换，新建的覆盖保留上层未修改的属性。 */
  inherit?: boolean;
  fontFamily?: string;
  fontSize?: string;
  markerColor?: string;
  markerWeight?: string | number;
  hoverColor?: string;
  paddingInlineStart?: string;
  headerBackground?: string;
  marginBlock?: string;
  enabled?: boolean; // 是否启用此样式配置（false 时保留配置但不应用）
  color?: string;
  backgroundColor?: string;
  borderColor?: string;
  fontWeight?: string | number;
  fontStyle?: string;
  textDecoration?: string;
  textShadow?: string; // 用于发光效果
  boxShadow?: string; // 用于发光效果
  borderRadius?: string;
}

/**
 * 富文本渲染器样式配置
 */
export interface RichTextRendererStyleOptions {
  /** 全局总开关：控制是否应用任何自定义样式 */
  globalEnabled?: boolean;
  paragraph?: MarkdownStyleOption;
  strong?: MarkdownStyleOption;
  em?: MarkdownStyleOption;
  strikethrough?: MarkdownStyleOption;
  quote?: MarkdownStyleOption;
  blockquote?: MarkdownStyleOption;
  alert?: MarkdownStyleOption;
  list?: MarkdownStyleOption;
  table?: MarkdownStyleOption;
  codeBlock?: MarkdownStyleOption;
  inlineCode?: MarkdownStyleOption;
  link?: MarkdownStyleOption;
  // 标题样式
  h1?: MarkdownStyleOption;
  h2?: MarkdownStyleOption;
  h3?: MarkdownStyleOption;
  h4?: MarkdownStyleOption;
  h5?: MarkdownStyleOption;
  h6?: MarkdownStyleOption;
}

/**
 * 富文本渲染测试预设内容
 */
export interface RenderPreset {
  id: string;
  name: string;
  content: string;
  description?: string;
}

// ============ 上下文相关类型 ============

/**
 * 注入 Key
 */
export const RICH_TEXT_CONTEXT_KEY = Symbol("rich-text-context");
/**
 * 富文本上下文接口
 */
export interface RichTextContext {
  /** Shared decoration settings for standalone HTML preview documents. */
  streamEffect?: Readonly<Ref<import("./stream-effects").StreamEffect>>;
  streamEffectActive?: Readonly<Ref<boolean>>;
  images: Ref<string[]>;
  defaultRenderHtml?: Ref<boolean>;
  seamlessMode?: Ref<boolean>;
  defaultCodeBlockExpanded?: Ref<boolean>;
  defaultToolCallCollapsed?: Ref<boolean>;
  toolDisplay?: Readonly<Ref<ToolDisplayContext | undefined>>;
  enableCdnLocalizer?: Ref<boolean>;
  allowExternalScripts?: Ref<boolean>;
  /** 是否允许渲染危险的 HTML 标签（黑名单中的标签） */
  allowDangerousHtml?: Ref<boolean>;
  /**
   * 资产路径解析钩子
   * 用于将自定义协议（如 agent-asset://）转换为真实 URL
   */
  resolveAsset?: (content: string) => string;
  /** 裸附件占位符的预览渲染钩子；返回 null 时保留原文。 */
  renderFilePlaceholder?: (assetId: string) => VNode | null;
  /**
   * 是否冻结 HTML 预览
   * 当消息深度超过阈值时，用于节流性能开销
   */
  shouldFreeze?: Ref<boolean>;
  /** 是否处于流式传输中 */
  isStreaming?: Ref<boolean>;
  /** 是否显示 Token 计数 */
  showTokenCount?: Ref<boolean>;
  /** Propagates to recursively rendered containers such as details. */
  enableEnterAnimation?: Readonly<Ref<boolean>>;
}
