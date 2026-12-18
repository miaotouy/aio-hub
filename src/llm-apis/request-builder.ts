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

/**
 * LLM API 请求构建辅助模块
 *
 * 该模块包含用于将内部统一的 LlmRequestOptions 格式转换为
 * 各个 LLM API 提供商特定格式的通用辅助函数。
 *
 * 设计原则：
 * - 提取通用逻辑，减少代码重复
 * - 保持灵活性，各 API 模块可根据需要进一步定制
 * - 不强制统一所有差异，尊重各 API 的独特性
 */

import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  limitOutputTokens,
  isSamplingParameterUnsupported,
} from "@aiohub/llm-core";
import { isAggregateChannelType } from "@aiohub/llm-core";
import type {
  LlmMessageContent,
  LlmRequestOptions,
  MediaGenerationOptions,
} from "./types";
import type { LlmProfile, LlmModelInfo } from "../types/llm-profiles";
import { getProviderTypeInfo } from "../config/llm-providers";

/**
 * 模型家族类型
 * 用于识别模型所属的 API 风格/家族，以便应用正确的参数格式
 */
export type ModelFamily =
  | "openai" // OpenAI 及其兼容格式
  | "claude" // Anthropic Claude 系列
  | "gemini" // Google Gemini/Gemma 系列
  | "cohere" // Cohere Command 系列
  | "deepseek" // DeepSeek 系列
  | "qwen" // 通义千问系列
  | "xai" // xAI Grok 系列
  | "unknown"; // 未知/通用

/**
 * 解析后的消息内容结构
 * 将 LlmMessageContent[] 解析为分类的各个部分，便于后续转换
 */
export interface ParsedMessageContent {
  /** 所有文本部分 */
  textParts: Array<{ text: string; cacheControl?: any }>;
  /** 所有图片部分 */
  imageParts: Array<{
    base64: string | ArrayBuffer | Uint8Array;
    mimeType?: string;
    cacheControl?: any;
  }>;
  /** 所有工具使用部分 */
  toolUseParts: Array<{
    id: string;
    name: string;
    input: Record<string, any>;
    rawArguments?: string;
  }>;
  /** 所有工具结果部分 */
  toolResultParts: Array<{
    id: string;
    name?: string;
    content: string | LlmMessageContent[];
    isError?: boolean;
  }>;
  /** 所有文档部分 */
  documentParts: Array<{ source: Record<string, any> }>;
  /** 所有音频部分 */
  audioParts: Array<{ source: Record<string, any> }>;
  /** 所有视频部分 */
  videoParts: Array<{
    source: Record<string, any>;
    videoMetadata?: Record<string, any>;
  }>;
}

/**
 * 解析消息内容数组
 * 将 LlmMessageContent[] 解析为分类的各个部分
 *
 * @param messages - 要解析的消息内容数组
 * @returns 解析后的消息内容结构
 */
export function parseMessageContents(
  messages: LlmMessageContent[]
): ParsedMessageContent {
  const result: ParsedMessageContent = {
    textParts: [],
    imageParts: [],
    toolUseParts: [],
    toolResultParts: [],
    documentParts: [],
    audioParts: [],
    videoParts: [],
  };

  for (const msg of messages) {
    switch (msg.type) {
      case "text":
        if (msg.text) {
          result.textParts.push({ text: msg.text });
        }
        break;

      case "image":
        if (msg.imageBase64) {
          result.imageParts.push({
            base64: msg.imageBase64,
            mimeType: inferImageMimeType(msg.imageBase64), // 自动推断 MIME 类型
          });
        }
        break;

      case "tool_use":
        if (msg.toolUseId && msg.toolName) {
          result.toolUseParts.push({
            id: msg.toolUseId,
            name: msg.toolName,
            input: msg.toolInput || {},
            rawArguments: msg.rawArguments,
          });
        }
        break;

      case "tool_result":
        if (msg.toolResultId) {
          result.toolResultParts.push({
            id: msg.toolResultId,
            name: msg.toolName,
            content: msg.toolResultContent || "",
            isError: msg.isError,
          });
        }
        break;

      case "document":
        if (msg.source) {
          result.documentParts.push({ source: msg.source });
        }
        break;

      case "audio":
        if (msg.source) {
          result.audioParts.push({ source: msg.source });
        }
        break;

      case "video":
        if (msg.source) {
          result.videoParts.push({
            source: msg.source,
            videoMetadata: msg.videoMetadata,
          });
        }
        break;
    }
  }

  return result;
}

/**
 * 通用的工具定义结构
 * 代表从 LlmRequestOptions.tools 中提取的标准化工具信息
 */
export interface CommonToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, any>;
  strict?: boolean;
}

/**
 * 从 LlmRequestOptions 中提取工具定义
 *
 * @param tools - LlmRequestOptions 中的工具数组
 * @returns 标准化的工具定义数组，如果没有工具则返回 undefined
 */
export function extractToolDefinitions(
  tools?: LlmRequestOptions["tools"]
): CommonToolDefinition[] | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }

  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters || {
      type: "object",
      properties: {},
    },
    strict: tool.function.strict,
  }));
}

