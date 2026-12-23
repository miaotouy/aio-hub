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

import type {
  JsonValue,
  LlmResponseChunk,
  MessagePart,
  MessagePartEvent,
} from "@aiohub/llm-core";
/**
 * 默认配置
 */
export const DEFAULT_TIMEOUT = 145000; // 145秒，不同于常规时间，用于排查是否是这里的超时

/**
 * 媒体生成默认超时时间（图片/视频/音频通常较慢）
 */
export const DEFAULT_MEDIA_TIMEOUT = 600000; // 600秒 (10分钟)

/**
 * 视频元数据（Gemini 特有）
 * 用于控制视频输入的处理方式
 */
export interface VideoMetadata {
  /** 视频剪辑开始时间（格式：MM:SS 或秒数字符串如 "1250s"） */
  startOffset?: string;
  /** 视频剪辑结束时间（格式：MM:SS 或秒数字符串如 "1570s"） */
  endOffset?: string;
  /** 采样帧率（每秒帧数），默认 1 FPS */
  fps?: number;
}

/**
 * LLM 请求的消息内容
 */
/**
 * 媒体内容的数据源定义
 */
export type MediaSource =
  | {
      /** 内联数据（Base64 字符串或二进制 Buffer） */
      type: "base64";
      media_type: string;
      data: string | ArrayBuffer | Uint8Array;
    }
  | {
      /** 通过文件服务（如 Gemini Files API）上传后获得的 URI */
      type: "file_uri";
      file_uri: string;
      mime_type: string;
    };

// =================================================================
// 定义不同类型的消息内容
// =================================================================

export interface TextContent {
  type: "text";
  text: string;
  /** Stable source identity for ordered chat history, stripped by adapters. */
  id?: string;
}

export interface ImageContent {
  type: "image";
  /** 图片数据（Base64 字符串或二进制 Buffer） */
  imageBase64: string | ArrayBuffer | Uint8Array;
  // 未来可以扩展 source 以支持 URL
}

export interface AudioContent {
  type: "audio";
  source: MediaSource;
}

export interface VideoContent {
  type: "video";
  source:
    MediaSource | { type: "video_asset"; assetId: string; mimeType: string };
  videoMetadata?: VideoMetadata;
}

export interface ToolUseContent {
  type: "tool_use";
  toolUseId: string;
  toolName: string;
  toolInput: Record<string, any>;
  /** Original argument string for replay, including malformed input. */
  rawArguments?: string;
}

export interface ToolResultContent {
  type: "tool_result";
  /** Must match the originating tool call ID. */
  toolResultId: string;
  /** Must match the originating function name when the provider requires it. */
  toolName?: string;
  toolResultContent: string | LlmMessageContent[];
  isError?: boolean;
}

/**
 * 文档类型（用于 PDF、TXT 等通用文件）
 */
export interface DocumentContent {
  type: "document";
  source: MediaSource;
}

/**
 * LLM 请求的消息内容 - 统一的、结构化的多模态内容格式
 */
export type LlmMessageContent =
  | TextContent
  | { type: "reasoning"; text: string; id?: string }
  | ImageContent
  | AudioContent
  | VideoContent
  | DocumentContent
  | ToolUseContent
  | ToolResultContent;

/**
 * Provider-owned reasoning state that may need exact replay in future turns.
 *
 * This is intentionally separate from reasoningContent:
 * - reasoningContent is display/search/export text.
 * - reasoningArtifacts are opaque API state and must not be rewritten.
 */
export interface LlmReasoningArtifact {
  channelTarget?: import("@aiohub/llm-core").ChannelTarget;
  provider: string;
  kind: string;
  replayPolicy: "always" | "with_tool_calls" | "never";
  payload: unknown;
  visibleText?: string;
}

/**
 * LLM 消息结构
 */
