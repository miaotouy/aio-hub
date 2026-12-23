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
 * LLM 服务提供商类型配置
 */

import {
  isAggregateChannelType,
  PROVIDER_EXECUTION_DEFAULTS,
  listAdaptersForOperation,
} from "@aiohub/llm-core";
import type { SettingItem } from "../types/settings-renderer";
import type { ProviderType, ProviderTypeInfo } from "../types/llm-profiles";
import {
  AGGREGATE_ROUTING_OPERATIONS,
  getAdapterLabel,
  OPERATION_LABELS,
} from "./llm-routing";
import { llmPresets } from "./llm-presets";

/** 聚合渠道的默认品牌/类别图标，供渠道列表、预设和导出视图复用。 */
const providerTypeIconPaths: Partial<Record<ProviderType, string>> = {
  "new-api": "/model-icons/newapi-color.svg",
  sub2api: "/model-icons/sub2api.png",
  "aggregate-compatible": "/model-icons/aggregate-compatible.svg",
  typesafe: "/model-icons/typesafe.png",
};

/** 获取渠道类型的显式图标；未配置时由调用方继续使用通用推断。 */
export function getProviderTypeIconPath(
  type: ProviderType
): string | undefined {
  return (
    providerTypeIconPaths[type] ??
    llmPresets.find((preset) => preset.type === type)?.logoUrl
  );
}

/**
 * 聚合渠道的“渠道默认协议”配置项。
 * 值写入 `profile.options.routingDefaults`，由共享执行解析器读取；
 * 仅对聚合渠道生效，旧渠道忽略。
 */
function aggregateRoutingConfigFields(type: ProviderType): SettingItem[] {
  const operations = AGGREGATE_ROUTING_OPERATIONS;
  const defaults = PROVIDER_EXECUTION_DEFAULTS[type];
  const groupCollapsible = {
    name: "aggregate-routing-defaults",
    title: "默认协议（高级回退）",
  };

  return operations.map((operation) => ({
    id: `aggregate-default-${operation}`,
    label: `默认${OPERATION_LABELS[operation]}协议`,
    component: "ElSelect",
    modelPath: `routingDefaults.${operation}`,
    props: {
      clearable: true,
      placeholder: "跟随模型路由和平台默认协议",
    },
    hint: (() => {
      const adapterId =
        defaults?.operationAdapters?.[operation] ??
        (operation === "chat" ? defaults?.defaultAdapterId : undefined);
      return adapterId
        ? `模型绑定和发现声明优先，留空使用平台默认：${getAdapterLabel(adapterId)}。`
        : "模型绑定和发现声明优先，留空跟随平台内置路由；协议未知时选择或探测。";
    })(),
    keywords: "aggregate routing default protocol 默认协议 回退",
    groupCollapsible,
    options: () =>
      listAdaptersForOperation(operation).map((adapterId) => ({
        label: getAdapterLabel(adapterId),
        value: adapterId,
      })),
  }));
}

const responsesGroup = {
  name: "openai-responses-context",
  title: "OpenAI Responses · 缓存与推理",
};