/**
 * 通用参数集合
 * 从 LlmRequestOptions 中提取的常见参数
 */
export interface CommonParameters {
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  repetitionPenalty?: number;
  seed?: number;
  stop?: string | string[];
}

/**
 * 从 LlmRequestOptions 中提取通用参数
 *
 * @param options - LLM 请求选项
 * @returns 标准化的通用参数对象
 */
export function extractCommonParameters(
  options: LlmRequestOptions
): CommonParameters {
  const params: CommonParameters = {};

  if (options.temperature !== undefined) {
    params.temperature = options.temperature;
  }
  if (options.topP !== undefined) {
    params.topP = options.topP;
  }
  if (options.topK !== undefined) {
    params.topK = options.topK;
  }
  if (options.maxTokens !== undefined) {
    params.maxTokens = options.maxTokens;
  }
  if (options.frequencyPenalty !== undefined) {
    params.frequencyPenalty = options.frequencyPenalty;
  }
  if (options.presencePenalty !== undefined) {
    params.presencePenalty = options.presencePenalty;
  }
  if (options.repetitionPenalty !== undefined) {
    params.repetitionPenalty = options.repetitionPenalty;
  }
  if (options.seed !== undefined) {
    params.seed = options.seed;
  }
  if (options.stop !== undefined) {
    params.stop = options.stop;
  }

  return params;
}

/**
 * 工具选择策略类型
 */
export type ToolChoiceType =
  "auto" | "none" | "required" | { functionName: string };

/**
 * 解析工具选择策略
 * 将 LlmRequestOptions.toolChoice 转换为标准化格式
 *
 * @param toolChoice - LlmRequestOptions 中的工具选择策略
 * @returns 标准化的工具选择类型
 */
export function parseToolChoice(
  toolChoice?: LlmRequestOptions["toolChoice"]
): ToolChoiceType | undefined {
  if (!toolChoice) {
    return undefined;
  }

  if (typeof toolChoice === "string") {
    return toolChoice as "auto" | "none" | "required";
  }

  if (toolChoice.type === "function") {
    return { functionName: toolChoice.function.name };
  }

  return undefined;
}

/**
 * 合并对话历史和当前消息
 * 这是许多 API 都需要的常见操作
 *
 * @param currentMessages - 当前要发送的消息
 * @param conversationHistory - 对话历史
 * @returns 合并后的完整消息数组
 */
export function mergeConversationHistory(
  currentMessages: LlmMessageContent[],
  conversationHistory?: Array<{
    role: "user" | "assistant";
    content: string | LlmMessageContent[];
  }>
): Array<{
  role: "user" | "assistant";
  content: string | LlmMessageContent[];
}> {
  const messages: Array<{
    role: "user" | "assistant";
    content: string | LlmMessageContent[];
  }> = [];

  // 添加历史消息
  if (conversationHistory && conversationHistory.length > 0) {
    messages.push(...conversationHistory);
  }

  // 添加当前消息
  if (currentMessages.length > 0) {
    messages.push({
      role: "user",
      content: currentMessages,
    });
  }

  return messages;
}

/**
 * 推断图片的 MIME 类型
 * 基于 base64 数据头或文件扩展名
 *
 * @param base64Data - base64 编码的图片数据
 * @param fileExt - 可选的文件扩展名
 * @returns MIME 类型字符串
 */
export function inferImageMimeType(
  base64Data?: string | ArrayBuffer | Uint8Array,
  fileExt?: string
): string {
  // 根据文件扩展名推测
  if (fileExt) {
    const extMap: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      bmp: "image/bmp",
      svg: "image/svg+xml",
    };
    const ext = fileExt.toLowerCase().replace(".", "");
    if (extMap[ext]) return extMap[ext];
  }

  // 根据数据头推测
  if (base64Data) {
    if (typeof base64Data === "string") {
      const header = base64Data.substring(0, 20);
      if (header.startsWith("iVBOR")) return "image/png";
      if (header.startsWith("/9j/")) return "image/jpeg";
      if (header.startsWith("R0lGO")) return "image/gif";
      if (header.startsWith("UklGR")) return "image/webp";
    } else {
      // 处理二进制数据头
      const bytes =
        base64Data instanceof Uint8Array
          ? base64Data
          : new Uint8Array(
              base64Data instanceof ArrayBuffer
                ? base64Data
                : (base64Data as any).buffer
            );

      if (bytes.length > 4) {
        // PNG: 89 50 4E 47
        if (
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47
        )
          return "image/png";
        // JPEG: FF D8 FF
        if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
          return "image/jpeg";
        // GIF: 47 49 46 38
        if (
          bytes[0] === 0x47 &&
          bytes[1] === 0x49 &&
          bytes[2] === 0x46 &&
          bytes[3] === 0x38
        )
          return "image/gif";
      }
    }
  }

  return "image/png"; // 默认
}

