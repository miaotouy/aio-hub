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

import type { VirtualTextAttachment } from "./types/virtual-attachment";
import type { PresetContribution } from "@aiohub/agent-preset-core";
import type {
  LlmMessageContent,
  LlmReasoningArtifact,
} from "../../llm-apis/types";
import type { LlmParameters } from "./llm";
import type { ModelIdentifier } from "./llm";
import type { Asset, AssetMetadata } from "@/types/asset-management";
import type { ChatMessageNode, InjectionStrategy } from "./types/message";
import type { ChatSessionIndex, ChatSessionDetail } from "./session";
import type { STWorldbookPosition } from "@/shared/worldbook/types";
import type { PipelineAttachment } from "./pipeline-attachment";

/**
 * 虚拟节点 ID 前缀
 */
export const VIRTUAL_NODE_PREFIX = "virtual-pending-input-";

/**
 * 判断是否为虚拟待发送节点
 */
export function isVirtualPendingInputNode(nodeId: string): boolean {
  return nodeId.startsWith(VIRTUAL_NODE_PREFIX);
}

/**
 * 系统内置锚点/消息类型常量
 * 这些常量同时用于 MessageType 判断和 InjectionStrategy.anchorTarget
 * 注意：这是锚点 ID 的常量对象，不是锚点定义数组
 */
export const ANCHOR_IDS = {
  /** 历史消息占位符/锚点 */
  CHAT_HISTORY: "chat_history",
  /** 用户档案占位符/锚点 */
  USER_PROFILE: "user_profile",
  LAST_USER: "last_user",
  LAST_ASSISTANT: "last_assistant",
  LAST_MESSAGE: "last_message",
} as const;

/**
 * 统一的消息类型（用于管道处理）
 */
export interface ProcessableMessage {
  /** Local text length before the bridge replaced an inline directive. */
  _vcpOriginalLength?: number;
  /** Text supplied by the local Recall processor inside a mixed preset. */
  _recallLength?: number;
  /** A complete assistant/result group occupying one history slot. */
  nativeToolExchange?: Pick<
    import("./types/message").NativeToolExchange,
    "messages"
  > & { appendAttachments?: true };
  /** Ordered library media references for this message, independent of transcription. */
  _mediaReferences?: Array<{
    id: string;
    name: string;
    position: number;
    receipt?: boolean;
    image?: boolean;
    animated?: boolean;
  }>;

  /** 有效历史的原始角色，工具结果转为 User 后仍保留。 */
  _historyRole?: "system" | "user" | "assistant" | "tool";
  presetContributingParts?: PresetContribution[];
  role: "system" | "user" | "assistant" | "tool";
  content: string | LlmMessageContent[];
  /** 思考/推理内容（用于 DeepSeek 等模型的多轮对话回传） */
  reasoningContent?: string;
  /** Provider-owned reasoning state that must be preserved exactly. */
  reasoningArtifacts?: LlmReasoningArtifact[];
  /** True when replay artifacts were intentionally dropped by truncation/compression. */
  reasoningArtifactsDropped?: boolean;
  /** 消息来源类型 */
  sourceType?:
    | "agent_preset"
    | "session_history"
    | "depth_injection"
    | "anchor_injection"
    | "unknown"
    | "merged";
  /** 来源标识（预设消息的 index 或会话历史的 nodeId） */
  sourceId?: string | number;
  /** 在来源数组中的索引（用于精确匹配） */
  sourceIndex?: number;
  /** 用于存储被合并的原始消息 */
  _mergedSources?: ProcessableMessage[];
  /** Final body at merge time; later rewrites require rebuilding mixed summary ranges. */
  _mergedContent?: ProcessableMessage["content"];
  _mergeSeparator?: string;
  /** Request-only blocks excluded from summary material before role reordering. */
  _summaryTail?: boolean;
  _summaryTransient?: boolean;
  /** Retrieval fragments retained through role merges for diagnostics. */
  _snapshotIdentity?: { type: string; id?: string | number };
  /** This request's VCP memory bridge changed the message body. */
  _vcpExpanded?: boolean;
  /** Source requires this message's role, position and boundary to survive formatting. */
  _preserveMessageBoundary?: boolean;
  _turnScopedSystem?: boolean;
  _snapshotFragments?: Array<{
    sourceType: string;
    sourceId?: string;
    collection?: string;
    placeholder?: string;
    content: string;
  }>;
  /**
   * [中间格式] 暂存的附件列表
   * 在 asset-resolver 阶段会被处理并合并入 content
   */
  _attachments?: PipelineAttachment[];
  /** 完整预览和合并消息检索使用的附件位置；媒体字节只保留在 content 中。 */
  _attachmentPreviews?: Array<{
    id: string;
    name: string;
    contentIndices: number[];
  }>;
  /**
   * [元数据] 原始消息内容
   * 用于宏调试和差异对比，仅在宏处理发生时设置
   */
  _originalContent?: string;
  /** [元数据] 消息时间戳（宏还原用） */
  _timestamp?: number;
  /** [元数据] 用户名称快照（宏还原用） */
  _userName?: string;
  /** [元数据] 用户显示名称快照（宏还原用） */
  _userDisplayName?: string;
  /** [元数据] 用户头像快照（宏还原用） */
  _userIcon?: string;
  /** [元数据] 消息名称（用于 UI 展示） */
  _name?: string;
  /** 附加元数据（透传自 ChatMessageNode） */
  metadata?: ChatMessageNode["metadata"];
}