export interface LlmMessage {
  /** Diagnostic references, never serialised into provider payloads. */
  sourceKeys?: string[];
  /** Requested by an explicit System preset source, never inferred from text. */
  turnScopedSystem?: boolean;
  /** Tool attachments and injected user-role context continue the same user turn. */
  turnContinuation?: boolean;
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: string | LlmMessageContent[];
  /** Optional participant name used by providers that support named messages. */
  name?: string;
  /** Tool call ID for a top-level `role: "tool"` result message. */
  toolCallId?: string;
  /**
   * 推理内容（DeepSeek reasoning 等）
   * 在多轮对话中，如果存在工具调用，必须回传此内容
   */
  reasoningContent?: string;
  /**
   * Provider-owned reasoning state for exact replay.
   */
  reasoningArtifacts?: LlmReasoningArtifact[];
  /** Opaque provider state that must be replayed without interpretation. */
  metadata?: Record<string, unknown>;
  /**
   * 是否作为续写前缀 (DeepSeek / Claude Prefill)
   * 如果为 true，该消息必须是列表中的最后一条，且 role 通常为 assistant
   */
  prefix?: boolean;
}

/** 后台媒体队列和供应商轮询共用的进度快照。 */
export interface MediaProgressUpdate {
  /** queued 表示仍在等待本地后台槽位。 */
  status: "queued" | "generating" | "finishing";
  /** 0-100 进度百分比，provider 未提供时为 undefined */
  progress?: number;
  /** 面向用户的进度说明文本 */
  statusText?: string;
  /** 上游任务 ID（如 Ark task id），仅用于展示与诊断 */
  providerTaskId?: string;
}

/** 轮询型媒体任务的归一化状态 → 面向用户的进度说明文本 */
export const MEDIA_STATUS_TEXT: Record<string, string> = {
  queued: "任务已排队，等待上游处理...",
  running: "上游生成中...",
  succeeded: "生成完成，正在获取结果...",
};

/**
 * 将异步媒体任务快照归一化为进度回调载荷。
 * 接收带 id/status/progress 的任务快照（llm-core AsyncMediaTaskSnapshot 或其子集）。
 */
export function toMediaProgressUpdate(task: {
  id: string;
  status: string;
  progress?: number;
}): MediaProgressUpdate {
  return {
    status: task.status === "succeeded" ? "finishing" : "generating",
    progress: task.progress,
    statusText: MEDIA_STATUS_TEXT[task.status] ?? "上游处理中...",
    providerTaskId: task.id,
  };
}

/**
 * LLM 请求参数
 */
export interface LlmRequestOptions {
  /** Filled from the actual physical route by the request executor. */
  vcpRequest?: boolean;
  /** MiniMax cover preparation shares the selected music channel task. */
  musicAction?: "cover-preprocess";
  /** 渠道执行已确定用途时保留聊天协议。 */
  _forceChatMode?: boolean;
  profileId: string;
  modelId: string;
  /** 可选：显式指定 API Key，如果不提供则根据 profileId 自动选取 */
  apiKey?: string;
  /** 本次正文续写策略；在物理模型确定后应用。 */
  continuation?: Partial<import("./continuation").ContinuationSettings>;
  /** 完整的消息列表（包括 role 和 content），现已支持 system 角色 */
  messages?: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  /** 是否启用流式响应 */
  stream?: boolean;
  /** 流式响应回调 */
  onStream?: (chunk: string) => void;
  /** OpenAI-compatible response chunks, including intermediate upstream boundaries. */
  onResponseChunk?: (chunk: LlmResponseChunk) => void;
  /** 流式推理内容回调（DeepSeek reasoning 等） */
  onReasoningStream?: (chunk: string) => void;
  /** Ordered visible-content events. Takes precedence over string callbacks. */
  onMessagePart?: (event: MessagePartEvent) => void;
  /** 流式预览图回调 (OpenAI Responses gpt-image-2 特性) */
  onPartialImage?: (base64: string, index: number) => void;
  /** 异步媒体任务进度快照（轮询型视频/音乐生成上报） */
  onMediaProgress?: (update: MediaProgressUpdate) => void;
  /** 请求超时时间（毫秒），默认 60000 */
  timeout?: number;
  /** 用于中止请求的 AbortSignal */
  signal?: AbortSignal;
  /** 用于主动停止请求的唯一标识符 */
  requestId?: string;
  /** 是否静默记录请求错误（用于有明确降级路径的探测性请求） */
  suppressErrorLog?: boolean;
  /** 是否允许测试/探测请求绕过 profile 启用状态检查 */
  allowDisabledProfile?: boolean;
  /** 共享 Transport 观察器，用于探测等基础设施采集 TTFB */
  transportObserver?: import("@aiohub/llm-core").TransportObserver;
  /** Independent diagnostics lifecycle; callbacks must never alter request execution. */
  requestCapture?: (route: {
    actualProfileId: string;
    actualModelId: string;
    providerType: string;
    adapterId?: string;
    channelType?: string;
    executionOperation?: import("@aiohub/llm-core").LlmOperation;
    routeSource?: import("@aiohub/llm-core").ModelRouteSource;
  }) => {
    observer: import("@aiohub/llm-core").TransportObserver;
    complete(response: LlmResponse): void;
    error(error: unknown): void;
  };