/**
 * 推断媒体的 MIME 类型（支持图片、音频、视频、文档）
 * 基于 base64 数据头或文件扩展名
 * 这是 inferImageMimeType 的扩展版本，支持更多媒体类型
 *
 * @param base64Data - base64 编码的媒体数据
 * @param fileExt - 可选的文件扩展名
 * @returns MIME 类型字符串
 */
export function inferMediaMimeType(
  base64Data?: string | ArrayBuffer | Uint8Array,
  fileExt?: string
): string {
  // 首先尝试推断图片类型
  const imageMimeType = inferImageMimeType(base64Data, fileExt);

  // 如果不是默认的 image/png，说明已经成功识别了图片类型
  if (imageMimeType !== "image/png" || !fileExt) {
    return imageMimeType;
  }

  // 扩展支持音频、视频等其他媒体类型
  if (fileExt) {
    const extMap: Record<string, string> = {
      // 音频
      mp3: "audio/mpeg",
      wav: "audio/wav",
      ogg: "audio/ogg",
      aac: "audio/aac",
      flac: "audio/flac",
      // 视频
      mp4: "video/mp4",
      mpeg: "video/mpeg",
      mov: "video/quicktime",
      avi: "video/x-msvideo",
      webm: "video/webm",
      // 文档
      pdf: "application/pdf",
    };
    const ext = fileExt.toLowerCase().replace(".", "");
    if (extMap[ext]) return extMap[ext];
  }

  // 如果都没匹配到，返回默认值
  return imageMimeType;
}

/**
 * 构建 Base64 Data URL
 * 将 base64 数据和 MIME 类型组合成标准的 Data URL 格式
 *
 * @param base64Data - base64 编码的数据
 * @param mimeType - MIME 类型，如果未提供则自动推断
 * @param options - 附加选项，如是否只需要原始 Base64
 * @returns Data URL 字符串或特殊标记对象
 */
export function buildBase64DataUrl(
  data: string | ArrayBuffer | Uint8Array,
  mimeType?: string,
  options: { rawBase64?: boolean } = {}
): string {
  // 劫持检测：如果是本地文件协议，构建带 data URL 前缀的格式
  // 后端代理会在字符串中查找 local-file:// 并替换为实际的 base64 数据
  // 这样 OpenAI 的 image_url.url 会得到完整的 data URL 格式
  if (typeof data === "string" && data.startsWith("local-file://")) {
    if (mimeType) {
      return `data:${mimeType};base64,${data}`;
    }
    return data;
  }

  // 如果是二进制数据，我们不在这里处理 Base64 转换（避免阻塞主线程）
  // 而是返回一个特殊的标记格式，让后端的异步序列化 Worker 处理
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    const finalMimeType = mimeType || "application/octet-stream";
    return {
      __AIO_ASSET_TYPE__: "data_url",
      mimeType: finalMimeType,
      data: data,
      rawBase64: options.rawBase64,
    } as any;
  }

  // 如果只需要原始 Base64
  if (options.rawBase64) {
    if (typeof data === "string") {
      return data.startsWith("data:") ? data.split(",")[1] : data;
    }
    return data as any;
  }

  // 如果已经是字符串但没有前缀，且提供了 mimeType，则补全前缀
  // 优化：对于超大字符串，避免在主线程进行字符串拼接（产生内存拷贝）
  // 而是返回标记，让 Worker 处理拼接
  if (typeof data === "string" && !data.startsWith("data:") && mimeType) {
    // 如果字符串很小（< 1MB），直接拼接即可，没必要走 Worker 标记
    if (data.length < 1024 * 1024) {
      return `data:${mimeType};base64,${data}`;
    }
    return {
      __AIO_ASSET_TYPE__: "data_url",
      mimeType: mimeType,
      data: data,
      rawBase64: options.rawBase64,
    } as any;
  }

  const finalMimeType = mimeType || inferImageMimeType(data as string);
  if (typeof data === "string" && data.startsWith("data:")) {
    return data;
  }

  // 同样对大字符串应用优化
  if (typeof data === "string" && data.length >= 1024 * 1024) {
    return {
      __AIO_ASSET_TYPE__: "data_url",
      mimeType: finalMimeType,
      data: data,
      rawBase64: options.rawBase64,
    } as any;
  }

  return `data:${finalMimeType};base64,${data}`;
}

/**
 * 获取模型所属的家族
 * 完全基于元数据系统判断，不再硬编码字符串匹配
 *
 * @param modelId - 模型 ID
 * @param provider - 提供商标识（可选）
 * @returns 模型家族类型
 */
export function getModelFamily(
  _modelId: string,
  provider?: string,
  model?: LlmModelInfo
): ModelFamily {
  if (model?.apiFamily && model.apiFamily !== "unknown") return model.apiFamily;
  // The persisted model apiFamily is authoritative; legacy/temporary models fall back to provider.
  if (provider) {
    const lowerProvider = provider.toLowerCase();
    if (lowerProvider === "anthropic" || lowerProvider === "claude")
      return "claude";
    if (
      lowerProvider === "google" ||
      lowerProvider === "gemini" ||
      lowerProvider === "vertexai"
    )
      return "gemini";
    if (lowerProvider === "openai") return "openai";
    if (lowerProvider === "cohere") return "cohere";
    if (lowerProvider === "deepseek") return "deepseek";
    if (lowerProvider === "qwen" || lowerProvider === "alibaba") return "qwen";
    if (lowerProvider === "xai") return "xai";
  }
  return "unknown";
}

