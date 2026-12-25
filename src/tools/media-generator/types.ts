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

import type { SheetRecord } from "@/shared/sticker-sheet-plan";
import type { SheetPreset, SheetDraft } from "./sheetPresets";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { TranslationConfig } from "@/shared/chat/types/settings";
import type { ComfyRun } from "@/shared/runtime/comfyui";
import type { Asset } from "@/types/asset-management";
import type { InputPanelRepeatClickAction } from "@/composables/useInputPanel";

/**
 * 媒体生成任务类型
 */
export type MediaTaskType = "image" | "video" | "speech" | "music";
export type LegacyMediaTaskType = MediaTaskType | "audio";

export const MEDIA_TASK_TYPES: MediaTaskType[] = [
  "image",
  "video",
  "speech",
  "music",
];

export function normalizeMediaTaskType(
  type: LegacyMediaTaskType | string | undefined,
  fallback: MediaTaskType = "image"
): MediaTaskType {
  if (type === "audio") return "speech";
  return MEDIA_TASK_TYPES.includes(type as MediaTaskType)
    ? (type as MediaTaskType)
    : fallback;
}

export function isAudioOutputTaskType(
  type: LegacyMediaTaskType | string | undefined
): boolean {
  return type === "audio" || type === "speech" || type === "music";
}

export function mediaTaskTypeToAssetType(
  type: LegacyMediaTaskType | string | undefined
): "image" | "video" | "audio" {
  if (type === "image") return "image";
  if (type === "video") return "video";
  return "audio";
}

/**
 * 媒体生成任务状态
 */
export type MediaTaskStatus =
  | "pending"
  | "processing"
  | "completed"
  | "error"
  | "cancelled"
  | "unconfirmed";
/**
 * 媒体生成消息
 * 继承自聊天消息节点，增强媒体生成相关的元数据
 */
export interface MediaMessage extends ChatMessageNode {
  /**
   * 附加元数据
   */
  metadata: ChatMessageNode["metadata"] & {
    /** 关联的任务 ID */
    taskId?: string;
    /** 标记是否为生成任务节点 */
    isMediaTask?: boolean;
    /** 该节点生成时是否携带了上下文 (用于多轮对话) */
    includeContext?: boolean;
    /** 媒体任务快照（保存请求参数和最终结果，运行中优先显示任务池进度） */
    taskSnapshot?: MediaTask;
    /** 翻译后的内容 (用于发送给模型的译文) */
    translatedContent?: string;
  };
  /** 是否被选中作为下一轮的上下文 (用于多选模式) */
  isSelected?: boolean;
}

/**
 * 媒体生成任务
 */
export interface MediaTask {
  /** 任务唯一ID (通常与关联的 assistant 消息 ID 一致) */
  id: string;
  /** Only the overview projects workflow records; never stored in the workbench pool. */
  comfy?: { run?: ComfyRun; agent?: boolean; resultCleared: boolean };
  /** Backend task to observe or stop, distinct from a workflow run ID. */
  backendTaskId?: string;
  /** Complete generation metadata is available for restoring the composer. */
  inputComplete?: boolean;
  /** 会话任务记录所属会话，快速任务为 null。旧记录可能缺少此字段。 */
  sessionId?: string | null;
  /** 媒体类型 */
  type: MediaTaskType;
  /** 当前状态 */
  status: MediaTaskStatus;

  /** 输入参数 */
  input: SheetRecord & {
    /** 提示词 */
    prompt: string;
    /** 负向提示词 */
    negativePrompt?: string;
    /** 使用的模型ID */
    modelId: string;
    /** 使用的渠道配置ID */
    profileId: string;
    /** 模型特定参数 (如 seed, sampler, steps, cfg_scale 等) */
    params: Record<string, any>;
    /** 参考资产ID列表 (用于图生图、变体等) */
    referenceAssetIds?: string[];
    /** 选中的上下文消息 ID 列表 */
    contextMessageIds?: string[];
    /** 是否包含完整历史上下文 */
    includeContext?: boolean;
  };

  /** 状态跟踪 */
  /** 生成进度 (0-100) */
  progress: number;
  /** 状态描述文本 */
  statusText?: string;
  /** 错误信息 */
  error?: string;
  /** 入库失败后可重新下载的原始媒体地址 */
  mediaAssetRetry?: import("../../shared/runtime/media-generation").MediaAssetRetry;