  // --- 特种模型参数 ---
  /** Structured decision state and questionnaire; model identity comes from the channel binding. */
  decisionInput?: Omit<
    import("@aiohub/llm-core").SystemOneRequest,
    "model" | "requestId"
  >;
  /** 嵌入 (Embedding) 输入内容 */
  embeddingInput?: string | string[];
  /** 重排 (Rerank) 查询内容 */
  rerankQuery?: string;
  /** 重排最多返回的文档数量，默认覆盖全部输入。 */
  rerankTopN?: number;
  /** 重排 (Rerank) 待排序文档列表 */
  rerankDocuments?: string[] | Array<{ text: string; [key: string]: any }>;
  /**
   * 语音转写 (ASR/STT) 输入
   * 当模型具备 asr 能力时，走专用 /v1/audio/transcriptions 端点，
   * 而不是把音频塞进 chat 多模态消息。
   */
  transcriptionInput?: {
    audio: import("./transcription-types").TranscriptionAudioSource;
    language?: string;
    prompt?: string;
  };

  // OpenAI 兼容的高级参数
  /** Top-p 采样参数，介于 0 和 1 之间 */
  topP?: number;
  /** Top-k 采样参数（某些模型支持） */
  topK?: number;
  /** 频率惩罚，介于 -2.0 和 2.0 之间 */
  frequencyPenalty?: number;
  /** 存在惩罚，介于 -2.0 和 2.0 之间 */
  presencePenalty?: number;
  /** 重复惩罚，介于 0.0 和 2.0 之间 */
  repetitionPenalty?: number;
  /** 停止序列，最多 4 个 */
  stop?: string | string[];
  /** 生成的响应数量 */
  n?: number;
  /** 随机种子，用于确定性采样 */
  seed?: number;
  /** 是否返回 logprobs */
  logprobs?: boolean;
  /** 返回的 top logprobs 数量（0-20） */
  topLogprobs?: number;
  /** 响应格式配置 */
  responseFormat?: {
    type: "text" | "json_object" | "json_schema";
    json_schema?: {
      name: string;
      schema: Record<string, any>;
      strict?: boolean;
    };
  };
  /** Workbench result field; encoded and extracted after physical model selection. */
  textResult?: import("./text-result").TextResultContract;
  /** 专用 JSON 结果，非流式；调用方校验领域字段。 */
  jsonResult?: import("./text-result").JsonResultContract;
  /** Chat orchestration owns this request's declarations and message replay. */
  managedNativeTools?:
    | "openai-chat-completions"
    | "openai-responses"
    | "anthropic-messages"
    | "gemini-generate-content";
  /** Internal summary requests retain declarations while pausing managed calls. */
  disableManagedToolCalls?: boolean;
  /** Chat owns the tool format and has not selected native declarations. */
  omitNativeToolParameters?: boolean;
  /** Read-only VCP stream projection, confined to Chat Completions. */
  hostedVcpCalls?: boolean;
  /** 工具列表（函数调用） */
  tools?: Array<{
    type: "function";
    function: {
      name: string;
      description?: string;
      parameters?: Record<string, any>;
      strict?: boolean;
    };
  }>;
  /** 工具选择策略 */
  toolChoice?:
    | "none"
    | "auto"
    | "required"
    | { type: "function"; function: { name: string } };
  /** 是否启用并行工具调用 */
  parallelToolCalls?: boolean;
  /** 流式选项 */
  streamOptions?: {
    includeUsage?: boolean;
  };
  /** 用户标识符 */
  user?: string;
  /** 标记偏差配置 */
  logitBias?: Record<string, number>;
  /** 补全中可生成的最大标记数（替代 maxTokens） */
  maxCompletionTokens?: number;
  /** 是否存储输出用于模型蒸馏 */
  store?: boolean;
  /** OpenAI Responses: 是否在服务器端保留对话状态 */
  responsesStore?: boolean;
  /** OpenAI Responses: 期望的流式预览图数量 (0-3) */
  partialImages?: number;
  /** OpenAI Responses: 输入忠实度 (low | high) */
  inputFidelity?: "low" | "high";
  /** OpenAI Responses: 包含的响应内容类型 (如 ["reasoning.encrypted_content"]) */
  include?: string[];
  /** o系列模型的推理工作约束 */
  reasoningEffort?: string;
  thinkingConfigType?: "none" | "switch" | "budget" | "effort";
  /** 是否启用思考模式 */
  thinkingEnabled?: boolean;
  /** 是否包含思考内容（Gemini 特有） */
  includeThoughts?: boolean;
  /** 思考预算 Token 数 */
  thinkingBudget?: number;
  /** 元数据键值对 */
  metadata?: Record<string, string>;
  /**
   * LLM Inspector 内部监控上下文（仅前端使用，绝不会透传到上游 LLM API）
   *
   * 注意：**不能复用 `metadata` 字段** — 该字段已被 OpenAI/Anthropic 的
   * `metadata` API 参数占用，混用会污染 LLM 请求。本字段由 `useLlmRequest`
   * 自动补全 profileId/modelId/requestId，并由 `fetchWithTimeout` 在
   * `inspectorHookRegistry.triggerRequest` 时塞入 `InspectorRequestEvent.metadata`。
   * 同时它已加入 `KNOWN_NON_MODEL_OPTIONS_KEYS` 与 `cleanPayload` 的禁用列表，
   * 确保不会被透传到 API 请求体。
   */
  inspectorContext?: {
    logicalRequestId?: string;
    channelAttempt?: number;
    logicalProfileId?: string;
    logicalModelId?: string;
    sessionId?: string;
    toolName?: string;
    purpose?: string;
  };
  /** 额外的请求体参数（透传给 API） */
  extraBody?: Record<string, any>;
  /** 兼容调用方网络提示；桌面实际连接策略由后台网络偏好提供。 */
  networkStrategy?: "auto" | "proxy" | "native";
  /** 请求包含本地文件引用，由桌面 Bun 或移动原生传输展开。 */
  hasLocalFile?: boolean;
  /** 兼容调用方的后台传输提示。 */
  forceProxy?: boolean;
  /** 放宽证书校验 */
  relaxIdCerts?: boolean;
  /** 强制 HTTP/1.1 */
  http1Only?: boolean;
  /** 输出模态类型 */
  modalities?: Array<"text" | "audio">;
  /** 预测输出配置 */
  prediction?: {
    type: "content";
    content:
      | string
      | Array<{
          type: "text";
          text: string;
        }>;
  };
  /** 音频输出参数 */
  audio?: {
    voice:
      | "alloy"
      | "ash"
      | "ballad"
      | "coral"
      | "echo"
      | "fable"
      | "nova"
      | "onyx"
      | "sage"
      | "shimmer";
    format: "wav" | "mp3" | "flac" | "opus" | "pcm16";
  };
  /** 服务层级 */
  serviceTier?: "auto" | "default" | "flex";
  /** 是否启用联网搜索（统一开关，各 Provider 自动适配格式） */
  webSearchEnabled?: boolean;
  /** 网络搜索选项（OpenAI 高级配置） */
  webSearchOptions?: {
    searchContextSize?: "low" | "medium" | "high";
    userLocation?: {
      approximate: {
        city?: string;
        country?: string;
        region?: string;
        timezone?: string;
        type: "approximate";
      };
    };
  };