export const responsesConfigFields: SettingItem[] = [
  {
    id: "responses-cache-retention",
    label: "提示缓存时长",
    component: "ElSelect",
    modelPath: "responsesCacheRetention",
    defaultValue: "default",
    groupCollapsible: responsesGroup,
    options: [
      { label: "跟随上游", value: "default" },
      { label: "30 分钟 · GPT-5.6 及以后", value: "30m" },
      {
        label: "12 小时 · GPT-5.6 及以后",
        value: "12h",
        description: "OpenAI 的 12 小时缓存写入单价是 30 分钟档的两倍。",
      },
      { label: "内存缓存 · 旧版接口", value: "in_memory" },
      { label: "最长 24 小时 · 旧版接口", value: "24h" },
    ],
    hint: "仅对 Responses 请求生效。实际保留时间和计费取决于模型与渠道。",
    keywords: "OpenAI Responses prompt cache 缓存时长",
  },
  {
    id: "responses-replay",
    label: "历史推理回送",
    component: "ElSelect",
    modelPath: "responsesReasoningReplay",
    defaultValue: "current",
    groupCollapsible: responsesGroup,
    options: [
      { label: "仅当前回合", value: "current" },
      { label: "当前和上一回合", value: "previous" },
      { label: "完整回送", value: "all" },
    ],
    hint: "每次用户发言开启新回合。精简回送保留正文、工具调用和结果，当前回合的推理始终完整发送。",
    keywords: "OpenAI Responses reasoning replay 历史推理回送",
  },
  {
    id: "responses-reasoning-context",
    label: "上游推理范围",
    component: "ElSelect",
    modelPath: "responsesReasoningContext",
    defaultValue: "default",
    groupCollapsible: responsesGroup,
    options: [
      { label: "跟随上游", value: "default" },
      { label: "仅当前回合", value: "current_turn" },
      { label: "所有可用回合", value: "all_turns" },
    ],
    hint: "指定模型可使用哪些已回送的推理。渠道兼容性未知时，建议跟随上游。",
    keywords: "OpenAI Responses reasoning context 推理范围",
  },
];

/**
 * 支持的 LLM 服务提供商类型列表
 */