/**
 * 判断是否为 Claude 系列模型
 * 基于统一的 getModelFamily 函数
 */
export function isClaudeModel(modelId: string, provider?: string): boolean {
  return getModelFamily(modelId, provider) === "claude";
}

/**
 * 判断是否为 OpenAI 系列模型
 * 基于统一的 getModelFamily 函数
 */
export function isOpenAIModel(modelId: string, provider?: string): boolean {
  return getModelFamily(modelId, provider) === "openai";
}

/** 渠道参数过滤与思考预算联动共用同一份协议支持表。 */
export function getProfileSupportedParameters(profile: LlmProfile) {
  const providerInfo = getProviderTypeInfo(profile.type);
  const channelInfo =
    profile.type === "openai-compatible" &&
    profile.channelType &&
    isAggregateChannelType(profile.channelType)
      ? getProviderTypeInfo(profile.channelType)
      : undefined;
  return channelInfo?.supportedParameters ?? providerInfo?.supportedParameters;
}

/**
 * 根据 Profile 和 Model 配置智能过滤 LLM 参数
 *
 * 双重过滤策略：
 * 1. 根据 Provider 的 supportedParameters 过滤（API 层面支持）
 * 2. 根据 Model 的 capabilities 过滤（模型能力层面支持）
 *
 * @param options - 完整的 LLM 请求选项
 * @param profile - LLM Profile 配置
 * @param model - 模型信息（可选，如果提供则进行更精确的过滤）
 * @returns 过滤后的参数对象
 */