  /** 结果关联 */
  /** 生成成功后的资产ID列表 */
  resultAssetIds?: string[];
  /** 关联的完整资产对象列表 (可选，用于 UI 渲染) */
  resultAssets?: Asset[];
  /** 临时预览地址列表 (Base64 或 Blob URL) */
  previewUrls?: string[];

  /** 兼容性字段 (保留单数形式作为首个结果的快捷访问) */
  /** @deprecated 使用 resultAssetIds */
  resultAssetId?: string;
  /** @deprecated 使用 resultAssets */
  resultAsset?: Asset;
  /** @deprecated 使用 previewUrls */
  previewUrl?: string;

  /** 时间线 */
  createdAt: number;
  completedAt?: number;
}

/**
 * 特定媒体类型的配置状态
 */
export interface MediaTypeConfig {
  /** 最近使用的模型组合 (profileId:modelId) */
  modelCombo: string;
  /** 当前媒体类型的上下文开关状态 */
  includeContext?: boolean;
  /** 最近使用的参数快照 */
  params: {
    size: string;
    quality: string;
    style: string;
    negativePrompt: string;
    seed: number;
    steps: number;
    cfgScale: number;
    background: string;
    inputFidelity: "low" | "high";
    /** 流式预览图数量 (gpt-image-1/2 partial_images 参数，0 表示不预览) */
    partialImages?: number;
    duration: number; // 视频时长 (默认 5)
    // Suno (NewAPI) 专属
    suno_mode?: "simple" | "custom";
    mv?: string;
    tags?: string;
    title?: string;
    make_instrumental?: boolean;
    // TTS / Speech 专属
    audioConfig?: {
      voice?: string;
      responseFormat?: "mp3" | "wav" | "opus" | "aac";
      speed?: number;
    };
    instructions?: string;
    [key: string]: any;
  };
}

/**
 * 媒体生成会话配置
 */
export interface MediaGenerationConfig {
  /** 当前选中的媒体类型 */
  activeType: MediaTaskType;
  /** 是否包含上下文 (多轮对话) */
  includeContext: boolean;
  /** 各类型的独立配置 */
  types: Record<MediaTaskType, MediaTypeConfig>;
}

/**
 * 通用的 LLM 辅助任务配置 (如话题生成、提示词优化)
 */
export interface LlmTaskConfig {
  /** 模型配置 (profileId:modelId) */
  modelCombo: string;
  /** 提示词模板 */
  prompt: string;
  /** 温度 */
  temperature: number;
  /** 最大 token 数 */
  maxTokens: number;
  /** 自动触发阈值 (仅用于话题命名) */
  autoTriggerThreshold?: number;
  /** 上下文消息数 (仅用于话题命名) */
  contextMessageCount?: number;
}

export interface TopicNamingConfig extends LlmTaskConfig {
  /** 思考模型额外预留的输出预算 */
  thinkingTokenReserve: number;
  /** 命名请求优先关闭思考 */
  disableThinking: boolean;
}

/**
 * 提示词优化配置
 */
export interface PromptOptimizationConfig extends LlmTaskConfig {
  /** 优化时参考输入框中的图片附件 */
  includeReferenceImages: boolean;
  /** 按媒体类型区分的优化提示词模板 */
  promptsByType: Record<MediaTaskType, string>;
  /** 纯翻译模式的提示词模板 */
  translationPrompt: string;
  /** 提示词优化弹窗中“输出为目标语言”的默认目标语言 */
  defaultTargetLang: string;
  /** 提示词优化弹窗中的常用目标语言列表 */
  targetLangList: string[];
}

/**
 * Agent 调用媒体生成时的可见性与路由配置
 */
export interface AgentIntegrationConfig {
  /** 可见性模式：blacklist = 自动发现并排除指定模型；whitelist = 仅暴露指定模型 */
  visibilityMode: "blacklist" | "whitelist";
  /** 黑名单模式下，对 Agent 隐藏的 modelId 列表 */
  blacklistModelIds: string[];
  /** 白名单模式下，对 Agent 可见的 modelId 列表 */
  whitelistModelIds: string[];
  /** 标记为快速同步调用的 modelId 列表 */
  fastModelIds: string[];
  /** 同 modelId 多渠道可用时的 profileId 路由优先级 */
  profilePriority: string[];
  /** 追加到 Agent 方法描述末尾的模型参数说明，key 为 modelId */
  modelParamNotes: Record<string, string>;
}