/**
 * 带注入策略的消息包装器（用于内部处理）
 */
export interface InjectionMessage {
  message: ChatMessageNode;
  processedContent?: string;
  strategy: InjectionStrategy;
}

/**
 * LLM 上下文构建结果
 * 现在返回统一的消息列表，可包含 system, user, assistant 角色
 */
export interface LlmContextData {
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string | LlmMessageContent[];
    /** 消息来源类型 */
    sourceType?:
      | "agent_preset"
      | "session_history"
      | "depth_injection"
      | "anchor_injection"
      | "unknown"
      | "merged";
    /** 来源标识（预设消息的 index 或会话历史的 nodeId） */
    sourceId?: string | number;
    /** 在来源数组中的索引（用于精确匹配） */
    sourceIndex?: number;
  }>;
  meta?: {
    sessionMessageCount: number;
    presetsBeforeCount?: number;
  };
}

/**
 * 待发送的输入内容（用于上下文预览）
 */
export interface PendingInputData {
  sessionMentions?: import("./session-mentions").SessionMentions;
  thinkingOverride?: import("./llm").ThinkingOverride | null;
  /** 输入文本 */
  text?: string;
  /** 宏展开前的原始文本 (用于展示 diff) */
  originalText?: string;
  /** 附件列表 */
  attachments?: Asset[];
  virtualAttachments?: VirtualTextAttachment[];
  /** 临时指定的模型 */
  temporaryModel?: ModelIdentifier | null;
  /** 是否启用宏解析 */
  enableMacroParsing?: boolean;
}

/**
 * 获取上下文预览的选项
 */
export interface GetContextPreviewOptions {
  /** 统计摘要只保留媒体元数据；默认构建分析器所需的完整媒体。 */
  purpose?: "statistics";
  /** 待发送的输入内容 */
  pendingInput?: PendingInputData;
  /** 参数覆盖（用于参数编辑器预览） */
  parameterOverrides?: LlmParameters;
}

/**
 * 上下文预览分析结果
 */
