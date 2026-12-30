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

import type { MessagePart } from "@aiohub/llm-core";
import type { VirtualTextAttachment } from "./virtual-attachment";
import type {
  PresetComposition,
  PresetContribution,
} from "@aiohub/agent-preset-core";
import type { LocalMediaReference } from "@/types/local-media";
import type { Asset } from "@/types/asset-management";
import type {
  MessageRole,
  MessageStatus,
  MessageType,
  MessageWaitingPhase,
} from "./common";
import type { SessionVariableSnapshot } from "./sessionVariable";
import type {
  LlmMessage,
  LlmReasoningArtifact,
  LlmRequestOptions,
} from "../../../llm-apis/types";

import type { KnowledgeReference } from "@/shared/knowledge/types";
import type { MessageOrigin } from "@/services/background-tasks";
import type { ExternalAgentTerminalStatus } from "../../runtime/external-agents";

export interface HostedVcpBatch {
  /** Position among the owning node's ordered text/reasoning parts. */
  afterParts: number;
  calls: { index: number; id: string; name: string; arguments: string }[];
  /** Number of server-tagged receipt characters following this batch. */
  receiptChars: number;
}

export interface NativeToolReplayTarget {
  profileId: string;
  modelId: string;
  adapterId: NonNullable<LlmRequestOptions["managedNativeTools"]>;
}

/** Stored on the completed tool node; its parent is the assistant call. */
export interface NativeToolExchange {
  target: NativeToolReplayTarget;
  display: { assistant: string; result: string; reasoning?: string };
  messages: LlmMessage[];
}

export interface NativeToolCallFields {
  toolId?: string;
  methodName?: string;
  nativeFunctionName?: string;
  nativeArguments?: string;
}

/**
 * 预设消息附件引用
 *
 * 默认按 Handle 跟随当前角色。固定项仅按完整身份解析，名称供展示。
 */
export interface PresetAttachmentRef {
  /** 引用的 AgentAsset ID (handle) */
  assetId: string;
  binding?: {
    agentId: string;
    entryId: string;
    shortId?: string;
    name?: string;
  };
  /** 附件用途描述（可选，供 UI 展示和调试） */
  description?: string;
}

/**
 * 注入策略 - 控制消息在上下文中的位置
 *
 * 用于预设消息的高级位置控制，支持深度注入和锚点注入两种模式。
 * 如果未定义此策略，则消息按数组顺序排列（默认行为）。
 */
export interface InjectionStrategy {
  /**
   * 注入策略类型
   * 用于明确指定当前生效的注入模式，解决不同模式参数可能共存时的歧义问题。
   * 如果未定义，系统将根据字段存在性进行推断（兼容旧数据）。
   */
  type?: "default" | "depth" | "advanced_depth" | "anchor";

  /**
   * 深度注入：相对于会话历史末尾的位置
   * - 0: 紧跟在最新消息之后（默认行为）
   * - N: 插入到倒数第 N 条消息之前 (如果历史不足 N 条，则插入到最前面)
   *
   * 适用场景：作者备注、角色提醒等需要"靠近当前对话"的内容
   */
  depth?: number;

  /**
   * 高级深度配置 (字符串语法)
   * 优先级高于 depth。
   *
   * 支持多种语法格式，用逗号分隔组合：
   *
   * 1. **单点**：`N` - 仅在深度 N 处注入
   *    - 例如 `5` 表示在深度 5 注入
   *
   * 2. **多点**：`N1, N2, N3` - 在多个指定深度各注入一次
   *    - 例如 `3, 10, 15` 表示在深度 3、10、15 各注入一次
   *
   * 3. **循环**：`S~I` 或 `S:I` - 从深度 S 开始，每隔 I 条重复注入
   *    - 例如 `10~5` 表示在深度 10, 15, 20... 处注入
   *    - `:` 和 `~` 可互换使用
   *
   * 4. **混合**：以上语法的任意组合
   *    - 例如 `3, 10~5` 表示在深度 3 注入，然后从 10 开始每 5 条注入
   *
   * 行为差异（与 depth 的区别）：
   * - 遵循"不到深度不注入"原则
   * - 如果计算出的深度大于当前历史消息数量，则该注入点会被忽略
   */
  depthConfig?: string;