const providerDefinitions: ProviderTypeInfo[] = [
  {
    type: "virtual",
    name: "虚拟渠道",
    description: "组合已有渠道并按主备顺序执行",
    defaultBaseUrl: "",
    supportsModelList: false,
  },
  {
    type: "openai",
    name: "OpenAI",
    description: "OpenAI 官方服务，支持聊天、绘图、语音和视频生成",
    defaultBaseUrl: "https://api.openai.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      maxCompletionTokens: true,
      reasoningEffort: true,
      logprobs: true,
      topLogprobs: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      thinking: true,
      webSearch: true,
      modalities: true,
      audio: true,
      prediction: true,
    },
  },
  {
    type: "openai-compatible",
    name: "OpenAI-Compatible",
    description: "通用 OpenAI 兼容格式，适用于大多数第三方中转或自建服务",
    defaultBaseUrl: "",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      reasoningEffort: true,
      thinking: true,
    },
  },
  {
    type: "deepseek",
    name: "DeepSeek",
    configFields: [
      {
        id: "deepseek-beta",
        label: "使用 Beta 端点",
        component: "ElSwitch",
        modelPath: "deepseekBeta",
        defaultValue: true,
        hint: "默认开启：前缀续写和严格工具调用使用 Beta 端点；关闭后也使用普通端点。普通聊天、模型列表、网页搜索与抓取始终使用普通端点。",
        keywords: "deepseek beta 前缀续写 prefix strict 严格工具调用",
      },
    ],
    description: "DeepSeek 官方 API，支持深度思考、视觉理解与多种兼容协议",
    defaultBaseUrl: "https://api.deepseek.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      stop: true,
      responseFormat: true,
      tools: true,
      reasoningEffort: true,
      thinking: true,
    },
  },
  {
    type: "claude",
    name: "Anthropic Claude",
    description: "Anthropic Claude API",
    defaultBaseUrl: "https://api.anthropic.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      // 基础参数
      temperature: true,
      maxTokens: true,
      topP: true,
      topK: true,
      stop: true,
      // 高级参数
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      // 特殊功能
      thinking: true,
      webSearch: true,
    },
    endpointPlaceholders: {
      chatCompletions: "/v1/messages",
      anthropicMessages: "/v1/messages",
      completions: "暂不支持",
      embeddings: "暂不支持",
      imagesGenerations: "暂不支持",
      imagesEdits: "暂不支持",
      imagesVariations: "暂不支持",
      audioSpeech: "暂不支持",
      audioTranscriptions: "暂不支持",
      audioTranslations: "暂不支持",
      videos: "暂不支持",
      videoStatus: "暂不支持",
      rerank: "暂不支持",
      moderations: "暂不支持",
    },
  },
  {
    type: "gemini",
    name: "Google Gemini",
    description: "Google Gemini API",
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      // 基础参数
      temperature: true,
      maxTokens: true,
      topP: true,
      topK: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      // 高级参数
      logprobs: true,
      topLogprobs: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      // 特殊功能
      thinking: true, // 思考能力（具体显示哪种控件由 Model 的 thinkingConfigType 决定）
      thinkingConfig: true,
      thinkingLevel: true,
      mediaResolution: true,
      codeExecution: true,
      modalities: true,
      safetySettings: true,
      webSearch: true,
    },
    endpointPlaceholders: {
      chatCompletions: "models/{model}:generateContent",
      geminiGenerateContent: "/v1beta/models/{model}:generateContent",
      completions: "暂不支持",
      models: "models",
      embeddings: "models/{model}:embedContent",
      imagesGenerations: "models/{model}:generateContent",
      imagesEdits: "暂不支持",
      imagesVariations: "暂不支持",
      audioSpeech: "models/{model}:generateContent",
      audioTranscriptions: "models/{model}:generateContent",
      audioTranslations: "models/{model}:generateContent",
      videos: "models/{model}:predictLongRunning",
      videoStatus: "暂不支持",
      rerank: "暂不支持",
      moderations: "暂不支持",
    },
  },
  {
    type: "siliconflow",
    name: "SiliconFlow",
    description: "硅基流动 - 极速推理平台，支持聊天、绘图、视频生成",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    supportsModelList: true,
    modelListEndpoint: "https://aiping.cn/api/v1/models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      topK: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
    },
  },
  {
    type: "groq",
    name: "Groq",
    description: "Groq LPU 极速推理服务",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      seed: true,
      stop: true,
      tools: true,
    },
  },
  {
    type: "ollama",
    name: "Ollama",
    description: "本地 Llama 运行环境，支持多种开源模型",
    defaultBaseUrl: "http://localhost:11434",
    supportsModelList: true,
    modelListEndpoint: "api/tags",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      topK: true,
      seed: true,
      stop: true,
      tools: true,
      toolChoice: true,
    },
    endpointPlaceholders: {
      // Chat and embeddings share the OpenAI-compatible codec at runtime.
      // Model discovery remains on Ollama's native API through modelListEndpoint.
      chatCompletions: "/v1/chat/completions",
      completions: "/v1/completions",
      models: "/api/tags",
      embeddings: "/v1/embeddings",
      imagesEdits: "暂不支持",
      imagesVariations: "暂不支持",
      audioSpeech: "暂不支持",
      audioTranscriptions: "暂不支持",
      audioTranslations: "暂不支持",
      videos: "暂不支持",
      videoStatus: "暂不支持",
      rerank: "暂不支持",
      moderations: "暂不支持",
    },
  },
  {
    type: "audiocpp",
    name: "audio.cpp",
    description: "本地 audio.cpp 音频推理服务，OpenAI 兼容的 TTS/ASR 端点",
    defaultBaseUrl: "http://127.0.0.1:8080",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      seed: true,
      topP: true,
      stop: true,
    },
    endpointPlaceholders: {
      chatCompletions: "暂不支持",
      completions: "暂不支持",
      embeddings: "暂不支持",
      imagesGenerations: "暂不支持",
      imagesEdits: "暂不支持",
      imagesVariations: "暂不支持",
      audioSpeech: "/v1/audio/speech",
      audioTranscriptions: "/v1/audio/transcriptions",
      audioTranslations: "暂不支持",
      videos: "暂不支持",
      videoStatus: "暂不支持",
      rerank: "暂不支持",
      moderations: "暂不支持",
    },
  },
  {
    type: "openrouter",
    name: "OpenRouter",
    description: "OpenRouter 统一模型网关",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    endpointPlaceholders: {
      imagesGenerations: "images",
      videos: "videos",
      videoStatus: "videos/{video_id}",
      videoContent: "videos/{video_id}/content",
    },
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      seed: true,
      stop: true,
      tools: true,
    },
  },
  {
    type: "openai-responses",
    name: "OpenAI Responses",
    description:
      "OpenAI Responses API - 新一代有状态交互接口，支持工具调用、推理、网络搜索、文件搜索等高级功能",
    defaultBaseUrl: "https://api.openai.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      // 基础参数
      temperature: true,
      maxTokens: true,
      topP: true,
      // 高级参数
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      maxCompletionTokens: true,
      reasoningEffort: true,
      // 特殊功能
      webSearch: true,
      fileSearch: true,
      thinking: true,
      modalities: true,
    },
    endpointPlaceholders: {
      chatCompletions: "/v1/responses",
      responses: "/v1/responses",
      completions: "暂不支持",
      imagesGenerations: "/v1/responses",
      imagesEdits: "/v1/responses",
      imagesVariations: "暂不支持",
    },
  },
  {
    type: "typesafe",
    name: "TypeSafe AI",
    description: "System One 结构化决策 API，返回 Choice、Score 与 Noul 答案",
    defaultBaseUrl: "https://api.typesafe.ai",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {},
    endpointPlaceholders: {
      systemOne: "/v1/systemone",
      models: "/v1/models",
      chatCompletions: "不适用",
      responses: "不适用",
      completions: "不适用",
    },
  },
  {
    type: "cohere",
    name: "Cohere",
    description: "Cohere API (v2 格式)",
    defaultBaseUrl: "https://api.cohere.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      // 基础参数
      temperature: true,
      maxTokens: true,
      topP: true,
      topK: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      // 高级参数
      tools: true,
      toolChoice: true,
      // 特殊功能
      thinking: true,
      thinkingConfig: true, // 允许配置思考参数
    },
    endpointPlaceholders: {
      chatCompletions: "/v2/chat",
      completions: "暂不支持",
      embeddings: "/v2/embed",
      rerank: "/v2/rerank",
      imagesGenerations: "暂不支持",
      imagesEdits: "暂不支持",
      imagesVariations: "暂不支持",
      audioSpeech: "暂不支持",
      audioTranscriptions: "/v2/audio/transcriptions",
      audioTranslations: "暂不支持",
      videos: "暂不支持",
      videoStatus: "暂不支持",
      moderations: "暂不支持",
    },
  },
  {
    type: "azure",
    name: "Azure OpenAI",
    description: "微软 Azure OpenAI 服务",
    defaultBaseUrl:
      "https://{resource}.openai.azure.com/openai/deployments/{deployment}",
    supportsModelList: false,
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
    },
    configFields: [
      {
        id: "azure-resource",
        label: "资源名称",
        component: "ElInput",
        modelPath: "resource",
        props: {
          placeholder: "your-resource-name",
        },
        hint: "Azure OpenAI 资源名称",
        keywords: "resource",
      },
      {
        id: "azure-deployment",
        label: "部署名称",
        component: "ElInput",
        modelPath: "deployment",
        props: {
          placeholder: "gpt-4o",
        },
        hint: "部署的 Deployment ID",
        keywords: "deployment",
      },
      {
        id: "azure-api-version",
        label: "API 版本",
        component: "ElInput",
        modelPath: "apiVersion",
        defaultValue: "2024-12-01-preview",
        hint: "Azure OpenAI 的 API 版本 (api-version 参数)，例如 2024-12-01-preview",
        keywords: "azure api version",
      },
    ],
  },
  {
    type: "vertexai",
    name: "Vertex AI",
    description: "Google Cloud Vertex AI API（基于 Gemini）",
    defaultBaseUrl: "https://us-central1-aiplatform.googleapis.com",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      topK: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      logprobs: true,
      topLogprobs: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      thinking: true,
      thinkingConfig: true,
      thinkingLevel: true,
      mediaResolution: true,
      codeExecution: true,
      modalities: true,
      safetySettings: true,
      webSearch: true,
    },
    configFields: [
      {
        id: "vertex-project-id",
        label: "Project ID",
        component: "ElInput",
        modelPath: "projectId",
        hint: "Google Cloud 项目 ID",
        keywords: "project id",
      },
      {
        id: "vertex-location",
        label: "Location",
        component: "ElInput",
        modelPath: "location",
        defaultValue: "us-central1",
        hint: "服务所在区域，例如 us-central1",
        keywords: "location region",
      },
    ],
  },
  {
    type: "xai",
    name: "xAI (Grok)",
    description: "xAI Grok 官方服务",
    defaultBaseUrl: "https://api.x.ai/v1",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      thinking: true,
    },
  },
  {
    type: "suno-newapi",
    name: "Suno (NewAPI)",
    description: "Suno 音乐生成服务 (基于 NewAPI/Suno-API 自创协议)",
    defaultBaseUrl: "",
    supportsModelList: false,
    supportedParameters: {},
  },
  {
    type: "minimax-music",
    name: "MiniMax Music",
    description: "MiniMax 官方音乐生成服务，支持歌曲、纯音乐、歌词生成和翻唱",
    defaultBaseUrl: "https://api.minimaxi.com",
    supportsModelList: false,
    supportedParameters: {},
  },
  // ---- 聚合渠道：渠道身份与线协议解耦，模型按操作绑定协议适配器 ----
  {
    type: "new-api",
    name: "New API",
    description:
      "New API 中转/聚合网关：模型列表返回 supported_endpoint_types 端点声明，未声明或存在多个端点时按模型绑定或探测确定协议",
    defaultBaseUrl: "",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      reasoningEffort: true,
      thinking: true,
      webSearch: true,
    },
  },
  {
    type: "sub2api",
    name: "Sub2API",
    description:
      "Sub2API 聚合网关：按 Key/Group platform 提供协议；没有端点声明时使用渠道默认或探测确认",
    defaultBaseUrl: "",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      reasoningEffort: true,
      thinking: true,
    },
  },
  {
    type: "aggregate-compatible",
    name: "通用聚合渠道",
    description:
      "通用手工聚合模式：不假设服务端扩展字段，每个模型需手动选择协议或通过探测确认",
    defaultBaseUrl: "",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
    },
  },
  {
    type: "opencode-go",
    name: "OpenCode Go",
    description:
      "OpenCode Go 订阅 API：内置官方模型协议路由表；未收录的新模型需手动选择或探测，不会静默猜测协议",
    defaultBaseUrl: "https://opencode.ai/zen/go/v1",
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      temperature: true,
      maxTokens: true,
      topP: true,
      frequencyPenalty: true,
      presencePenalty: true,
      seed: true,
      stop: true,
      responseFormat: true,
      tools: true,
      toolChoice: true,
      parallelToolCalls: true,
      reasoningEffort: true,
      thinking: true,
    },
  },
];