export interface ContextPreviewData {
  /** 附件超限时保留元数据和估算值，预览省略对应的二进制内容。 */
  attachmentWarnings?: string[];
  /** 本次预览实际启用的处理器，按执行顺序排列。 */
  processorIds?: string[];
  toolDelivery?: import("./tool-delivery").ChatToolDelivery;
  presetConditionSkips?: import("./tool-delivery").PresetConditionSkip[];
  presetToolWarnings?: import("./tool-delivery").PresetToolWarning[];
  nativeToolDeclarations?: import("../../llm-apis/types").LlmRequestOptions["tools"];
  /** Per-method local estimates, apportioned to the authoritative declaration total. */
  nativeToolDetails?: Array<{
    name: string;
    toolId?: string;
    toolName?: string;
    methodName?: string;
    charCount: number;
    tokenCount: number;
  }>;
  /** Normalized native request messages, including call/result history groups. */
  nativeRequestMessages?: import("../../llm-apis/types").LlmMessage[];
  /** 预设消息部分（包含 system/user/assistant 等所有预设） */
  presetMessages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
    originalContent?: string;
    charCount: number;
    tokenCount?: number;
    source: "agent_preset";
    presetContributingParts?: PresetContribution[];
    index: number;
    /** 节点所使用的用户名称（快照） */
    userName?: string;
    /** 节点所使用的用户显示名称（快照） */
    userDisplayName?: string;
    /** 节点所使用的用户图标（快照） */
    userIcon?: string;
    /** 消息时间戳（宏还原用） */
    timestamp?: number;
    /** 消息名称（用于 UI 展示） */
    name?: string;
    /** 预设附件的详细分析（引用 Agent 资产） */
    attachments?: Array<{
      id: string;
      name: string;
      type: string;
      mimeType: string;
      size?: number;
      imageAnalysis?: PipelineAttachment["imageAnalysis"];
      tokenCount?: number;
      isEstimated: boolean;
      error?: string;
    }>;
  }>;
  /** 会话历史部分 */
  chatHistory: Array<{
    role: ProcessableMessage["role"];
    content: string;
    charCount: number;
    tokenCount?: number;
    source: "session_history";
    nodeId: string;
    index: number;
    /** 节点所使用的智能体名称（快照） */
    agentName?: string;
    /** 节点所使用的智能体显示名称（快照） */
    agentDisplayName?: string;
    /** 节点所使用的智能体图标（快照） */
    agentIcon?: string;
    /** 节点所使用的用户名称（快照） */
    userName?: string;
    /** 节点所使用的用户显示名称（快照） */
    userDisplayName?: string;
    /** 节点所使用的用户图标（快照） */
    userIcon?: string;
    /** 是否为压缩节点 */
    isCompressionNode?: boolean;
    /** 原始消息数量 */
    originalMessageCount?: number;
    /** 宏展开前的原始内容（虚拟待发送节点使用） */
    pendingInputOriginal?: string;
    /** 附件的详细分析 */
    attachments?: Array<{
      id: string;
      name: string;
      type: Asset["type"];
      path: string;
      importStatus?: Asset["importStatus"];
      originalPath?: string;
      size: number;
      imageAnalysis?: PipelineAttachment["imageAnalysis"];
      tokenCount?: number;
      isEstimated: boolean;
      metadata?: AssetMetadata;
      error?: string;
    }>;
  }>;
  /** 最终构建的消息列表（用于原始请求展示） */
  finalMessages: Array<{
    role: ProcessableMessage["role"];
    /** 工具回执按用户消息发送时，保留原始来源。 */
    _historyRole?: ProcessableMessage["_historyRole"];
    content: string | LlmMessageContent[];
    /** Display/search/export reasoning text. */
    reasoningContent?: string;
    /** Provider-owned replay state kept separate from display reasoning. */
    reasoningArtifacts?: LlmReasoningArtifact[];
    /** True when replay artifacts were intentionally dropped. */
    reasoningArtifactsDropped?: boolean;
    /** 消息来源类型 */
    sourceType?:
      | "agent_preset"
      | "session_history"
      | "depth_injection"
      | "anchor_injection"
      | "unknown"
      | "merged";
    /** 用于存储被合并的原始消息 */
    _mergedSources?: ProcessableMessage[];
    /** 宏展开前的模板，用于消息级动态宏标记。 */
    _originalContent?: string;
    /** 运行时注入来源与展示名称。 */
    _snapshotIdentity?: ProcessableMessage["_snapshotIdentity"];
    _name?: string;
    /** [中间格式] 暂存的附件列表 */
    _attachments?: PipelineAttachment[];
    _attachmentPreviews?: ProcessableMessage["_attachmentPreviews"];
    /** 来源标识（预设消息的 index 或会话历史的 nodeId） */
    sourceId?: string | number;
    /** 在来源数组中的索引（用于精确匹配） */
    sourceIndex?: number;
  }>;
  /** 统计信息 */
  statistics: {
    sessionMentionUnavailable?: string;
    totalCharCount: number;
    presetMessagesCharCount: number;
    chatHistoryCharCount: number;
    postProcessingCharCount?: number;
    messageCount: number;
    totalTokenCount?: number;
    inputBreakdown?: import("./context-usage").InputBreakdown;
    /** 原生工具声明的本地估算，已计入总数；文本协议说明随消息计数。 */
    nativeToolTokenCount?: number;
    nativeToolCharCount?: number;
    nativeToolTokenIsEstimated?: boolean;
    presetMessagesTokenCount?: number;
    chatHistoryTokenCount?: number;
    postProcessingTokenCount?: number;
    /** 文本 Token 数（不含附件） */
    textTokenCount?: number;
    /** 附件估算 Token 数（图片/视频/音频/文档等媒体附件） */
    attachmentTokenCount?: number;
    isEstimated?: boolean;
    tokenizerName?: string;
    /** 历史消息被截断的条数 */
    truncatedMessageCount?: number;
    /** 通过截断节省的 Token 数 */
    savedTokenCount?: number;
    /** 通过截断节省的字符数 */
    savedCharCount?: number;
    /** 原始总字符数（截断前） */
    originalCharCount?: number;
    /** 世界书条目数量 */
    worldbookEntryCount?: number;
    /** 世界书条目总字符数 */
    worldbookCharCount?: number;
    /** 世界书条目总 Token 数 */
    worldbookTokenCount?: number;
  };
  /** Agent 信息 */
  agentInfo: {
    id: string;
    name?: string;
    displayName?: string;
    icon?: string;
    profileId: string;
    profileName?: string;
    userProfileId?: string;
    providerType?: string;
    modelId: string;
    modelName?: string;
    /** 生成上下文时使用的模型图标快照 */
    modelIcon?: string;
    virtualTimeConfig?: {
      virtualBaseTime: string;
      realBaseTime: string;
      timeScale?: number;
    };
  };
  /** LLM 请求参数 */
  parameters?: LlmParameters;
  /** 目标节点的时间戳（用于宏预览） */
  targetTimestamp?: number;
  /** 用户信息（用于宏预览） */
  userInfo?: {
    id?: string;
    name?: string;
    displayName?: string;
    icon?: string;
  };
  /** 完整的会话对象索引，用于宏调试等需要完整上下文的场景 */
  sessionIndex?: ChatSessionIndex;
  /** 完整的会话对象详情，用于宏调试等需要完整上下文的场景 */
  sessionDetail?: ChatSessionDetail;
  /** 激活的世界书条目 */
  worldbookEntries?: WorldbookEntryPreview[];
  /**
   * 是否包含待发送消息预览
   * 当存在时，chatHistory 中最后一条 nodeId 以 "virtual-pending-input-" 开头的记录即为待发送消息
   */
  hasPendingInputPreview?: boolean;
}

/**
 * 世界书条目预览数据（用于上下文分析器展示）
 */
export interface WorldbookEntryPreview {
  /** 条目 UID */
  uid: number;
  /** 条目名称/备注 */
  comment?: string;
  /** 条目内容 */
  content: string;
  /** 字符数 */
  charCount: number;
  /** Token 数（估算） */
  tokenCount?: number;
  /** 所属世界书名称 */
  worldbookName: string;
  /** 匹配到的关键词 */
  matchedKeys: string[];
  /** 主要关键词 */
  keys: string[];
  /** 次要关键词 */
  keysecondary: string[];
  /** 插入位置 */
  position: STWorldbookPosition;
  /** 插入深度（当 position 为 Depth 时有效） */
  depth?: number;
  /** 插入顺序 */
  order: number;
  /** 是否为常量 */
  constant: boolean;
  /** 角色 (0=System, 1=User, 2=Assistant) */
  role?: number;
}
