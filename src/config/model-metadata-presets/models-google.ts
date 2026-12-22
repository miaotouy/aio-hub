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
 * Google (Gemini / Gemma) 系列模型前缀匹配规则
 *
 * 包括 Gemini 各版本分组、细分能力匹配、图像/TTS/Live 变体，以及 Gemma 系列。
 */
import type { LegacyModelMetadataRule } from "@aiohub/model-metadata-core";
import type { ModelMetadataProperties } from "../../types/model-metadata";

// 官方规格与价格（2026-12-02 核对）：
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/google-models
// https://cloud.google.com/vertex-ai/generative-ai/pricing
export const gemini4ArgonCapabilities = {
  vision: true,
  audio: true,
  video: true,
  document: true,
  toolUse: true,
  jsonOutput: true,
  webSearch: true,
  fileSearch: true,
  codeExecution: true,
  computerUse: true,
  thinking: true,
  thinkingConfigType: "effort" as const,
  reasoningEffortOptions: ["low", "medium", "high"],
};

const gemini4NewModels = [
  {
    id: "gemini-4-carbon",
    input: 4,
    output: 20,
    cache: 0.2,
    release: "2026-11-10",
    xhigh: false,
    computerUse: true,
    cyber: false,
  },
  {
    id: "gemini-4-carbon-cyber-permissive",
    input: 4,
    output: 20,
    cache: 0.2,
    release: "2026-11-10",
    xhigh: false,
    computerUse: false,
    cyber: true,
  },
  {
    id: "gemini-4-neon",
    input: 3,
    output: 15,
    cache: 0.15,
    release: "2026-11-18",
    xhigh: true,
    computerUse: true,
    cyber: false,
  },
  {
    id: "gemini-4-neon-cyber-permissive",
    input: 3,
    output: 15,
    cache: 0.15,
    release: "2026-11-18",
    xhigh: true,
    computerUse: true,
    cyber: true,
  },
  {
    id: "gemini-4-hydrogen",
    input: 1.5,
    output: 7.5,
    cache: 0.075,
    release: "2026-11-12",
    xhigh: true,
    computerUse: true,
    cyber: false,
  },
];

const geminiFlashIntroPricing = {
  input: 0.75,
  output: 3.75,
  cacheHitInput: 0.075,
  unit: "USD",
  note: "每百万 token，Google Cloud 全球端点优惠价，非全球端点加价 10%；输出含思考 token。优惠至 2026-12-31，2027-01-01 起输入/输出/缓存恢复 $1.50/$7.50/$0.15",
};

export const nanoBananaModels = ["2.1", "3"].map((version) => ({
  version,
  id: `gemini-nano-banana-${version}`,
  matchValue: `(?:^|/)gemini-nano-banana-${version.replace(".", "\\.")}(?::[\\w.-]+)?$`,
}));

// 专用 API 使用独立能力，避免继承 Gemini 聊天模型的工具调用和输入模态。
const geminiSpecialized = {
  icon: "/model-icons/gemini-color.svg",
  group: "Gemini",
  tokenizer: "gemini",
};