export function filterParametersByCapabilities(
  options: LlmRequestOptions | MediaGenerationOptions,
  profile: LlmProfile,
  model?: LlmModelInfo
): Partial<LlmRequestOptions | MediaGenerationOptions> {
  const supported = getProfileSupportedParameters(profile);
  const capabilities = model?.capabilities;
  const modelFamily = getModelFamily(
    options.modelId,
    model?.provider ?? profile.type,
    model
  );

  const filtered: Partial<LlmRequestOptions | MediaGenerationOptions> = {};

  // 核心参数始终保留
  filtered.modelId = options.modelId;
  filtered.messages = options.messages;

  // 媒体生成参数透传
  const mediaOptions = options as MediaGenerationOptions;
  if (mediaOptions.mediaOperation === "image" || mediaOptions.providerParams) {
    // 兼容渠道也要使用导出预检时的图片数量。
    if (mediaOptions.n !== undefined) filtered.n = mediaOptions.n;
    if (mediaOptions.providerParams)
      (filtered as MediaGenerationOptions).providerParams =
        mediaOptions.providerParams;
  }
  if (mediaOptions.prompt)
    (filtered as MediaGenerationOptions).prompt = mediaOptions.prompt;
  if (mediaOptions.negativePrompt)
    (filtered as MediaGenerationOptions).negativePrompt =
      mediaOptions.negativePrompt;
  if (mediaOptions.size)
    (filtered as MediaGenerationOptions).size = mediaOptions.size;
  if (mediaOptions.aspectRatio)
    (filtered as MediaGenerationOptions).aspectRatio = mediaOptions.aspectRatio;
  if (mediaOptions.resolution)
    (filtered as MediaGenerationOptions).resolution = mediaOptions.resolution;
  if (mediaOptions.guidanceScale)
    (filtered as MediaGenerationOptions).guidanceScale =
      mediaOptions.guidanceScale;
  if (mediaOptions.numInferenceSteps)
    (filtered as MediaGenerationOptions).numInferenceSteps =
      mediaOptions.numInferenceSteps;
  if (mediaOptions.promptEnhancement !== undefined)
    (filtered as MediaGenerationOptions).promptEnhancement =
      mediaOptions.promptEnhancement;
  if (mediaOptions.safetySetting)
    (filtered as MediaGenerationOptions).safetySetting =
      mediaOptions.safetySetting;
  if (mediaOptions.generateAudio !== undefined)
    (filtered as MediaGenerationOptions).generateAudio =
      mediaOptions.generateAudio;
  if (mediaOptions.watermark !== undefined)
    (filtered as MediaGenerationOptions).watermark = mediaOptions.watermark;
  if (mediaOptions.cameraFixed !== undefined)
    (filtered as MediaGenerationOptions).cameraFixed = mediaOptions.cameraFixed;
  if (mediaOptions.movementAmplitude)
    (filtered as MediaGenerationOptions).movementAmplitude =
      mediaOptions.movementAmplitude;
  if (mediaOptions.params)
    (filtered as MediaGenerationOptions).params = mediaOptions.params;
  if (mediaOptions.audioConfig)
    (filtered as MediaGenerationOptions).audioConfig = mediaOptions.audioConfig;
  if (mediaOptions.mask)
    (filtered as MediaGenerationOptions).mask = mediaOptions.mask;
  if (mediaOptions.inputAttachments)
    (filtered as MediaGenerationOptions).inputAttachments =
      mediaOptions.inputAttachments;
  if (mediaOptions.durationSeconds)
    (filtered as MediaGenerationOptions).durationSeconds =
      mediaOptions.durationSeconds;
  if (mediaOptions.inputFidelity)
    (filtered as MediaGenerationOptions).inputFidelity =
      mediaOptions.inputFidelity;

  filtered.stream = options.stream;
  filtered.onStream = options.onStream;
  filtered.onResponseChunk = options.onResponseChunk;
  filtered.streamOptions = options.streamOptions;
  filtered.onReasoningStream = options.onReasoningStream;
  filtered.onMessagePart = options.onMessagePart;
  filtered.signal = options.signal;
  filtered.timeout = options.timeout;

  // 如果没有 provider 配置，保守策略：保留所有参数
  if (!supported) {
    return { ...options };
  }

  // ===== 基础采样参数（大多数 provider 都支持） =====
  if (supported.temperature && options.temperature !== undefined) {
    filtered.temperature = options.temperature;
  }
  if (
    supported.maxTokens &&
    (options.maxTokens !== undefined ||
      (modelFamily === "claude" && options.maxCompletionTokens === undefined))
  ) {
    filtered.maxTokens = limitOutputTokens(
      options.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      model?.tokenLimits?.output
    );
  }
  if (supported.topP && options.topP !== undefined) {
    filtered.topP = options.topP;
  }
  if (supported.topK && options.topK !== undefined) {
    filtered.topK = options.topK;
  }
  if (supported.frequencyPenalty && options.frequencyPenalty !== undefined) {
    filtered.frequencyPenalty = options.frequencyPenalty;
  }
  if (supported.presencePenalty && options.presencePenalty !== undefined) {
    filtered.presencePenalty = options.presencePenalty;
  }
  if (supported.repetitionPenalty && options.repetitionPenalty !== undefined) {
    filtered.repetitionPenalty = options.repetitionPenalty;
  }
  if (supported.seed && options.seed !== undefined) {
    filtered.seed = options.seed;
  }
  if (supported.stop && options.stop !== undefined) {
    filtered.stop = options.stop;
  }

  // ===== 高级参数 =====
  if (
    supported.maxCompletionTokens &&
    options.maxCompletionTokens !== undefined
  ) {
    filtered.maxCompletionTokens = limitOutputTokens(
      options.maxCompletionTokens,
      model?.tokenLimits?.output
    );
  }
  if (supported.logprobs && options.logprobs !== undefined) {
    filtered.logprobs = options.logprobs;
  }
  if (supported.topLogprobs && options.topLogprobs !== undefined) {
    filtered.topLogprobs = options.topLogprobs;
  }
  if (supported.responseFormat && options.responseFormat !== undefined) {
    filtered.responseFormat = options.responseFormat;
  }

  // ===== 工具调用（需要同时检查 provider 支持和模型能力） =====
  const supportsTools =
    supported.tools && (!capabilities || capabilities.toolUse);
  if (supportsTools && options.tools !== undefined) {
    filtered.tools = options.tools;
  }
  if (
    supportsTools &&
    supported.toolChoice &&
    options.toolChoice !== undefined
  ) {
    filtered.toolChoice = options.toolChoice;
  }
  if (
    supportsTools &&
    supported.parallelToolCalls &&
    options.parallelToolCalls !== undefined
  ) {
    filtered.parallelToolCalls = options.parallelToolCalls;
  }

  // ===== 推理等级 =====
  // reasoningEffort 是统一抽象，但只有部分 provider 接受 OpenAI 的
  // reasoning_effort 字段；Gemini/Vertex 映射为 thinkingLevel，Claude 映射为 output_config.effort。
  const isOpenAiReasoningEffortProvider =
    profile.type === "openai" ||
    profile.type === "openai-compatible" ||
    profile.type === "openai-responses";
  const isCompatibleReasoningModel =
    capabilities?.thinkingConfigType === "effort" ||
    isOpenAIModel(options.modelId, model?.provider) ||
    modelFamily === "gemini" ||
    options.modelId.toLowerCase().includes("doubao") ||
    options.modelId.toLowerCase().includes("seed") ||
    options.modelId.toLowerCase().includes("glm") ||
    options.modelId.toLowerCase().includes("deepseek");
  const supportsProviderReasoningEffort =
    supported.reasoningEffort &&
    (!isOpenAiReasoningEffortProvider || isCompatibleReasoningModel);
  const supportsThinkingEffortAlias =
    (profile.type === "gemini" ||
      profile.type === "vertexai" ||
      profile.type === "claude") &&
    supported.thinking &&
    capabilities?.thinkingConfigType === "effort";
  // 思考参数由选中模型明确声明的 capabilities 决定，避免同名的
  // 第三方/中转模型在未声明能力时被字符串匹配误判为兼容。
  const hasThinkingCapability = capabilities?.thinking === true;
  filtered.thinkingConfigType =
    capabilities?.thinking === false
      ? "none"
      : (capabilities?.thinkingConfigType ?? options.thinkingConfigType);
  const supportsReasoning =
    (supportsProviderReasoningEffort || supportsThinkingEffortAlias) &&
    hasThinkingCapability;

  if (supportsReasoning && options.reasoningEffort !== undefined) {
    filtered.reasoningEffort = options.reasoningEffort;
  }

  // ===== 思考模式 (通用) =====
  // 只要 Provider 支持 thinking，就允许传递 these 通用参数
  // 具体参数的转换由各 API 模块内部处理
  const supportsThinking = supported.thinking && hasThinkingCapability;
  if (supportsThinking) {
    if (options.thinkingEnabled !== undefined)
      filtered.thinkingEnabled = options.thinkingEnabled;
    if (options.thinkingBudget !== undefined)
      filtered.thinkingBudget = options.thinkingBudget;
  }

  // ===== 网络搜索 =====
  const supportsWebSearch =
    supported.webSearch && (!capabilities || capabilities.webSearch);
  if (supportsWebSearch && options.webSearchEnabled !== undefined) {
    filtered.webSearchEnabled = options.webSearchEnabled;
  }
  if (supportsWebSearch && options.webSearchOptions !== undefined) {
    filtered.webSearchOptions = options.webSearchOptions;
  }

  // ===== 多模态输出 =====
  if (supported.modalities && options.modalities !== undefined) {
    filtered.modalities = options.modalities;
  }
  if (supported.audio && options.audio !== undefined) {
    filtered.audio = options.audio;
  }
  if (supported.prediction && options.prediction !== undefined) {
    filtered.prediction = options.prediction;
  }

  // ===== Provider/Model Family 特有参数 =====
  // 使用统一的 getModelFamily 函数判断模型所属家族，而非仅依赖 profile.type
  // 这样可以正确处理通过 OpenAI 兼容渠道访问其他厂商模型的场景
  // OpenAI 特有参数
  // 条件：profile.type 是 openai 系列，且模型家族也是 openai（排除通过 OpenAI 渠道访问其他厂商的情况）
  const isOpenAIProfile =
    profile.type === "openai" || profile.type === "openai-responses";
  const shouldApplyOpenAIParams =
    isOpenAIProfile && (modelFamily === "openai" || modelFamily === "unknown");
  if (shouldApplyOpenAIParams) {
    if (options.n !== undefined) filtered.n = options.n;
    if (options.logitBias !== undefined) filtered.logitBias = options.logitBias;
    if (options.store !== undefined) filtered.store = options.store;
    if (options.responsesStore !== undefined) {
      (filtered as any).responsesStore = options.responsesStore;
    }
    if (options.include !== undefined) {
      (filtered as any).include = options.include;
    }
    if (options.user !== undefined) filtered.user = options.user;
    if (options.serviceTier !== undefined)
      filtered.serviceTier = options.serviceTier;
    if (options.streamOptions !== undefined)
      filtered.streamOptions = options.streamOptions;
    if (options.metadata !== undefined) filtered.metadata = options.metadata;
  }

  // Claude 特有参数
  // 条件：profile.type 是 claude，或者模型家族是 claude（通过其他渠道访问 Claude 模型）
  const shouldApplyClaudeParams =
    profile.type === "claude" || modelFamily === "claude";
  if (shouldApplyClaudeParams) {
    if (options.stopSequences !== undefined)
      filtered.stopSequences = options.stopSequences;
    if (options.claudeMetadata !== undefined)
      filtered.claudeMetadata = options.claudeMetadata;
  }

  // Gemini/VertexAI 特有参数
  // 条件：profile.type 是 gemini/vertexai，或者模型家族是 gemini（通过 OpenAI 渠道访问 Gemini 模型）
  const shouldApplyGeminiParams =
    profile.type === "gemini" ||
    profile.type === "vertexai" ||
    modelFamily === "gemini";
  if (shouldApplyGeminiParams) {
    // 安全设置
    const extendedOptions = options as Record<string, any>;
    if (extendedOptions.safetySettings !== undefined) {
      (filtered as Record<string, any>).safetySettings =
        extendedOptions.safetySettings;
    }

    // 其他 Gemini 特有参数
    const geminiSpecificKeys = [
      "enableCodeExecution",
      "speechConfig",
      "responseModalities",
      "mediaResolution",
      "enableEnhancedCivicAnswers",
      "includeThoughts", // Gemini 的思考摘要参数
    ] as const;

    for (const key of geminiSpecificKeys) {
      if (extendedOptions[key] !== undefined) {
        (filtered as Record<string, any>)[key] = extendedOptions[key];
      }
    }

    // 代码执行
    const supportsCodeExecution =
      supported.codeExecution && (!capabilities || capabilities.codeExecution);
    if (supportsCodeExecution) {
      // 代码执行相关参数在 gemini.ts 中处理
    }
  }

  // DeepSeek 特有参数
  // 条件：模型家族是 deepseek
  if (modelFamily === "deepseek") {
    const extendedOptions = options as any;
    // DeepSeek 支持 FIM 和 prefix completion，相关参数保留
    if (extendedOptions.prefix !== undefined) {
      (filtered as any).prefix = extendedOptions.prefix;
    }
  }

  // Cohere 特有参数
  // 条件：profile.type 是 cohere，或者模型家族是 cohere
  const shouldApplyCohereParams =
    profile.type === "cohere" || modelFamily === "cohere";
  if (shouldApplyCohereParams) {
    const extendedOptions = options as any;
    // Cohere 特有的参数
    if (extendedOptions.connectors !== undefined) {
      (filtered as any).connectors = extendedOptions.connectors;
    }
    if (extendedOptions.searchQueriesOnly !== undefined) {
      (filtered as any).searchQueriesOnly = extendedOptions.searchQueriesOnly;
    }
    if (extendedOptions.documents !== undefined) {
      (filtered as any).documents = extendedOptions.documents;
    }
    if (extendedOptions.citationQuality !== undefined) {
      (filtered as any).citationQuality = extendedOptions.citationQuality;
    }
  }

  // ===== 透传自定义参数 =====

  // 1. 优先处理 options.custom 中的参数
  // 假设 custom 总是 { enabled: boolean, params: Record<string, any> } 结构
  const customConfig = (options as any).custom;
  if (customConfig?.enabled && customConfig.params) {
    for (const key in customConfig.params) {
      if (Object.prototype.hasOwnProperty.call(customConfig.params, key)) {
        if (
          !KNOWN_NON_MODEL_OPTIONS_KEYS.has(key) &&
          !key.startsWith("_") && // 过滤掉以 _ 开头的内部字段
          customConfig.params[key] !== undefined
        ) {
          (filtered as any)[key] = customConfig.params[key];
        }
      }
    }
  }

  // 2. 将所有未知的自定义参数（不在 KNOWN_NON_MODEL_OPTIONS_KEYS 中的）也保留下来
  // 这样它们才能在后续 of applyCustomParameters 中被处理
  const opts = options as Record<string, any>;
  for (const key in opts) {
    if (Object.prototype.hasOwnProperty.call(opts, key)) {
      if (
        !KNOWN_NON_MODEL_OPTIONS_KEYS.has(key) &&
        !key.startsWith("_") && // 过滤掉以 _ 开头的内部字段
        opts[key] !== undefined
      ) {
        (filtered as any)[key] = opts[key];
      }
    }
  }

  for (const key of [
    "temperature",
    "topP",
    "topK",
    "logprobs",
    "topLogprobs",
  ] as const) {
    if (
      isSamplingParameterUnsupported(key, {
        model: options.modelId,
        ...filtered,
        supportedParameters: model?.supportedFeatures?.parameters,
      })
    )
      delete filtered[key];
  }

  // 调试日志：过滤后的最终参数
  // console.log("[RequestBuilder] 过滤后结果:", filtered);

  return filtered;
}