  // ===== Claude 特有参数 =====
  /** Claude: 停止序列 */
  stopSequences?: string[];
  /** Claude: 元数据（用户ID等） */
  claudeMetadata?: {
    user_id?: string;
  };
}

/**
 * 媒体生成通用选项
 */
export interface MediaGenerationOptions extends Omit<
  LlmRequestOptions,
  "responseFormat"
> {
  /** Explicit media intent, independent of the order of a model's capabilities. */
  mediaOperation?: import("../shared/runtime/media-generation").MediaOperation;
  /** 单次生成的提示词，若提供则自动包装为 user 消息 */
  prompt?: string;
  /** 负面提示词 (Negative Prompt) */
  negativePrompt?: string;
  /** 随机种子 (Seed) */
  seed?: number;
  /** 重复惩罚 */
  repetitionPenalty?: number;
  /** Images 协议显式参数，独立于工作台参数与内部扩展。 */
  providerParams?: Record<string, JsonValue>;
  outputFormat?: string;
  /** 生成数量 (OpenAI n) */
  n?: number;
  /** 分辨率 (e.g., "1024x1024", "1K", "2K", "720p", "1080p") */
  size?: string;
  /** 质量级别 (standard, hd, low, high) */
  quality?: string;
  /** 风格控制 (vivid, natural, cinematic, etc.) */
  style?: string;
  /** 响应格式 (url, b64_json) */
  responseFormat?: "url" | "b64_json" | string | Record<string, any>; // 覆盖基类的响应格式，支持更广泛的媒体格式
  /** 分辨率级别 (Gemini Veo: 720p, 1080p, 4k) */
  resolution?: string;
  /** 宽高比 (e.g., "1:1", "16:9", "9:16") */
  aspectRatio?: string;
  /** 引导系数 (CFG Scale / Guidance Scale) */
  guidanceScale?: number;
  /** 推理步数 (Inference Steps) */
  numInferenceSteps?: number;
  /** 提示词增强开关 (Prompt Enhancement) */
  promptEnhancement?: boolean;
  /** 安全过滤等级 (Safety Setting: block_none, block_few, etc.) */
  safetySetting?: string;
  /** 是否生成视频音频轨或背景音乐 */
  generateAudio?: boolean;
  /** 是否添加水印 */
  watermark?: boolean;
  /** 是否固定镜头 */
  cameraFixed?: boolean;
  /** 运动幅度 / 动态强度 */
  movementAmplitude?: string;
  /** 输入忠实度 (OpenAI input_fidelity: low | high) */
  inputFidelity?: "low" | "high";
  /** 视频时长 (秒) */
  durationSeconds?: number;
  /** 蒙版图片 (用于局部重绘，Base64 或 URL) */
  mask?: string;
  /** 参考附件 (用于以图生图、参考图引导) */
  inputAttachments?: Array<{
    /** 远程 URL (如果模型支持) */
    url?: string;
    /** Base64 Data URL (由前端预处理) */
    b64?: string;
    type: "image" | "video" | "audio" | "mask";
    role?: "reference" | "first_frame" | "last_frame";
    path?: string;
    mimeType?: string;
    id?: string;
    name?: string;
    size?: number;
  }>;
  /** 音频控制 */
  audioConfig?: {
    voice?: string;
    speed?: number;
    pitch?: number;
    responseFormat?: "mp3" | "wav" | "opus" | "aac";
  };
  /** 扩展透传参数 */
  params?: Record<string, any>;
}