  /**
   * 锚点注入：目标锚点的 ID
   * 占位目标：chat_history、user_profile；动态历史目标：last_user、last_assistant、last_message。
   *
   * 注意：锚点由系统内置或插件注册，用户只能选择已存在的锚点
   */
  anchorTarget?: string;

  /**
   * 相对锚点的位置
   * - 'before': 插入到锚点之前
   * - 'after': 插入到锚点之后
   */
  anchorPosition?: "before" | "after";

  /**
   * 插入顺序权重
   * 同一注入点内的排序：值越大越靠近新消息（对话末尾），值越小越靠近 System Prompt。
   * 默认 100。
   */
  order?: number;
}

/**
 * 消息节点（树形结构）
 */
export type TranslationDisplayMode = "original" | "translation" | "both";

export interface ChatMessageNode {
  presetComposition?: PresetComposition;
  /** Runtime-only mapping to structured preset bodies. */
  presetContributingParts?: PresetContribution[];
  /**
   * 消息的唯一标识符
   */
  id: string;

  /**
   * 父消息节点的ID。根节点的 parentId 为 null。
   */
  parentId: string | null;

  /**
   * 子消息节点的ID列表。用于优化查询性能。
   */
  childrenIds: string[];

  /**
   * 记住上次选择的子节点ID
   * 当从其他分支切换回来时，可以恢复到上次查看的位置
   */
  lastSelectedChildId?: string;

  /**
   * 消息内容
   */
  content: MessagePart[];

  /**
   * 消息显示名称（可选）
   * 用于在 UI 中标识此预设消息，便于区分和管理
   */
  name?: string;

  /**
   * 消息作者的角色
   */
  role: MessageRole;

  /**
   * 附加到此消息的文件资产列表
   */
  attachments?: Asset[];
  virtualAttachments?: VirtualTextAttachment[];

  /** 工具读取的本地媒体路径引用，原文件由用户管理。 */
  localMedia?: LocalMediaReference[];

  /** 用户显式选择的版本化 Knowledge 引用。 */
  knowledgeReference?: KnowledgeReference;

  /**
   * 预设消息附件引用列表
   *
   * 引用 Agent 资产 (AgentAsset) 作为多模态附件。
   * 仅在预设消息场景下使用，发送时由 injection-assembler 解析为实际 PipelineAttachment。
   * 随 Agent 导入导出自动跟随（因为引用的是 AgentAsset.id）。
   */
  presetAttachments?: PresetAttachmentRef[];

  /**
   * 消息的生成生命周期状态
   */
  status: MessageStatus;

  /**
   * 核心状态：标记此节点是否处于激活状态。
   * - true (默认): 节点启用，其内容会参与上下文构建。
   * - false: 节点禁用，其内容在上下文构建时将被跳过。
   */
  isEnabled?: boolean;

  /** 所属预设消息组 ID，可选。无此字段则为独立消息 */
  groupId?: string;

  /**
   * 消息类型（可选，默认为 "message"）
   * - message: 普通预设消息
   * - chat_history: 历史消息占位符
   */
  type?: MessageType;
  /** Switch System ↔ User only for matching preset requests. */
  roleSwitchMatch?: ChatMessageNode["modelMatch"];
  /** Prefer native turn instructions for a trailing System message. */
  turnScopedSystem?: boolean;
  toolCondition?: import("../tool-delivery").PresetToolCondition;

  /**
   * 注入策略（可选）
   * 控制消息在上下文中的精确位置，支持深度注入和锚点注入。
   * 如果未定义，则按数组顺序排列（现有行为）。
   */
  injectionStrategy?: InjectionStrategy;