/**
 * 定义所有已知的、在顶层处理的、非自定义透传的选项键。
 * 用于从 options 中分离出需要透传的未知自定义参数。
 *
 * 这个列表的目的是防止已经被明确处理过的参数被错误地再次当成自定义参数合并到请求体中。
 */
export const KNOWN_NON_MODEL_OPTIONS_KEYS = new Set([
  // 核心请求控制参数
  "messages",
  "modelId",
  "_forceChatMode",
  "profileId", // 在 useLlmRequest 中使用，不应透传
  "requestId", // 内部请求追踪 ID，仅用于请求头/Inspector，不应透传
  "stream",
  "onStream",
  "onResponseChunk",
  "onReasoningStream",
  "onMessagePart",
  "onPartialImage",
  "onMediaProgress",
  "signal",
  "timeout",
  "suppressErrorLog",
  "transportObserver",
  "requestCapture",
  "allowDisabledProfile",
  "musicAction",

  // 通用采样参数 (LlmParameters)
  "temperature",
  "maxTokens",
  "topP",
  "topK",
  "frequencyPenalty",
  "presencePenalty",
  "repetitionPenalty",
  "seed",
  "stop",

  // 高级通用参数
  "n",
  "logprobs",
  "topLogprobs",
  "maxCompletionTokens",
  "responseFormat",
  "textResult",
  "jsonResult",

  // 工具调用相关
  "managedNativeTools",
  "disableManagedToolCalls",
  "omitNativeToolParameters",
  "hostedVcpCalls",
  "tools",
  "toolChoice",
  "parallelToolCalls",

  // 思考/推理相关
  "reasoningEffort",
  "thinkingConfigType",
  "thinkingEnabled",
  "thinkingBudget",
  "thinkingLevel",
  "includeThoughts", // Gemini 特有
  "extraBody",
  "enabledParameters", // 内部控制
  "contextCompression", // 内部控制
  "enabled", // 内部控制
  "params", // 内部控制
  "providerParams", // 由媒体协议适配器写入

  // 多模态与特定功能
  "modalities",
  "audio",
  "prediction",
  "webSearchEnabled",
  "webSearchOptions",
  "streamOptions",

  // 媒体生成 (Media Generation)
  "prompt",
  "negativePrompt",
  "aspectRatio",
  "resolution",
  "guidanceScale",
  "numInferenceSteps",
  "promptEnhancement",
  "safetySetting",
  "generateAudio",
  "watermark",
  "cameraFixed",
  "movementAmplitude",
  "audioConfig",
  "mask",
  "inputAttachments",
  "duration",
  "durationSeconds",
  "cfgScale",
  "steps",
  "inputFidelity",
  "background",
  "partialImages",
  "outputCompression",
  "moderation",
  "instructions",

  // Provider 特有参数
  "user", // OpenAI
  "serviceTier", // OpenAI
  "logitBias", // OpenAI
  "store", // OpenAI
  "responsesStore", // OpenAI Responses
  "include", // OpenAI Responses
  "metadata", // OpenAI, Claude
  "stopSequences", // Claude
  "claudeMetadata", // Claude
  "safetySettings", // Gemini
  "enableCodeExecution", // Gemini
  "speechConfig", // Gemini
  "responseModalities", // Gemini
  "mediaResolution", // Gemini
  "enableEnhancedCivicAnswers", // Gemini

  // 内部控制字段
  "contextManagement",
  "contextPostProcessing",
  "enabledParameters",
  "custom", // 旧版参数容器

  // 网络与代理配置 (这些字段由 common.ts 处理，不应透传到 API 请求体)
  "networkStrategy",
  "hasLocalFile",
  "forceProxy",
  "relaxIdCerts",
  "http1Only",
  "apiKey",
  "suppressErrorLog",
  "allowDisabledProfile",
  "inspectorContext", // LLM Inspector 内部监控上下文，前端专用，绝不能透传到 API body

  // 其他任务特有参数
  "decisionInput",
  "embeddingInput",
  "rerankQuery",
  "rerankDocuments",
  "rerankTopN",
]);