/**
 * 生成结果入库前的标准媒体元数据写入配置
 */
export interface MediaMetadataWriteSettings {
  /** 是否写入标准媒体标签（如 MP3 ID3、WAV INFO） */
  enabled: boolean;
  /** 是否把当前全局用户档案名写入作者/艺术家字段 */
  includeUserAsAuthor: boolean;
  /** 是否把提示词写入备注字段 */
  includePromptComment: boolean;
  /** 是否在备注中包含模型与任务信息 */
  includeModelInfo: boolean;
}

/**
 * 媒体生成器全局设置
 */
export interface MediaGeneratorSettings {
  sheetPresets?: SheetPreset[];
  /** 话题生成配置 */
  topicNaming: TopicNamingConfig;
  /** 是否启用自动命名 */
  enableAutoNaming: boolean;
  /** 是否自动清理已完成的任务 */
  autoCleanCompleted: boolean;
  /** 生成成功后是否自动打开资产 */
  autoOpenAsset: boolean;
  /** 最大同时进行的任务数 */
  maxConcurrentTasks: number;
  /** 是否启用通知 */
  enableNotifications: boolean;
  /** 再次点击已展开的输入面板入口时的行为 */
  panelRepeatClickAction: InputPanelRepeatClickAction;
  /** 提示词优化配置 */
  promptOptimization: PromptOptimizationConfig;
  /** 左侧面板折叠状态 */
  leftCollapsed: boolean;
  /** 右侧面板折叠状态 */
  rightCollapsed: boolean;
  /** 翻译设置 */
  translation: TranslationConfig;
  /** 请求设置 */
  requestSettings: {
    /** 请求超时时间 (ms) */
    timeout: number;
    /** 生成结果远程媒体下载并入库的超时时间 (ms) */
    assetDownloadTimeout: number;
    /** 最大重试次数 */
    maxRetries: number;
  };
  /** 标准媒体元数据写入设置 */
  metadataWrite: MediaMetadataWriteSettings;
  /** Agent 集成配置 */
  agentConfig: AgentIntegrationConfig;
}

/**
 * 媒体生成会话索引项（轻量级，用于列表展示）
 */
export interface MediaSessionIndexItem {
  id: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  taskCount: number;
}

/**
 * 媒体生成会话详情（重型数据，按需加载）
 */
export interface GenerationSessionDetail {
  id: string;
  /** 标记会话类型 */
  type: "media-gen";
  /** 媒体生成专属配置 */
  generationConfig: MediaGenerationConfig;
  /** 节点池 (MediaMessage 列表) */
  nodes: Record<string, MediaMessage>;
  /** 根节点 ID */
  rootNodeId: string;
  /** 当前活跃叶子节点 ID */
  activeLeafId: string;
  /** 更新时间 */
  updatedAt: string;
  /** 输入框内容草稿 */
  sheetDraft?: SheetDraft;
  inputPrompt?: string;
  /** 输入框附件快照（已入库资产的元数据，重启/切会话时还原） */
  inputAttachments?: Asset[];
  /** 历史记录（撤销/重做栈，通常不持久化） */
  history?: any[];
  /** 历史记录索引 */
  historyIndex?: number;
}

/**
 * 媒体生成会话（完整对象，兼容旧代码）
 */
export interface GenerationSession
  extends MediaSessionIndexItem, GenerationSessionDetail {
  /** 兼容旧版字段 (可选，迁移后可移除) */
  messages?: MediaMessage[];
}

/**
 * 媒体生成会话索引
 */
export interface MediaSessionsIndex {
  version: string;
  currentSessionId: string | null;
  sessions: MediaSessionIndexItem[];
}

/**
 * 资产衍生数据中的生成信息
 * 存储于 AssetMetadata.derived["generation"]
 */
export interface AssetGenerationInfo extends SheetRecord {
  /** 任务ID */
  taskId: string;
  /** 提示词 */
  prompt: string;
  /** 负向提示词 */
  negativePrompt?: string;
  /** 模型ID */
  modelId: string;
  /** 核心参数快照 */
  params: Record<string, any>;
  /** 种子值 */
  seed?: number | string;
  /** 来源模块 */
  sourceModule: "media-generator";
  /** 生成时间 */
  timestamp: number;
}

/**
 * 媒体生成状态同步键
 */
export const MEDIA_GEN_STATE_KEYS = {
  INPUT_STATE: "media-gen-input-state" as const,
} as const;