// 平台信息复用唯一的品牌预设，保持渠道选择、发现与创建入口一致。
const registeredTypes = new Set(
  providerDefinitions.map((provider) => provider.type)
);
for (const preset of llmPresets) {
  if (!isAggregateChannelType(preset.type) || registeredTypes.has(preset.type))
    continue;
  providerDefinitions.push({
    type: preset.type,
    name: preset.name,
    description: preset.description,
    defaultBaseUrl: preset.defaultBaseUrl,
    supportsModelList: true,
    modelListEndpoint: "models",
    supportedParameters: {
      ...providerDefinitions.find((provider) => provider.type === "openai")
        ?.supportedParameters,
    },
  });
  registeredTypes.add(preset.type);
}

// Logical models retain request parameters until the selected member filters them.
providerDefinitions.find(
  (provider) => provider.type === "virtual"
)!.supportedParameters = Object.fromEntries(
  providerDefinitions.flatMap((provider) =>
    Object.entries(provider.supportedParameters ?? {}).filter(
      ([, supported]) => supported === true
    )
  )
);

export const providerTypes: ProviderTypeInfo[] = providerDefinitions.map(
  (provider) =>
    isAggregateChannelType(provider.type)
      ? {
          ...provider,
          configFields: [
            ...(provider.configFields ?? []),
            ...aggregateRoutingConfigFields(provider.type),
          ],
        }
      : provider
);

/**
 * 根据类型获取提供商信息
 */
export function getProviderTypeInfo(
  type: ProviderType
): ProviderTypeInfo | undefined {
  return providerTypes.find((p) => p.type === type);
}