export const googleModelRules: LegacyModelMetadataRule<ModelMetadataProperties>[] =
  [
    // === Gemini 当前具体模型信息 ===
    ...gemini4NewModels.map((model) => ({
      id: `model-${model.id}`,
      matchType: "model" as const,
      matchValue: model.id,
      properties: {
        capabilities: {
          ...gemini4ArgonCapabilities,
          computerUse: model.computerUse,
          reasoningEffortOptions: model.xhigh
            ? ["low", "medium", "high", "xhigh"]
            : ["low", "medium", "high"],
        },
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: {
          input: model.input,
          output: model.output,
          cacheHitInput: model.cache,
          unit: "USD",
          note: `每百万 token，Google Cloud 全球端点标准价，非全球端点加价 10%；输出含思考 token，仅支持隐式缓存。${model.xhigh ? "缓存写入计费于 2027-01-12 生效" : model.cyber ? "Cyber 版本使用常规定价" : "2026-12-01 起恢复常规定价"}`,
        },
        ...(model.cyber ? {} : { releaseDate: model.release }),
        knowledgeCutoff: "2026-03",
        description: `${model.id}：多模态推理与智能体模型，输入、思考与输出共享 1M 上下文；单段输出最高 65K${model.xhigh ? "" : "（非流式 32K）"}，长解码通过 continuation_token 使用剩余上下文${model.cyber ? "；防御性网络安全专用版本，需申请访问" : ""}`,
        recommendedFor: model.cyber
          ? ["漏洞分析", "安全审计", "补丁生成"]
          : ["代码生成", "多步智能体", "多模态分析"],
      },
      priority: 36,
      enabled: true,
      description: `模型 ${model.id} 元数据规则`,
    })),
    {
      id: "model-gemini-helium",
      matchType: "model",
      matchValue: "(?:^|/)gemini-helium(?:-latest)?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        capabilities: {
          ...gemini4ArgonCapabilities,
          reasoningEffortOptions: ["minimal", "low", "medium", "high", "xhigh"],
        },
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: {
          input: 1.5,
          output: 7.5,
          cacheHitInput: 0.075,
          unit: "USD",
          note: "每百万 token，Google Cloud 全球端点标准价；非全球端点加价 10%，输出含思考 token。",
        },
        releaseDate: "2026-12-18",
        description:
          "Gemini Helium：多模态推理与工具调用，默认思考强度 high。输入、思考与输出共享 1M 上下文，单段输出最高 65,536 token。",
      },
      priority: 36,
      enabled: true,
      description: "Gemini Helium 与 latest 别名",
    },
    ...nanoBananaModels.map(({ id, matchValue, version }) => ({
      id: `model-${id}`,
      matchType: "model" as const,
      matchValue,
      useRegex: true,
      properties: {
        contextLength: 131072,
        maxOutputTokens: version === "3" ? 65536 : 32768,
        capabilities: {
          vision: true,
          video: true,
          audio: false,
          document: true,
          imageGeneration: true,
          iterativeRefinement: true,
          thinking: true,
          thinkingConfigType: "none" as const,
          toolUse: false,
          jsonOutput: false,
          prefixCompletion: false,
          webSearch: true,
          codeExecution: false,
          fileSearch: false,
        },
        pricing: {
          input: 1.5,
          output: 7.5,
          cacheHitInput: 0.15,
          unit: "USD",
          note: `每百万 token，Google Cloud 全球端点标准价；output 为文本与思考输出，图片输出 $30/百万 image tokens，1K/2K/4K 每张约 $0.034/$0.050/$0.113${version === "3" ? "，8K 约 $0.34，图层单独计费" : ""}`,
        },
        releaseDate: version === "3" ? "2026-12-08" : "2026-10-06",
        description:
          version === "3"
            ? "Nano Banana 3：支持视频参考、多轮编辑、透明背景与图层拆分，14 种宽高比，最高 8K 输出。"
            : "Nano Banana 2.1：图像生成与多轮编辑，支持视频参考、最多 14 张参考图、14 种宽高比和 1K/2K/4K 输出；temperature/topP/topK/seed/logprobs 参数会被 API 拒绝",
        recommendedFor: ["图像生成", "多轮图像编辑", "角色一致性"],
      },
      priority: 36,
      enabled: true,
      description: `模型 ${id} 元数据规则`,
    })),
    {
      id: "model-gemini-decision-2",
      matchType: "model",
      matchValue: "(?:^|/)gemini-decision-2$",
      useRegex: true,
      properties: {
        ...geminiSpecialized,
        contextLength: 262144,
        capabilities: {
          decision: true,
          vision: true,
          video: true,
          audio: true,
          document: true,
        },
        pricing: {
          input: 0.1,
          output: 0,
          unit: "USD",
          note: "每百万输入 token，按输入计费",
        },
        releaseDate: "2026-12-15",
        description:
          "Gemini Decision 2：通过 Decisions API 对多模态输入做判断、选择和评分，每次最多 1000 个问题，返回校准概率。",
      },
      priority: 36,
      enabled: true,
      exclusive: true,
      description: "Gemini Decision 2 多模态决策",
    },
    {
      id: "model-lyria-4",
      matchType: "model",
      matchValue: "(?:^|/)lyria-4$",
      useRegex: true,
      properties: {
        ...geminiSpecialized,
        group: "Lyria",
        contextLength: 1048576,
        maxOutputTokens: 65536,
        capabilities: { audio: true, musicGeneration: true },
        releaseDate: "2026-12-15",
        description:
          "Lyria 4：通过 Gemini API 从文本或纯器乐音频生成与编辑歌曲，输出 48 kHz 立体声 MP3 或 WAV。每次生成或编辑 $0.10。",
      },
      priority: 36,
      enabled: true,
      exclusive: true,
      description: "Lyria 4 音乐生成",
    },
    ...[
      {
        id: "gemini-transcribe-1",
        contextLength: 1048576,
        maxOutputTokens: 262144,
        input: 1.25,
        output: 7.5,
        description:
          "Gemini Transcribe 1：单次可转写 8 小时音频，支持逐词时间戳，15 分钟以内可区分说话人。",
      },
      {
        id: "gemini-transcribe-live-1",
        contextLength: 32768,
        maxOutputTokens: 8192,
        input: 2.5,
        output: 15,
        description:
          "Gemini Transcribe Live 1：实时 PCM 音频转文字，返回中间与最终结果，每段连续会话最长 10 分钟。",
      },
    ].map(
      ({ id, contextLength, maxOutputTokens, input, output, description }) => ({
        id: `model-${id}`,
        matchType: "model" as const,
        matchValue: `(?:^|/)${id}$`,
        useRegex: true,
        properties: {
          ...geminiSpecialized,
          contextLength,
          maxOutputTokens,
          capabilities: { audio: true, asr: true },
          features: { audio: true, streaming: id.includes("live") },
          pricing: {
            input,
            output,
            unit: "USD",
            note: "每百万 token，音频输入、文本输出",
          },
          releaseDate: "2026-12-10",
          description,
        },
        priority: 36,
        enabled: true,
        exclusive: true,
        description: `${id} 语音转写`,
      })
    ),
    {
      id: "model-gemini-live-1",
      matchType: "model",
      matchValue: "(?:^|/)gemini-live-1$",
      useRegex: true,
      properties: {
        ...geminiSpecialized,
        contextLength: 131072,
        maxOutputTokens: 65536,
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          audioGeneration: true,
          toolUse: true,
          webSearch: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["minimal", "low", "medium", "high"],
        },
        pricing: {
          input: 0.75,
          output: 4.5,
          cacheHitInput: 0.0375,
          unit: "USD",
          note: "每百万 token，数值为文本价格；音频输入 $3、输出 $12，图像与视频输入 $1。",
        },
        releaseDate: "2026-12-16",
        description:
          "Gemini Live 1：通过 Live API 进行实时多模态对话，输出语音和转写，支持推理、搜索与函数调用。",
      },
      priority: 36,
      enabled: true,
      exclusive: true,
      description: "Gemini Live 1 实时语音对话",
    },
    {
      id: "model-gemini-live-duplex-1",
      matchType: "model",
      matchValue: "(?:^|/)gemini-live-duplex-1$",
      useRegex: true,
      properties: {
        ...geminiSpecialized,
        capabilities: {
          audio: true,
          video: true,
          audioGeneration: true,
          toolUse: true,
          webSearch: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high"],
        },
        releaseDate: "2026-12-16",
        description:
          "Gemini Live Duplex 1：通过 Live Interactions API 进行全双工语音对话，支持实时视频与异步工具调用。音频 $0.09/分钟，音视频 $0.105/分钟，按秒计费。",
      },
      priority: 36,
      enabled: true,
      exclusive: true,
      description: "Gemini Live Duplex 1 全双工语音对话",
    },
    {
      id: "model-gemini-3.8-live",
      matchType: "model",
      matchValue: "gemini-3.8-live",
      properties: {
        contextLength: 131072,
        maxOutputTokens: 65536,
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          audioGeneration: true,
          videoGeneration: true,
          toolUse: true,
          webSearch: true,
          thinking: false,
          thinkingConfigType: "none",
          jsonOutput: false,
          document: false,
          prefixCompletion: false,
          codeExecution: false,
          fileSearch: false,
          computerUse: false,
        },
        pricing: {
          input: 0.75,
          output: 4.5,
          unit: "USD",
          note: "每百万 token，Google Cloud 非全球端点标准价；数值为文本输入/输出，图像与视频输入 $1、音频输入 $3、音频输出 $12、Live Avatar 视频输出 $1；仅通过 Gemini Live API 使用",
        },
        releaseDate: "2026-09-24",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.8 Live：低延迟双向语音与视频交互，支持多语言切换、情感对话、主动音频、函数调用与 Live Avatar；使用 Gemini Live API",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.8-live 元数据规则",
    },
    ...[
      {
        id: "gemini-3.8-flash-tts",
        audioPrice: 18,
        netAudioPrice: 9,
        languages: 132,
      },
      {
        id: "gemini-3.8-flash-lite-tts",
        audioPrice: 12,
        netAudioPrice: 6,
        languages: 103,
      },
    ].map((model) => ({
      id: `model-${model.id}`,
      matchType: "model" as const,
      matchValue: model.id,
      properties: {
        contextLength: 8192,
        maxOutputTokens: 16384,
        capabilities: {
          audio: true,
          audioGeneration: true,
          vision: false,
          video: false,
          document: false,
          toolUse: false,
          jsonOutput: false,
          prefixCompletion: false,
          thinking: false,
          thinkingConfigType: "none" as const,
          webSearch: false,
          codeExecution: false,
          fileSearch: false,
        },
        features: { streaming: true },
        pricing: {
          unit: "USD",
          // Cloud 价格表以 count 标注单位；保留说明，避免将其当作聊天 token 估算。
          note: `Google Cloud 价格表按百万 count 标价：文本输入 $1、音频输出 $${model.audioPrice}；2026-12-31 前通过净支出返还 50% 优惠，折合文本 $0.50、音频 $${model.netAudioPrice}；2027-01-01 起恢复标价`,
        },
        releaseDate: "2026-10-28",
        description: `${model.id}：文本转语音，支持 ${model.languages} 种语言、单人与多人语音、流式合成及声音复刻；通过 generateContent 生成音频`,
      },
      priority: 36,
      enabled: true,
      description: `模型 ${model.id} 元数据规则`,
    })),
    ...[
      {
        id: "gemini-omni-1.2-flash",
        output: 260640,
        videoPrice: 12,
        release: "2026-11-05",
        deprecated: false,
        seconds: 15,
      },
      {
        id: "gemini-omni-1.1-flash",
        output: 260640,
        videoPrice: 12,
        deprecated: true,
        seconds: 15,
      },
      {
        id: "gemini-omni-1.1-flash-preview",
        output: 57920,
        videoPrice: 17.5,
        release: "2026-08-27",
        deprecated: true,
        seconds: 10,
      },
    ].map((model) => ({
      id: `model-${model.id}`,
      matchType: "model" as const,
      matchValue: `(?:^|/)${model.id.replace(".", "\\.")}$`,
      useRegex: true,
      properties: {
        contextLength: 131072,
        maxOutputTokens: model.output,
        capabilities: {
          vision: true,
          video: true,
          videoGeneration: true,
          audio: false,
          document: false,
          toolUse: false,
          jsonOutput: false,
          prefixCompletion: false,
          thinking: true,
          thinkingConfigType: "none" as const,
          webSearch: false,
          codeExecution: false,
          fileSearch: false,
          computerUse: false,
        },
        pricing: {
          input: 1.5,
          output: 9,
          unit: "USD",
          note: `每百万 token，Google Cloud 标准价；output 为文本与思考输出，带同步音频的视频输出 $${model.videoPrice}/百万 video tokens，分辨率影响每秒 token 数；通过 Interactions API 使用`,
        },
        deprecated: model.deprecated,
        ...(model.release && { releaseDate: model.release }),
        description: `${model.id}：视频生成、编辑与延长，最长 ${model.seconds} 秒，支持同步音轨与 360p/720p/1080p/4K 输出${model.deprecated ? "；已废弃，建议迁移至 gemini-omni-1.2-flash" : "，支持独立视频超分辨率"}`,
      },
      priority: 36,
      enabled: true,
      description: `模型 ${model.id} 元数据规则`,
    })),
    {
      id: "model-gemini-3.8-flash-cyber",
      matchType: "model",
      matchValue: "gemini-3.8-flash-cyber",
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 65536,
        capabilities: { computerUse: false, fileSearch: false },
        pricing: {
          input: 1.5,
          output: 7.5,
          cacheHitInput: 0.15,
          unit: "USD",
          note: "每百万 token，Google Cloud 全球端点标准价，非全球端点加价 10%；Cyber 版本单独计价",
        },
        releaseDate: "2026-09-16",
        description:
          "Gemini 3.8 Flash Cyber：面向防御性网络安全的 Flash 后训练版本，需申请访问",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.8-flash-cyber 元数据规则",
    },
    {
      id: "model-gemini-4-argon",
      matchType: "model",
      matchValue: "(?:^|/)gemini-4-argon$",
      useRegex: true,
      properties: {
        group: "Gemini 4",
        capabilities: gemini4ArgonCapabilities,
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: {
          input: 4,
          output: 20,
          cacheHitInput: 0.2,
          unit: "USD",
          note: "每百万 token，Google Cloud 全球端点标准价，非全球端点加价 10%；2026-12-01 起恢复常规定价，输出含思考 token，仅支持隐式缓存",
        },
        releaseDate: "2026-10",
        deprecated: true,
        description:
          "Gemini 4 Argon：自 2026-12-15 起，Gemini API 旧项目请求转至 Gemini 4 Carbon 并按 Carbon 计费，建议使用 gemini-4-carbon。",
        recommendedFor: [
          "复杂编码",
          "数学与科学推理",
          "多步智能体",
          "长文档分析",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-4-argon 元数据规则",
    },
    {
      id: "model-gemini-3.8-flash",
      matchType: "model",
      matchValue: "gemini-3.8-flash",
      properties: {
        capabilities: { reasoningEffortOptions: ["low", "medium", "high"] },
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: geminiFlashIntroPricing,
        releaseDate: "2026-09",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.8 Flash 稳定版：最新一代（2026年9月）Flash 模型，在复杂编码、agentic 工作流与可靠多步执行上进一步提升，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.8-flash 元数据规则",
    },
    {
      id: "model-gemini-3.7-flash",
      matchType: "model",
      matchValue: "gemini-3.7-flash",
      properties: {
        pricing: geminiFlashIntroPricing,
        releaseDate: "2026-08",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.7 Flash 稳定版：上一代 Flash 模型（已随 3.8 发布降级为 legacy），专为复杂编码、agentic 工作流与可靠多步执行打造",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.7-flash 元数据规则",
    },
    {
      id: "model-gemini-3.6-flash",
      matchType: "model",
      matchValue: "gemini-3.6-flash",
      properties: {
        pricing: geminiFlashIntroPricing,
        releaseDate: "2026-07",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.6 Flash 稳定版：上一代 Flash 模型，在通用 agentic 与日常任务中平衡速度与多模态能力",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.6-flash 元数据规则",
    },
    {
      id: "model-gemini-3.5-flash-lite",
      matchType: "model",
      matchValue: "gemini-3.5-flash-lite",
      properties: {
        pricing: {
          input: 0.3,
          output: 2.5,
          cacheHitInput: 0.03,
          unit: "USD",
          note: "每百万 token，Google Cloud 全球端点标准价，非全球端点加价 10%；输出含思考 token",
        },
        releaseDate: "2026-07",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.5 Flash-Lite 稳定版：最快、最具性价比的 3.5 模型，面向高吞吐执行",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.5-flash-lite 元数据规则",
    },
    {
      id: "model-gemini-3.5-live-translate",
      matchType: "model",
      matchValue: "gemini-3.5-live-translate-preview",
      properties: {
        capabilities: {
          audio: true,
          audioGeneration: true,
        },
        releaseDate: "2026-08",
        description:
          "Gemini 3.5 Live Translate Preview：低延迟、实时的语音到语音翻译模型，支持 70+ 语言",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.5-live-translate-preview 元数据规则",
    },
    {
      id: "model-gemini-omni-flash",
      matchType: "modelPrefix",
      matchValue: "gemini-omni-flash",
      properties: {
        capabilities: {
          vision: true,
          videoGeneration: true,
        },
        releaseDate: "2026-06",
        description:
          "Gemini Omni Flash Preview：快速、对话式视频生成与编辑，支持自然语言迭代",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-omni-flash 元数据规则",
    },
    {
      id: "model-gemini-3.5-flash",
      matchType: "model",
      matchValue: "gemini-3.5-flash",
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: {
          input: 1.5,
          output: 9.0,
          cacheHitInput: 0.15,
          unit: "USD",
          note: "每百万 token，标准计费；输出含 thinking tokens",
        },
        releaseDate: "2026-05",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.5 Flash 稳定版：前代 Flash 模型（已降级为 legacy），提供基线速度与基础性能，适合常规高吞吐工作负载，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.5-flash 元数据规则",
    },
    {
      id: "model-gemini-3.1-pro-preview",
      matchType: "model",
      matchValue:
        "^(?:gemini-3\\.1-pro-preview|gemini-3\\.1-pro-preview-customtools)$",
      useRegex: true,
      properties: {
        capabilities: { reasoningEffortOptions: ["low", "medium", "high"] },
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: {
          input: 2.0,
          output: 12.0,
          cacheHitInput: 0.2,
          unit: "USD",
          note: "每百万 token，标准计费；超过 200K prompt 时价格更高",
        },
        releaseDate: "2026-02",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.1 Pro Preview：改进 3 Pro 系列可靠性、token 效率、工具使用和多步 agentic workflow，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description:
        "模型正则 gemini-3.1-pro-preview|gemini-3.1-pro-preview-customtools 元数据规则",
    },
    {
      id: "model-gemini-3.1-flash-lite",
      matchType: "model",
      matchValue: "gemini-3.1-flash-lite",
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 65536,
        pricing: {
          input: 0.25,
          output: 1.5,
          cacheHitInput: 0.025,
          unit: "USD",
          note: "每百万 token，标准计费；文本/图像/视频输入价",
        },
        releaseDate: "2026-05",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 3.1 Flash-Lite 稳定版：低延迟、低成本多模态模型，适合高频轻量任务、翻译和简单数据处理，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.1-flash-lite 元数据规则",
    },
    {
      id: "model-gemini-3.1-flash-lite-image",
      matchType: "model",
      matchValue: "gemini-3.1-flash-lite-image",
      properties: {
        contextLength: 65536,
        maxOutputTokens: 4096,
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
          vision: true,
        },
        pricing: {
          input: 0.25,
          output: 30.0,
          unit: "USD",
          note: "每百万 token，标准计费；图片输出按 image tokens 计费",
        },
        releaseDate: "2026-06",
        description:
          "Gemini 3.1 Flash Lite Image（Nano Banana 2 Lite）：面向高性价比与高吞吐场景的轻量图像生成与编辑模型，支持图文输入与快速图像输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.1-flash-lite-image 元数据规则",
    },
    {
      id: "model-gemini-3.1-flash-image",
      matchType: "model",
      matchValue: "gemini-3.1-flash-image",
      properties: {
        contextLength: 65536,
        maxOutputTokens: 32768,
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
          vision: true,
        },
        pricing: {
          input: 0.5,
          output: 3.0,
          unit: "USD",
          note: "每百万 token，标准计费；图片输出 $60/百万 tokens",
        },
        releaseDate: "2026-05",
        description:
          "Gemini 3.1 Flash Image：高速交互式图像生成模型，支持 0.5K/1K/2K/4K 图片输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.1-flash-image 元数据规则",
    },
    {
      id: "model-gemini-3-pro-image",
      matchType: "model",
      matchValue:
        "^(?:gemini-3-pro-image(?:-preview)?|nano-banana-pro(?:-preview)?)$",
      useRegex: true,
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini",
        tokenizer: "gemini",
        contextLength: 65536,
        maxOutputTokens: 32768,
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
          thinking: true,
          thinkingConfigType: "switch",
          vision: true,
        },
        releaseDate: "2026-05",
        description:
          "Gemini 3 Pro Image / Nano Banana Pro：面向专业资产生产的图像生成模型，使用 Thinking 跟随复杂指令，支持高保真文字与 1K/2K/4K 输出",
        recommendedFor: [
          "专业图像生成",
          "图像编辑",
          "高保真文字渲染",
          "品牌资产",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 gemini-3-pro-image|nano-banana-pro 元数据规则",
    },
    {
      id: "model-gemini-3.1-flash-live-preview",
      matchType: "model",
      matchValue: "gemini-3.1-flash-live-preview",
      properties: {
        pricing: {
          input: 0.75,
          output: 4.5,
          unit: "USD",
          note: "每百万 token，标准计费；音频/图像/视频另有按 token 或分钟计费",
        },
        releaseDate: "2026-05",
        description:
          "Gemini 3.1 Flash Live Preview：低延迟 audio-to-audio 实时对话模型，支持声学细节、多模态感知和搜索 grounding",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.1-flash-live-preview 元数据规则",
    },
    {
      id: "model-gemini-3.1-flash-tts-preview",
      matchType: "model",
      matchValue: "gemini-3.1-flash-tts-preview",
      properties: {
        pricing: {
          input: 1.0,
          output: 20.0,
          unit: "USD",
          note: "每百万 token，标准计费；音频 token 按 25 tokens/秒折算",
        },
        releaseDate: "2026-05",
        description: "Gemini 3.1 Flash TTS Preview：低延迟、可控语音生成模型",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.1-flash-tts-preview 元数据规则",
    },
    {
      id: "model-gemini-3.5-transcribe",
      matchType: "model",
      matchValue: "gemini-3.5-transcribe",
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini 3",
        tokenizer: "gemini",
        capabilities: {
          audio: true,
        },
        features: {
          audio: true,
        },
        description:
          "Gemini 3 Transcribe：面向音频文件的语音转写模型，适合把录音、视频音轨和会议内容转换为文字。",
        recommendedFor: ["语音转写", "会议记录", "字幕生成"],
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.5-transcribe 元数据规则",
    },
    {
      id: "model-gemini-3.5-transcribe-live",
      matchType: "model",
      matchValue: "gemini-3.5-transcribe-live",
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini 3",
        tokenizer: "gemini",
        capabilities: {
          audio: true,
        },
        features: {
          audio: true,
          streaming: true,
        },
        description:
          "Gemini 3 Transcribe Live：面向实时音频流的语音转写模型，适合实时字幕与实时会议转写。",
        recommendedFor: ["实时转写", "实时字幕", "直播听写"],
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-3.5-transcribe-live 元数据规则",
    },
    {
      id: "model-gemini-2.5-pro",
      matchType: "model",
      matchValue: "gemini-2.5-pro",
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 65536,
        releaseDate: "2025-06",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 2.5 Pro 稳定版：复杂推理、代码、数学、STEM、大型数据集和长文档分析模型，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-2.5-pro 元数据规则",
    },
    {
      id: "model-gemini-2.5-flash",
      matchType: "model",
      matchValue: "gemini-2.5-flash",
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 65536,
        releaseDate: "2025-06",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 2.5 Flash 稳定版：价格/性能均衡模型，适合低延迟、高吞吐、需要 thinking 的大规模 agentic 任务，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-2.5-flash 元数据规则",
    },
    {
      id: "model-gemini-2.5-flash-lite",
      matchType: "model",
      matchValue: "gemini-2.5-flash-lite",
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 65536,
        releaseDate: "2025-07",
        knowledgeCutoff: "2025-01",
        description:
          "Gemini 2.5 Flash-Lite 稳定版：最快、最省成本的 2.5 多模态模型，适合高频分类、简单抽取和低延迟场景，1M 上下文，65K 输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-2.5-flash-lite 元数据规则",
    },
    {
      id: "model-gemini-2.5-flash-image-details",
      matchType: "model",
      matchValue: "gemini-2.5-flash-image",
      properties: {
        contextLength: 65536,
        maxOutputTokens: 32768,
        releaseDate: "2025-10",
        knowledgeCutoff: "2025-06",
        description:
          "Gemini 2.5 Flash Image (Nano Banana) 稳定版：高速图像生成和对话式图像编辑模型，支持图文输入与图文输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-2.5-flash-image 元数据详情规则",
    },
    {
      id: "model-google-deprecated-specific",
      matchType: "model",
      matchValue:
        "^(?:gemini-3-(?:pro|flash)-preview|gemini-3-pro-image-preview|gemini-2\\.5-(?:pro|flash(?:-lite)?)-preview(?:-\\d{2}-\\d{4})?|gemini-2\\.5-flash-image-preview|gemini-1\\.5-(?:pro|flash).*)$",
      useRegex: true,
      properties: {
        deprecated: true,
      },
      priority: 36,
      enabled: true,
      description: "标注已废弃/已关闭的 Google Gemini 预览或 1.5 系列模型名",
    },
    {
      id: "model-gemini-embedding-2",
      matchType: "model",
      matchValue: "gemini-embedding-2",
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini Embedding",
        tokenizer: "gemini",
        contextLength: 8192,
        maxEmbeddingDimensions: 3072,
        recommendedEmbeddingDimensions: [768, 1536, 3072],
        capabilities: {
          embedding: true,
          vision: true,
          audio: true,
          video: true,
          document: true,
        },
        releaseDate: "2026-04",
        description:
          "Gemini Embedding 2：首个 Gemini 多模态嵌入模型，将文本、图像、视频、音频和 PDF 映射到统一向量空间，支持 128-3072 维可调输出",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-embedding-2 元数据规则",
    },
    {
      id: "model-gemini-embedding-001",
      matchType: "model",
      matchValue: "gemini-embedding-001",
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini Embedding",
        tokenizer: "gemini",
        contextLength: 2048,
        maxEmbeddingDimensions: 3072,
        capabilities: {
          embedding: true,
        },
        releaseDate: "2025-06",
        description:
          "Gemini Embedding 001：文本嵌入模型，支持 128-3072 维可调输出，适用于语义搜索、文档检索和推荐系统",
      },
      priority: 36,
      enabled: true,
      description: "模型 gemini-embedding-001 元数据规则",
    },
    {
      id: "model-google-embedding-deprecated",
      matchType: "model",
      matchValue:
        "^(?:text-embedding-004|embedding-001|embedding-gecko-001|gemini-embedding-exp(?:-03-07)?)$",
      useRegex: true,
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini Embedding",
        tokenizer: "gemini",
        deprecated: true,
        capabilities: {
          embedding: true,
        },
        description: "Google 旧版嵌入模型已废弃，请迁移到 gemini-embedding-001",
      },
      priority: 36,
      enabled: true,
      description: "标注已废弃的 Google 嵌入模型名",
    },

    // === Gemini 版本分组 ===
    // 保留所有带主版本号的 Gemini 路由的产品归属。聚合渠道可能把
    // `owned_by` 写成 openai；模型 ID 的产品身份必须优先于该传输渠道。
    {
      id: "model-regex-gemini-versioned",
      matchType: "modelPrefix",
      matchValue: "^gemini-\\d+(?:\\.\\d+)?(?:-|$)",
      useRegex: true,
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini",
      },
      priority: 21,
      enabled: true,
      description:
        "版本化 Gemini 模型的兜底分组，覆盖尚未单独登记的未来主版本与子版本",
    },
    {
      id: "model-regex-gemini-4",
      matchType: "modelPrefix",
      matchValue: "^gemini-4(?:\\.\\d+)?(?:-|$)",
      useRegex: true,
      properties: {
        group: "Gemini 4",
      },
      priority: 22,
      enabled: true,
      description: "Gemini 4 系列模型分组",
    },
    {
      id: "model-regex-gemini-3",
      matchType: "modelPrefix",
      matchValue: "^gemini-3(?:\\.\\d+)?(?:-|$)",
      useRegex: true,
      properties: {
        group: "Gemini 3",
        capabilities: {
          visionTokenCost: {
            calculationMethod: "gemini_2_0", // Gemini 3 系列沿用 2.0 的计算规则
            parameters: {},
          },
        },
      },
      priority: 22,
      enabled: true,
      description:
        "Gemini 3 系列模型分组（覆盖任意 3.x 子版本，包括 3.8、3.20 及其 Pro/Flash/Lite/Image/Live/TTS 变体）",
    },
    {
      id: "model-prefix-gemini-2.5",
      matchType: "modelPrefix",
      matchValue: "gemini-2.5",
      properties: {
        group: "Gemini 2",
        capabilities: {
          visionTokenCost: {
            calculationMethod: "gemini_2_0", // Gemini 2.5 沿用 2.0 的计算规则
            parameters: {},
          },
        },
      },
      priority: 22,
      enabled: true,
      description: "Gemini 2.x 系列模型分组（按主版本归入 Gemini 2）",
    },
    {
      id: "model-prefix-gemini-2.0",
      matchType: "modelPrefix",
      matchValue: "gemini-2.0",
      properties: {
        group: "Gemini 2",
        deprecated: true, // Google 官方已宣布 Gemini 2.0 系列废弃，即将关闭
        capabilities: {
          visionTokenCost: {
            calculationMethod: "gemini_2_0",
            parameters: {},
          },
        },
      },
      priority: 22,
      enabled: true,
      description:
        "Gemini 2.0 系列模型分组（已废弃，Gemini 2.0 Flash / Flash-Lite 即将关闭，请迁移至 2.5 系列）",
    },
    {
      id: "model-prefix-gemini-1.5",
      matchType: "modelPrefix",
      matchValue: "gemini-1.5",
      properties: {
        group: "Gemini 1",
      },
      priority: 22,
      enabled: true,
      description: "Gemini 1.5 系列模型分组",
    },

    // === Gemini 细分能力匹配（优先级 25-26） ===
    // Gemini 3/3.1/3.5 高级能力模型 (Thinking via thinkingLevel, Code Execution, Search)
    {
      id: "model-gemini-3x-advanced",
      matchType: "modelPrefix",
      matchValue: "gemini-3(?:\\.\\d+)?-(?:pro|flash)(?!.*(?:image|tts|live))",
      useRegex: true,
      properties: {
        capabilities: {
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["minimal", "low", "medium", "high"],
          codeExecution: true,
          fileSearch: true,
          webSearch: true,
        },
        description:
          "Gemini 3/3.1/3.5 高级模型（支持思考等级 thinkingLevel、代码执行、联网搜索），覆盖 Gemini 3.x 的 Pro/Flash 变体",
      },
      priority: 25,
      enabled: true,
      description:
        "模型正则 gemini-3(?:\\.\\d+)?-(?:pro|flash)(?!.*(?:image|tts|live)) 元数据规则",
    },
    // https://ai.google.dev/gemini-api/docs/thinking（2026-12-07 核对）
    {
      id: "model-gemini-3-pro-thinking-levels",
      matchType: "modelPrefix",
      matchValue: "^gemini-3-pro(?:-preview)?$",
      useRegex: true,
      properties: {
        capabilities: { reasoningEffortOptions: ["low", "high"] },
      },
      priority: 26,
      enabled: true,
      description: "Gemini 3 Pro 思考等级",
    },
    // Gemini 2.x 高级能力模型 (Thinking via thinkingBudget, Code Execution, Search)
    {
      id: "model-gemini-2.5-advanced",
      matchType: "modelPrefix",
      matchValue: "gemini-2\\.5-(?:pro|flash)(?!.*(?:image|tts|live))",
      useRegex: true,
      properties: {
        capabilities: {
          thinking: true,
          thinkingConfigType: "budget",
          codeExecution: true,
          fileSearch: true,
          webSearch: true,
        },
        description:
          "Gemini 2.x 高级模型（支持思考预算 thinkingBudget、代码执行、联网搜索），覆盖 Gemini 2.x 的 Pro/Flash 变体",
      },
      priority: 25,
      enabled: true,
      description:
        "模型正则 gemini-2\\.5-(?:pro|flash)(?!.*(?:image|tts|live)) 元数据规则",
    },
    // Gemini 2.0 Flash (Code Execution, Search)
    {
      id: "model-gemini-2.0-flash",
      matchType: "modelPrefix",
      matchValue: "gemini-2\\.0-flash(?!.*(?:image|live|lite))",
      useRegex: true,
      properties: {
        capabilities: {
          codeExecution: true,
          webSearch: true,
        },
        description: "Gemini 2.0 Flash（支持代码执行、联网搜索）",
      },
      priority: 25,
      enabled: true,
      description:
        "模型正则 gemini-2\\.0-flash(?!.*(?:image|live|lite)) 元数据规则",
    },
    // Gemini 图像生成模型（包括 Nano Banana 系列）
    {
      id: "model-gemini-image",
      matchType: "modelPrefix",
      matchValue: "gemini-.*image",
      useRegex: true,
      properties: {
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
        },
        description:
          "Gemini 图像生成模型（支持迭代微调），包括 Nano Banana 系列",
      },
      priority: 25,
      enabled: true,
      description: "模型正则 gemini-.*image 元数据规则",
    },
    // Gemini Live 实时对话模型（覆盖 2.5 和 3.x 系列）
    {
      id: "model-gemini-live",
      matchType: "modelPrefix",
      matchValue: "gemini-(?:2\\.5|3(?:\\.\\d+)?)-.*(?:live|native-audio)",
      useRegex: true,
      properties: {
        capabilities: {
          audio: true,
          video: true,
          thinking: true,
          webSearch: true,
        },
        description:
          "Gemini Live 实时对话模型（覆盖 2.5 Flash Native Audio / 3.1 Flash Live，支持音视频实时交互与联网搜索）",
      },
      priority: 25,
      enabled: true,
      description:
        "模型正则 gemini-(?:2\\.5|3(?:\\.\\d+)?)-.*(?:live|native-audio) 元数据规则",
    },
    // Gemini TTS 语音生成模型（覆盖 2.5 和 3.x 的 TTS 变体）
    {
      id: "model-gemini-tts",
      matchType: "modelPrefix",
      matchValue: "gemini-.*-tts",
      useRegex: true,
      properties: {
        capabilities: {
          audio: true,
          audioGeneration: true,
        },
        description:
          "Gemini TTS 语音生成模型（覆盖 2.5 Flash TTS / 2.5 Pro TTS / 3.1 Flash TTS）",
      },
      priority: 26,
      enabled: true,
      description: "模型正则 gemini-.*-tts 元数据规则",
    },

    // === Gemini 基础配置 ===
    {
      id: "model-prefix-gemini",
      matchType: "modelPrefix",
      matchValue: "gemini-(?!embedding(?:-|$))",
      useRegex: true,
      properties: {
        icon: `/model-icons/gemini-color.svg`,
        group: "Gemini",
        tokenizer: "gemini", // Gemini 系列使用专用分词器
        description:
          "Gemini 系列多模态模型，支持文本、图像、音频、视频与文档输入；具体版本可用的推理、生成与工具能力以渠道路由为准。",
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          toolUse: true,
          document: true, // 支持 PDF 文档（inline_data 方式，最多 3600 页）
          jsonOutput: true,
          prefixCompletion: true, // Gemini 原生支持续写
          visionTokenCost: {
            calculationMethod: "fixed",
            parameters: {
              costPerImage: 258, // Gemini 官方文档的预估值
            },
          },
          documentTokenCost: {
            calculationMethod: "per_page",
            tokensPerPage: 258, // Gemini 官方文档：每页 258 tokens
          },
        },
      },
      priority: 20,
      enabled: true,
      description:
        "Gemini 系列模型（基础配置：支持视觉、工具调用、文档处理和前缀续写）",
    },

    // === Gemma 系列 ===
    {
      id: "model-prefix-gemma4",
      matchType: "modelPrefix",
      matchValue: "gemma[-_]?4",
      useRegex: true,
      properties: {
        icon: `/model-icons/gemma-color.svg`,
        group: "Gemma 4",
        tokenizer: "gemini",
        contextLength: 131072,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        releaseDate: "2026-04",
        description:
          "Gemma 4 系列开放权重多模态模型，面向端侧和本地 agentic 应用，支持视觉、视频理解、工具调用和可选思考模式",
      },
      priority: 25,
      enabled: true,
      description: "模型正则 gemma[-_]?4 元数据规则",
    },
    {
      id: "model-gemma4-large-context",
      matchType: "modelPrefix",
      matchValue: "gemma[-_]?4.*(?:12b|26b|31b)",
      useRegex: true,
      properties: {
        contextLength: 262144,
        description:
          "Gemma 4 大上下文模型，支持最高 256K token 上下文，适合长文档、代码库和多步 agentic 任务",
      },
      priority: 26,
      enabled: true,
      description: "模型正则 gemma[-_]?4.*(?:12b|26b|31b) 元数据规则",
    },
    {
      id: "model-gemma4-audio",
      matchType: "modelPrefix",
      matchValue: "gemma[-_]?4.*(?:e2b|e4b|12b)",
      useRegex: true,
      properties: {
        capabilities: {
          audio: true,
        },
      },
      priority: 26,
      enabled: true,
      description: "模型正则 gemma[-_]?4.*(?:e2b|e4b|12b) 音频能力规则",
    },
    {
      id: "model-prefix-gemma3",
      matchType: "modelPrefix",
      matchValue: "gemma3",
      properties: {
        icon: `/model-icons/gemma-color.svg`,
        group: "Gemma",
        tokenizer: "gemini", // Gemma3 使用 gemini 分词器
        description: "Gemma 3 系列模型",
      },
      priority: 25, // 更高优先级以优先匹配 Gemma3
      enabled: true,
      description: "模型前缀 gemma3 元数据规则",
    },
    {
      id: "model-prefix-gemma",
      matchType: "modelPrefix",
      matchValue: "gemma-",
      properties: {
        icon: `/model-icons/gemma-color.svg`,
        group: "Gemma",
        tokenizer: "gemini", // Gemma 使用与 Gemini 相同的分词器
        description: "Gemma 系列模型",
      },
      priority: 20,
      enabled: true,
      description: "模型前缀 gemma- 元数据规则",
    },
  ];