/**
 * 将未知的自定义参数合并到请求体中。
 * 这个函数会遍历 options 对象，找到所有未被 KNOWN_NON_MODEL_OPTIONS_KEYS 定义的键，
 * 并将它们（及其值）合并到 body 对象中。
 *
 * @param body - 将要发送给 API 的请求体对象 (将被原地修改)。
 * @param options - 包含所有参数的原始 LlmRequestOptions 对象。
 * @returns 修改后的 body 对象。
 */
export function applyCustomParameters(
  body: any,
  options: LlmRequestOptions
): any {
  const opts = options as Record<string, any>;
  for (const key in opts) {
    if (Object.prototype.hasOwnProperty.call(opts, key)) {
      if (!KNOWN_NON_MODEL_OPTIONS_KEYS.has(key) && opts[key] !== undefined) {
        const rawKey = key;
        const value = opts[key];

        // 检查是否需要合并对象（浅合并）
        // 这对于像 metadata 或 generationConfig 这样的顶层对象很有用
        if (
          body[rawKey] &&
          typeof body[rawKey] === "object" &&
          !Array.isArray(body[rawKey]) &&
          body[rawKey] !== null &&
          value &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          value !== null
        ) {
          body[rawKey] = { ...body[rawKey], ...value };
        } else {
          body[rawKey] = value;
        }
      }
    }
  }
  return body;
}