/**
 * URL 引用注释（网络搜索工具）
 */
export interface UrlCitation {
  type: "url_citation";
  urlCitation: {
    startIndex: number;
    endIndex: number;
    url: string;
    title: string;
  };
}

/**
 * 文件引用注释（文件搜索工具）
 */
export interface FileCitation {
  type: "file_citation";
  fileCitation: {
    startIndex: number;
    endIndex: number;
    fileId: string;
    quote?: string;
  };
}

/**
 * 注释类型联合
 */
export type Annotation = UrlCitation | FileCitation;

/**
 * LLM 响应结果
 */
export interface LlmResponse {
  reasoningRemovals?: import("@aiohub/llm-core").ReasoningRemovals;
  reasoningRemovalItems?: import("@aiohub/llm-core").ReasoningRemovalItem[];
  /** Present only for desktop workbench media tasks; raw output remains in the Worker. */
  generatedAssets?: import("../shared/runtime/media-generation").MediaAssetResult;
  musicCoverPreprocess?: import("./adapters/minimax-music/types").CoverPreprocessResponse;
  /** Provider discovery response owned by a channel task. */
  modelList?: import("@aiohub/llm-core").ModelListResponse;
  /** Structured decision response alongside the common execution attribution. */
  decision?: import("@aiohub/llm-core").SystemOneResponse;
  /** 专用语音转写结果，与 content 中的正文一同保留。 */
  transcription?: import("./transcription-types").TranscriptionResponse;
  channelExecution?: import("@aiohub/llm-core").ChannelExecution;
  content: string;
  parts?: MessagePart[];
  /** 归一化的重排分数与原文档索引。 */
  rerank?: import("@aiohub/llm-core").RerankResponse;
  usage?: import("@aiohub/llm-core").TokenUsage;
  providerUsage?: import("@aiohub/llm-core").TokenUsage;
  estimatedUsage?: import("@aiohub/llm-core").TokenUsage;