  /**
   * 模型匹配配置（可选）
   * 用于控制该消息是否在当前模型下生效
   * 如果未定义或 enabled 为 false，则对所有模型生效
   */
  modelMatch?: {
    /** 是否启用匹配 */
    enabled: boolean;
    /** 匹配模式：'any' (满足任一模型或渠道规则即注入) | 'all' (必须同时满足模型规则和渠道规则才注入) */
    mode?: "any" | "all";
    /** 排除模式：为 true 时，匹配到的模型/渠道将被排除（不注入），未匹配的才注入 */
    exclude?: boolean;
    /** 模型匹配规则列表（正则字符串），只要满足其中一个即生效 */
    patterns: string[];
    /** 渠道匹配规则列表（正则字符串），只要满足其中一个即生效 */
    profilePatterns?: string[];
    /** 兼容旧字段：是否在 patterns 中匹配渠道名称 */
    matchProfileName?: boolean;
  };

  /**
   * 消息创建的时间戳 (ISO 8601 格式)
   */
  timestamp?: string;

  /**
   * 消息最后更新的时间戳 (ISO 8601 格式)
   */
  updatedAt?: string;

  /**
   * 附加元数据
   */
  metadata?: {
    sessionMentions?: import("../session-mentions").SessionMentions;
    /** Accepted inputs sharing one generation, retained for replay. */
    inputNodeIds?: string[];
    previewArtifacts?: import("../preview-artifacts").PreviewArtifact[];
    previewAssets?: Asset[];
    canvasReviews?: Array<{canvasId:string;draftId:string}>;
    /** Numbers only, captured for the last request that produced this reply. */
    contextUsage?: import("../context-usage").RequestContextUsage;
    providerUsage?: import("@aiohub/llm-core").TokenUsage;
    /** Latest cumulative report; true until this model response finishes. */
    usageIncomplete?: boolean;
    estimatedUsage?: import("@aiohub/llm-core").TokenUsage;
    channelExecution?: import("@aiohub/llm-core").ChannelExecution;
    channelAttempts?: import("@aiohub/llm-core").ChannelAttempt[];
    hostedVcpBatches?: HostedVcpBatch[];
    /** A segment of a single upstream-owned VCP agent request. */
    vcpResponse?: {
      requestId: string;
      kind: "assistant" | "tool";
      round?: number;
      toolRequest?: boolean;
      responseId?: string;
      finishReason?: string;
      toolStatus?: "success" | "error";
      /** Server framing omitted from the displayed segment; no body duplication. */
      contextReplay?: { prefix: string; suffix: string };
    };
    /** 该条正文实际使用的角色素材，随分支和编辑历史保留。 */
    assetBindings?: import("../../agents/asset-bindings").AgentAssetBindings;
    /** 生成此消息时使用的 Agent ID */
    agentId?: string;
    /** 生成此消息时使用的 Agent 名称（快照，防止 Agent 被删除后无法显示） */
    agentName?: string;
    /** 生成此消息时使用的 Agent 显示名称（快照） */
    agentDisplayName?: string;
    /** 生成此消息时使用的 Agent 图标（快照，防止 Agent 被删除后无法显示） */
    agentIcon?: string;
    /** 生成此消息时使用的用户档案 ID */
    userProfileId?: string;
    /** 生成此消息时使用的用户档案名称（快照） */
    userProfileName?: string;
    /** 生成此消息时使用的用户档案显示名称（快照） */
    userProfileDisplayName?: string;
    /** 生成此消息时使用的用户档案图标（快照） */
    userProfileIcon?: string;
    /** 生成此消息时使用的 Profile ID */
    profileId?: string;
    /** 生成此消息时使用的 Profile 名称（渠道名称） */
    profileName?: string;
    /** 生成此消息时使用的 Profile 显示名称 */
    profileDisplayName?: string;
    /** 生成此消息时使用的提供商类型（如 openai, anthropic） */
    providerType?: string;
    /** 生成此消息时使用的模型 ID */
    modelId?: string;
    /** 使用的模型名称（原始名称/ID） */
    modelName?: string;
    /** 生成此消息时使用的模型图标（快照，优先于渠道/协议图标） */
    modelIcon?: string;
    /** 使用的模型显示名称 */
    modelDisplayName?: string;
    /** 是否是排队待生成的节点 */
    isQueued?: boolean;
    /** waiting 生命周期的运行阶段：内部准备或等待模型返回。 */
    waitingPhase?: MessageWaitingPhase;
    /** 是否被截断 */
    isTruncated?: boolean;
    /** 错误信息 */
    error?: string;
    /** 可展开和复制的原始错误链、错误码及 HTTP 状态。 */
    errorDetail?: string;
    /** 如果这是一个摘要节点，记录它总结了哪些节点的ID */
    summarizedFrom?: string[];
    /** Token 使用情况（API 返回的完整请求统计） */
    usage?: import("@aiohub/llm-core").TokenUsage;
    /**
     * 单条消息内容的 Token 数量（本地计算）
     * - 对于用户消息：本地计算的文本 + 附件 token 总数
     * - 对于助手消息：直接使用 API 返回的 completionTokens
     */
    contentTokens?: number;
    /** 本地计算的 Token 总数 */
    tokenCount?: number;
    /** Token 数是否为估算值 */
    tokenCountEstimated?: boolean;
    /** Provider-owned reasoning state that may need exact replay. */
    reasoningArtifacts?: LlmReasoningArtifact[];
    /** Replay state status after context truncation/compression. */
    reasoningStateStatus?: "intact" | "broken";
    /** Human-readable reason why replay state became unavailable. */
    reasoningStateWarning?: string;
    /** Successful API response had no visible text; stores a diagnostic hint. */
    emptyResponseDiagnostic?: string;
    /** Recovery of the model reply after a completed tool batch. */
    toolReplyRecovery?: import("../tool-reply-recovery").ToolReplyRecovery;
    /** Branch history ends the source at this receipt, including after recovery succeeds. */
    toolReplySource?: import("../tool-reply-recovery").ToolReplySource;
    /** 推理开始时间戳 */
    reasoningStartTime?: number;
    /** 推理结束时间戳 */
    reasoningEndTime?: number;
    /** 最近一次流式片段是否来自 reasoning 字段 */
    reasoningActive?: boolean;
    /** 当前 reasoning 片段的开始时间戳 */
    reasoningActiveSince?: number;
    /** 已累计的 reasoning 活跃时长（毫秒） */
    reasoningDurationMs?: number;
    /** 是否为预设消息的显示副本（用于 UI 区分） */
    isPresetDisplay?: boolean;
    /** 是否为开局消息节点 */
    isGreeting?: boolean;
    /** 来源开局消息 ID */
    greetingId?: string;
    /** 未固化时为 true，会跟随 Agent greetings 配置同步 */
    greetingLive?: boolean;
    /** 流式图像预览（Base64 数组） */
    partialImagePreviews?: string[];
    /** 请求开始时间戳 */
    requestStartTime?: number;
    /** 请求结束时间戳 */
    requestEndTime?: number;
    /** 首字生成时间戳（用于计算 TTFT） */
    firstTokenTime?: number;
    /** 平均生成速度 (tokens/s) */
    tokensPerSecond?: number;
    /** 请求参数快照（记录生成此消息时实际使用的参数） */
    requestParameters?: Record<string, any>;
    /** 虚拟时间配置快照（记录生成此消息时使用的虚拟时间配置） */
    virtualTimeConfig?: {
      virtualBaseTime: string;
      realBaseTime: string;
      timeScale?: number;
    };
    /** SillyTavern 预设导入时的原始名称 */
    stPromptName?: string;
    /** 宏展开前的原始输入（虚拟待发送节点临时使用，不持久化） */
    pendingInputOriginal?: string;
    /** Token 计算缓存哈希（包含模型和内容信息） */
    lastCalcHash?: string;
    /** 消息翻译结果 */
    translation?: {
      /** 翻译后的内容 */
      content: string;
      /** 目标语言 */
      targetLang: string;
      /** 使用的模型标识符 */
      modelIdentifier?: string;
      /** 翻译时间戳 */
      timestamp?: number;
      /** 是否显示翻译（开关状态） */
      visible?: boolean;
      /** 显示模式：translation=仅译文, both=双语对照 */
      displayMode?: TranslationDisplayMode;
    };
    /** 工具调用结果（用于 role: "tool" 的节点） */
    toolCall?: NativeToolCallFields & {
      requestId: string;
      toolName: string;
      status:
        | "success"
        | "error"
        | "denied"
        | "pending"
        | "executing"
        | "awaiting_approval"
        | "completed"
        | "cancelled";
      startedAt?: number;
      durationMs?: number;
      rawArgs?: Record<string, any>;
      resultMetadata?: Record<string, unknown>;
    };
    /** 与显式 Knowledge 引用关联的工具请求 ID。 */
    knowledgeReferenceRequestId?: string;
    /** Tool 节点所对应的显式 Knowledge 用户消息 ID。 */
    knowledgeReferenceUserMessageId?: string;
    /** 多个工具调用结果（用于 role: "tool" 的节点） */
    toolCalls?: Array<NativeToolCallFields & {
      requestId: string;
      toolName: string;
      status:
        | "success"
        | "error"
        | "denied"
        | "pending"
        | "executing"
        | "awaiting_approval"
        | "completed"
        | "cancelled";
      startedAt?: number;
      durationMs?: number;
      rawArgs?: Record<string, any>;
      resultMetadata?: Record<string, unknown>;
    }>;
    /** AI 请求的工具调用列表（用于 role: "assistant" 的节点） */
    toolCallFormat?: "native";
    nativeToolExchange?: NativeToolExchange;
    toolCallsRequested?: Array<NativeToolCallFields & {
      /** Index of this call in the generating assistant node's live preview. */
      previewIndex?: number;
      requestId: string;
      toolName: string;
      args: Record<string, string>;
      status:
        | "pending"
        | "awaiting_approval"
        | "executing"
        | "completed"
        | "cancelled"
        | "denied"
        | "error";
      error?: string;
      argumentsEdited?: boolean;
    }>;
    /** 是否为续写的前缀消息 */
    isContinuationPrefix?: boolean;
    /** 是否为续写模式生成的节点 */
    isContinuation?: boolean;
    /** 续写时的原始前缀内容 */
    continuationPrefix?: string;
    /** 本次续写固定使用的开头重复处理策略 */
    continuationDeduplicate?: boolean;
    /** 是否为重新解析工具产生的节点 */
    isReparse?: boolean;
    /** 是否为静默模式（执行完后不继续循环） */
    isSilent?: boolean;
    /** 工具执行是否被取消（静默取消或手动拒绝） */
    isCancelled?: boolean;
    /** 是否为压缩/摘要节点 */
    isCompressionNode?: boolean;
    /** 被此节点压缩/隐藏的节点 ID 列表 */
    compressedNodeIds?: string[];
    /** Generation checkpoint adopts only the recorded direct branch successor. */
    compressionBranch?: { successorId?: string };
    /** 压缩时间戳 */
    compressionTimestamp?: number;
    /** 压缩前的 Token 总数 */
    originalTokenCount?: number;
    /** 压缩前的消息条数 */
    originalMessageCount?: number;
    /** 压缩配置快照 */
    compressionConfig?: {
      triggerMode: string;
      thresholds: Record<string, number>;
      summaryRole: string;
    };
    /** 会话变量快照 */
    sessionVariableSnapshot?: SessionVariableSnapshot; /** 组禁用前，消息原本的启用状态（用于恢复） */
    lastEnabledState?: boolean;
    /**
     * 消息来源与归属（后台任务、多来源身份）。
     *
     * 可选增量字段：旧会话缺少它时按既有 role / agentId 推导展示。
     * Phase 2 用于标记后台任务合成结果（system_event）与用户介入
     * （user_intervention）；完整渲染在 Phase 3 落地。
     */
    origin?: MessageOrigin;
    externalTaskStatus?: ExternalAgentTerminalStatus;
  };
}