/**
 * 清理请求体中的敏感或内部字段。
 *
 * 许多 LLM API（特别是 Gemini 和 Vertex AI）对请求体结构非常敏感，
 * 任何未定义的顶层字段都会导致 400 错误。
 * 该函数用于在发送请求前进行最后的“大扫除”。
 *
 * @param body - 请求体对象 (将被原地修改)
 * @returns 修改后的 body 对象
 */
export function cleanPayload(body: any): any {
  if (!body || typeof body !== "object") return body;

  const forbiddenKeys = [
    "profileId",
    // 注意: requestId 不在此列表中，因为基于 OAI 格式的 VCP 等渠道需要它做调用追踪。
    // 不需要它的适配器（如 Cohere）应在自己的代码中单独清理。
    "onStream",
    "onResponseChunk",
    "onReasoningStream",
    "onMessagePart",
    "onPartialImage",
    "onMediaProgress",
    "signal",
    "timeout",
    "custom",
    "enabledParameters",
    "contextCompression",
    "enabled",
    "params",
    "contextManagement",
    "contextPostProcessing",
    "thinkingEnabled",
    "thinkingConfigType",
    "thinkingBudget",
    "thinkingLevel",
    "reasoningEffort",
    "includeThoughts",
    "networkStrategy",
    "hasLocalFile",
    "forceProxy",
    "relaxIdCerts",
    "http1Only",
    "apiKey",
    "allowDisabledProfile",
    "_forceChatMode",
    "inspectorContext", // LLM Inspector 内部监控上下文，前端专用，绝不能透传到 API body
  ];

  for (const key of forbiddenKeys) {
    if (key in body) {
      delete body[key];
    }
  }

  return body;
}