  /** 是否为流式响应 */
  isStream?: boolean;
  /** 模型的拒绝消息（如果模型拒绝响应） */
  refusal?: string | null;
  /** 停止原因 */
  finishReason?:
    | "stop"
    | "length"
    | "content_filter"
    | "tool_calls"
    | "function_call"
    | "end_turn"
    | "max_tokens"
    | "stop_sequence"
    | "tool_use"
    | "incomplete"
    | null;
  rawFinishReason?: string;
  /** 停止序列（Claude） */
  stopSequence?: string | null;
  /** 工具调用结果（函数调用） */
  toolCalls?: Array<{
    id: string;
    /** Local-only correlation ID when the provider omitted an ID. */
    syntheticId?: true;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
  /** Logprobs 信息 */
  logprobs?: {
    content: Array<{
      token: string;
      logprob: number;
      bytes: number[] | null;
      topLogprobs: Array<{
        token: string;
        logprob: number;
        bytes: number[] | null;
      }>;
    }> | null;
    /** 拒绝的logprobs信息 */
    refusal?: Array<{
      token: string;
      logprob: number;
      bytes: number[] | null;
      topLogprobs: Array<{
        token: string;
        logprob: number;
        bytes: number[] | null;
      }>;
    }> | null;
  };
  /** 推理内容（DeepSeek reasoning 模式） */
  reasoningContent?: string;
  /** Provider-owned reasoning state for exact replay in later turns. */
  reasoningArtifacts?: LlmReasoningArtifact[];
  /** 消息注释（如网络搜索的URL引用、文件搜索的文件引用） */
  annotations?: Annotation[];
  /** 音频响应数据 */
  audio?: {
    id: string;
    data: string | ArrayBuffer;
    transcript: string;
    expiresAt: number;
  };
  /** 系统指纹 */
  systemFingerprint?: string;
  /** 使用的服务层级 */
  serviceTier?: string;
  /** 模型重写后的提示词 */
  revisedPrompt?: string;
  /** 实际使用的种子值 */
  seed?: number;
  /** 任务进度 (0-100) */
  progress?: number;
  /** 模型思维链 (Gemini Thought) */
  thought?: string;
  /** 性能指标 (硅基 timings 等) */
  timings?: Record<string, any>;
  /** 生成的图片列表 */
  images?: Array<{
    outputRef?: import("../background-runtime/channel-output-protocol").ChannelOutputRef;
    url?: string;
    b64_json?: string | ArrayBuffer;
    revisedPrompt?: string;
    mimeType?: string;
  }>;
  /** 生成的视频列表 */
  videos?: Array<{
    outputRef?: import("../background-runtime/channel-output-protocol").ChannelOutputRef;
    url?: string;
    b64_json?: string | ArrayBuffer;
    id?: string;
    status?: "pending" | "processing" | "completed" | "failed";
    thumbnailUrl?: string;
  }>;
  /** 生成的音频列表 */
  audios?: Array<{
    outputRef?: import("../background-runtime/channel-output-protocol").ChannelOutputRef;
    url?: string;
    b64_json?: string | ArrayBuffer;
    format?: string;
    duration?: number;
  }>;
  /** 降级兼容：生成的音频数据 (Base64 或二进制) */
  audioData?: string | ArrayBuffer;
  /** Internal task transport references; desktop consumers receive materialized media. */
  outputEnvelopeRef?: import("../background-runtime/channel-output-protocol").ChannelOutputRef;
  chatAudioDataRef?: import("../background-runtime/channel-output-protocol").ChannelOutputRef;
  audioDataRef?: import("../background-runtime/channel-output-protocol").ChannelOutputRef;
}
