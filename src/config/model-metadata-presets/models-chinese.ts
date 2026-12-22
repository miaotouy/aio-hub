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
 * 国内其他模型前缀匹配规则
 *
 * 包括智谱 AI、Moonshot/Kimi、字节跳动、腾讯、百度、MiniMax、
 * 零一万物、百川、InternLM、MiniCPM、Skywork、RWKV 等。
 */
import type { LegacyModelMetadataRule } from "@aiohub/model-metadata-core";

import type { ModelMetadataProperties } from "../../types/model-metadata";

export const chineseModelRules: LegacyModelMetadataRule<ModelMetadataProperties>[] =
  [
    // === 智谱 AI 系列模型 ===
    {
      id: "model-glm-5-family",
      matchType: "model",
      matchValue: "(?:^|/)GLM-5(?:\\.\\d+)?(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zhipu-color.svg`,
        group: "Zhipu",
        tokenizer: "gpt4o",
        contextLength: 200000,
        maxOutputTokens: 128000,
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        description:
          "GLM-5 系列文本模型（GLM-5.1 / GLM-5 / GLM-5-Turbo 等）：200K 上下文、128K 输出，复杂软件工程与 Agent 任务，支持思考模式、函数调用与结构化输出",
        recommendedFor: [
          "代码生成",
          "Agent 工作流",
          "长上下文分析",
          "中文对话",
        ],
      },
      priority: 37,
      enabled: true,
      description:
        "模型正则 GLM-5 系列（含渠道、量化和免费后缀）元数据规则；GLM-5.2 至 GLM-5.4 由专用规则覆盖",
    },
    {
      id: "model-glm-5.4",
      matchType: "model",
      matchValue: "(?:^|/)glm-5[.-]4(?:[-:]\\d{6,8})?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/zai.svg",
        group: "Z AI",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        maxOutputTokens: 131072,
        pricing: {
          input: 8,
          output: 28,
          cacheHitInput: 2,
          unit: "CNY",
          note: "智谱开放平台每百万 token；缓存存储限时免费",
        },
        capabilities: {
          vision: true,
          video: true,
          document: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "max"],
          jsonOutput: true,
        },
        features: { streaming: true, functionCalling: true, vision: true },
        description:
          "GLM-5.4：支持图片、视频与文件输入，适合视觉编程和长程工具调用。1M 上下文、128K 输出，思考强度默认 max。",
      },
      priority: 38,
      enabled: true,
      description: "GLM-5.4 多模态模型规则",
    },
    {
      id: "model-glm-5.3",
      matchType: "model",
      matchValue: "(?:^|/)GLM-5\\.3(?![-:.]flash)(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zai.svg`,
        group: "Z AI",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        maxOutputTokens: 128000,
        pricing: {
          input: 8,
          output: 28,
          cacheHitInput: 2,
          unit: "CNY",
          note: "每百万 token；缓存存储限时免费",
        },
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "max"],
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-08-19",
        description:
          "GLM-5.3：智谱新一代旗舰文本模型，1M 上下文 / 128K 输出，始终开启思考并支持 low/high/max 三档强度，支持工具调用、结构化输出与上下文缓存；仅支持文本输入。",
        recommendedFor: [
          "代码生成",
          "Agent 工作流",
          "安全审计",
          "长上下文分析",
        ],
      },
      priority: 38,
      enabled: true,
      exclusive: true,
      description:
        "模型正则 GLM-5.3（2026-08-19 发布的旗舰文本模型）元数据规则",
    },
    {
      id: "model-glm-5.3-flash",
      matchType: "model",
      matchValue: "(?:^|/)GLM-5\\.3-Flash(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zai.svg`,
        group: "Z AI",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "max"],
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "GLM-5.3-Flash：GLM-5 系列首个原生多模态模型，采用独立训练的底模与混合注意力架构；支持视觉输入、可配置思考预算、工具调用和结构化输出。",
        recommendedFor: ["多模态 Agent", "图像理解", "代码生成", "复杂推理"],
      },
      priority: 38,
      enabled: true,
      exclusive: true,
      description: "模型正则 GLM-5.3-Flash（独立原生多模态底模）元数据规则",
    },
    {
      id: "model-glm-5.2",
      matchType: "model",
      matchValue: "(?:^|/)GLM-5\\.2(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        contextLength: 1000000,
        maxOutputTokens: 128000,
        pricing: {
          input: 8,
          output: 28,
          cacheHitInput: 2,
          unit: "CNY",
          note: "每百万 token；缓存存储限时免费",
        },
        releaseDate: "2026-06-16",
        description:
          "GLM-5.2：智谱长程任务旗舰文本模型，1M 无损上下文 / 128K 输出，支持思考模式（默认开启、可关闭）、函数调用与结构化输出；仅支持文本输入。",
      },
      priority: 38,
      enabled: true,
      description:
        "模型正则 GLM-5.2（2026-06-16 发布的旗舰文本模型）元数据规则",
    },
    {
      id: "model-glm-4.7-family",
      matchType: "model",
      matchValue: "(?:^|/)GLM-4\\.7(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zhipu-color.svg`,
        group: "Zhipu",
        tokenizer: "gpt4o",
        contextLength: 200000,
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "GLM-4.7 系列文本模型：面向推理、编码与 Agent 工作流，支持思考模式、函数调用和结构化输出；上下文与可用功能以实际渠道为准。",
        recommendedFor: [
          "代码生成",
          "Agent 工作流",
          "长上下文分析",
          "中文对话",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 GLM-4.7（含渠道后缀）元数据规则",
    },
    {
      id: "model-glm-4.6-family",
      matchType: "model",
      matchValue: "(?:^|/)GLM-4\\.6(?:-Air)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zhipu-color.svg`,
        group: "Zhipu",
        tokenizer: "gpt4o",
        contextLength: 200000,
        maxOutputTokens: 128000,
        pricing: {
          unit: "CNY",
          note: "不同渠道和 GLM-4.6 / Air 变体价格不同，以实际渠道为准",
        },
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2025-10",
        description:
          "GLM-4.6 文本系列：智谱 GLM-4 家族旗舰/轻量变体，200K 上下文，面向编码、推理和 Agent 工具调用。",
        recommendedFor: [
          "代码生成",
          "Agent 工作流",
          "长上下文分析",
          "中文对话",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 GLM-4.6 / GLM-4.6-Air 元数据规则",
    },
    {
      id: "model-glm-4.6v-family",
      matchType: "model",
      matchValue: "(?:^|/)GLM-4\\.6V(?:-FlashX|-Flash)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zhipu-color.svg`,
        group: "Zhipu",
        tokenizer: "gpt4o",
        contextLength: 128000,
        capabilities: {
          vision: true,
          document: true,
          toolUse: true,
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "GLM-4.6V 系列视觉理解模型，覆盖 GLM-4.6V、GLM-4.6V-FlashX 和 GLM-4.6V-Flash，128K 上下文，原生支持视觉 Function Call。",
        recommendedFor: [
          "图像理解",
          "多模态 Agent",
          "文档解析",
          "视觉工具调用",
        ],
      },
      priority: 36,
      enabled: true,
      description:
        "模型正则 GLM-4.6V / GLM-4.6V-FlashX / GLM-4.6V-Flash 元数据规则",
    },
    {
      id: "model-glm-ocr",
      matchType: "modelPrefix",
      matchValue: "(?:^|/)glm-ocr(?:[:._-][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/zai.svg`,
        group: "Z AI",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          document: true,
          jsonOutput: true,
        },
        features: {
          vision: true,
        },
        description:
          "GLM-OCR：Z.AI / 智谱面向文档和图像文字识别的视觉语言模型，兼容常见精度或渠道后缀。",
        recommendedFor: ["OCR", "文档解析", "表格识别", "票据识别"],
      },
      priority: 30,
      enabled: true,
      description: "模型正则 GLM-OCR 家族元数据规则",
    },
    {
      id: "model-prefix-glm",
      matchType: "modelPrefix",
      matchValue: "glm-",
      properties: {
        icon: `/model-icons/chatglm-color.svg`,
        group: "Zhipu",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "GLM 系列模型图标",
    },
    {
      id: "model-prefix-chatglm",
      matchType: "modelPrefix",
      matchValue: "chatglm-",
      properties: {
        icon: `/model-icons/chatglm-color.svg`,
        group: "Zhipu",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "ChatGLM 系列模型图标",
    },

    // === Moonshot/Kimi 系列模型 ===
    {
      id: "model-prefix-moonshot",
      matchType: "modelPrefix",
      matchValue: "moonshot-",
      properties: {
        icon: `/model-icons/moonshot.svg`,
        group: "Kimi",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "Moonshot 系列模型图标",
    },
    {
      id: "model-prefix-kimi",
      matchType: "modelPrefix",
      matchValue: "kimi-",
      properties: {
        icon: `/model-icons/kimi-color.svg`,
        group: "Kimi",
        tokenizer: "gpt4o",
        description:
          "Kimi 系列模型（Moonshot AI）：面向长上下文对话、推理与 Agent 工作流；具体能力以模型版本和渠道为准。",
      },
      priority: 20,
      enabled: true,
      description: "Kimi 系列模型基础元数据",
    },
    {
      id: "model-kimi-k2.5-k2.6-family",
      matchType: "model",
      matchValue: "(?:^|/)kimi-k2\\.(?:5|6)(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/kimi-color.svg`,
        group: "Kimi",
        tokenizer: "gpt4o",
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Kimi K2.5 / K2.6 系列：Moonshot 面向代码、推理和 Agent 工作流的模型，支持思考模式、工具调用和结构化输出；聚合渠道的具体模型额度以路由配置为准。",
        recommendedFor: ["Agent 工作流", "代码生成", "复杂推理", "结构化输出"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Kimi K2.5 / K2.6（含渠道后缀）元数据规则",
    },
    {
      id: "model-kimi-k2.7-code",
      matchType: "model",
      matchValue: "(?:^|/)kimi-k2\\.7-code(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/kimi-color.svg`,
        group: "Kimi",
        tokenizer: "gpt4o",
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Kimi K2.7 Code：面向软件工程与 Agent 编程工作流的 Kimi 路由，支持思考模式、工具调用和结构化输出。",
        recommendedFor: ["代码生成", "代码审查", "Agent 工作流"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Kimi K2.7 Code（含渠道后缀）元数据规则",
    },
    // 官方规格，2026-12-02 核对：
    // https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart
    // https://platform.kimi.com/docs/api/chat
    {
      id: "model-kimi-k3.1-pro",
      matchType: "model",
      matchValue: "(?:^|/)kimi-k3\\.1-pro(?:-highspeed)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/kimi-color.svg",
        group: "Kimi",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        maxOutputTokens: 1048576,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "max"],
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Kimi K3.1 Pro / Highspeed：面向编码、3D 创作与长程智能体任务，支持图像/视频输入与结构化输出；1M 共享上下文，默认输出 131K、最大输出随剩余上下文调整；思考始终开启，高速版输出速度约为标准版的 2–3 倍",
        recommendedFor: ["代码生成", "3D 创作", "复杂推理", "Agent 工作流"],
      },
      priority: 37,
      enabled: true,
      description: "Kimi K3.1 Pro 与 Highspeed 元数据规则",
    },
    {
      id: "model-kimi-k3",
      matchType: "model",
      matchValue: "(?:^|/)kimi-k3(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/kimi-color.svg`,
        group: "Kimi",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        maxOutputTokens: 1048576,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high", "max"],
        },
        description:
          "Kimi K3：原生视觉推理与智能体模型，支持图像/视频、工具调用和结构化输出；1M 共享上下文，默认输出 131K、最大输出随剩余上下文调整；思考始终开启，支持 low / high / max 推理强度。",
        recommendedFor: ["图像理解", "复杂推理", "多模态对话"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Kimi K3（含渠道后缀）元数据规则",
    },

    // === 字节跳动豆包系列模型 ===
    {
      id: "model-prefix-doubao",
      matchType: "modelPrefix",
      matchValue: "doubao-",
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "豆包系列模型图标",
    },
    ...[
      {
        id: "model-doubao-seed-evolving",
        name: "Doubao Seed Evolving",
        matchValue: "(?:^|/)doubao-seed-evolving(?:[-:.][\\w.-]+)?$",
        efforts: [
          "none",
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
          "ultra",
        ],
      },
      {
        id: "model-doubao-seed-2-2-turbo",
        name: "Doubao Seed / Coze 2.2 Turbo",
        matchValue:
          "(?:^|/)(?:doubao-seed|coze)-2[.-]2-turbo(?:-\\d{6})?(?::[\\w.-]+)?$",
        efforts: ["none", "low", "high", "max"],
      },
    ].map(({ id, name, matchValue, efforts }) => ({
      id,
      matchType: "model" as const,
      matchValue,
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        maxOutputTokens: 262144,
        pricing: {
          input: 3,
          output: 15,
          cacheHitInput: 0.15,
          unit: "CNY",
          note: "每百万 token，输入与缓存命中按非音频计；音频输入 ¥45、缓存命中 ¥2.25；缓存存储 ¥0.017/百万 token/小时",
        },
        capabilities: {
          vision: true,
          video: true,
          audio: true,
          document: true,
          prefixCompletion: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort" as const,
          reasoningEffortOptions: efforts,
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description: `${name}：1M 上下文、256K 输出，支持图像、视频、音频与 PDF 理解，可处理 GUI 任务、工具调用与结构化输出。`,
        recommendedFor: [
          "Agent 工作流",
          "代码生成",
          "长上下文分析",
          "GUI 自动化",
        ],
      },
      priority: 36,
      enabled: true,
      description: `${name} 模型元数据规则`,
    })),
    {
      id: "model-doubao-seed-2-1-pro",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]1-pro(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        maxOutputTokens: 262144,
        pricing: {
          input: 6,
          output: 30,
          cacheHitInput: 1.2,
          unit: "CNY",
          note: "每百万 token；缓存存储 0.017 元/百万 token/小时",
        },
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-09-15",
        description:
          "Doubao Seed 2.1 Pro：豆包旗舰多模态模型，1M 上下文 / 256K 输出，支持图像与视频理解、GUI 任务处理、工具调用、结构化输出和深度思考。",
        recommendedFor: [
          "复杂推理",
          "Agent 工作流",
          "长上下文分析",
          "多模态任务",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.1 Pro（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-2-1-pro-260628",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]1-pro-260628(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        contextLength: 262144,
        maxOutputTokens: 262144,
        releaseDate: "2026-06-28",
        description:
          "Doubao Seed 2.1 Pro（260628）：256K 上下文版本，支持多模态理解、GUI 任务处理、工具调用、结构化输出和深度思考。",
      },
      priority: 37,
      enabled: true,
      description:
        "模型正则 Doubao Seed 2.1 Pro 260628 版本（256K 上下文）覆盖规则",
    },
    {
      id: "model-doubao-seed-2-1-lite",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]1-lite(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        maxOutputTokens: 262144,
        pricing: {
          input: 0.8,
          output: 2.7,
          cacheHitInput: 0.16,
          unit: "CNY",
          note: "每百万 token；音频输入 12 元/百万 token，缓存存储 0.017 元/百万 token/小时",
        },
        capabilities: {
          vision: true,
          video: true,
          audio: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-09-15",
        description:
          "Doubao Seed 2.1 Lite：豆包高性价比多模态模型，1M 上下文 / 256K 输出，额外支持音频理解，具备图像/视频理解、GUI 任务处理、工具调用、结构化输出和深度思考。",
        recommendedFor: [
          "高并发对话",
          "多模态任务",
          "文档分析",
          "低成本 Agent",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.1 Lite（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-2-1-turbo",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]1-turbo(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 262144,
        maxOutputTokens: 262144,
        pricing: {
          input: 3,
          output: 15,
          cacheHitInput: 0.6,
          unit: "CNY",
          note: "每百万 token；缓存存储 0.017 元/百万 token/小时",
        },
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-06-28",
        description:
          "Doubao Seed 2.1 Turbo：256K 上下文 / 256K 输出的多模态模型，兼顾质量与吞吐，支持图像/视频理解、GUI 任务处理、工具调用、结构化输出和深度思考。",
        recommendedFor: ["通用对话", "多模态任务", "Agent 工作流"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.1 Turbo（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-2-0-pro",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]0-pro(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 262144,
        maxOutputTokens: 131072,
        pricing: {
          input: 3.2,
          output: 16,
          cacheHitInput: 0.64,
          unit: "CNY",
          note: "每百万 token，按输入长度分段计价；缓存存储 0.017 元/百万 token/小时",
        },
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-02-15",
        description:
          "Doubao Seed 2.0 Pro：256K 上下文 / 128K 输出（最大输入 224K），支持图像/视频理解、视觉定位、GUI 任务处理、工具调用、结构化输出和深度思考。",
        recommendedFor: ["复杂推理", "多模态任务", "Agent 工作流"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.0 Pro（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-2-0-lite",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]0-lite(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 262144,
        maxOutputTokens: 131072,
        pricing: {
          input: 0.6,
          output: 3.6,
          cacheHitInput: 0.12,
          unit: "CNY",
          note: "每百万 token，按输入长度分段计价；音频输入 9 元/百万 token",
        },
        capabilities: {
          vision: true,
          video: true,
          audio: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-04-28",
        description:
          "Doubao Seed 2.0 Lite（LTS）：256K 上下文 / 128K 输出，支持音频、图像与视频理解、GUI 任务处理、工具调用、结构化输出和深度思考，适合高并发生产负载。",
        recommendedFor: ["高并发对话", "多模态任务", "低成本 Agent"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.0 Lite（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-2-0-mini",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]0-mini(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 262144,
        maxOutputTokens: 131072,
        pricing: {
          input: 0.2,
          output: 2,
          cacheHitInput: 0.04,
          unit: "CNY",
          note: "每百万 token，按输入长度分段计价；音频输入 3 元/百万 token",
        },
        capabilities: {
          vision: true,
          video: true,
          audio: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
          computerUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-04-28",
        description:
          "Doubao Seed 2.0 Mini（LTS）：256K 上下文 / 128K 输出的轻量多模态模型，支持音频、图像与视频理解、工具调用、结构化输出和深度思考。",
        recommendedFor: ["低成本对话", "批量处理", "轻量 Agent"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.0 Mini（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-2-0-code",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-2[.-]0-code(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 262144,
        maxOutputTokens: 131072,
        pricing: {
          input: 3.2,
          output: 16,
          cacheHitInput: 0.64,
          unit: "CNY",
          note: "每百万 token，按输入长度分段计价",
        },
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Doubao Seed 2.0 Code Preview：面向编程与 Agent 任务的 256K 上下文代码模型，仅支持文本输入，具备工具调用、结构化输出和深度思考。",
        recommendedFor: ["代码生成", "代码审查", "Agent 工作流"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 2.0 Code（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-character",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-character(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 131072,
        maxOutputTokens: 32768,
        pricing: {
          input: 0.8,
          output: 2,
          cacheHitInput: 0.16,
          unit: "CNY",
          note: "每百万 token，按输入长度分段计价；超过 32K 输入后价格上浮",
        },
        capabilities: {
          vision: true,
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Doubao Seed Character：角色扮演与陪伴对话模型，128K 上下文 / 32K 输出，支持多模态理解与工具调用；260628 版本额外支持深度思考与结构化输出。",
        recommendedFor: ["角色扮演", "陪伴对话", "对话创作"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed Character（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-character-260628",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-character-260628(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        releaseDate: "2026-06-28",
        capabilities: {
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
      },
      priority: 37,
      enabled: true,
      description: "模型正则 Doubao Seed Character 260628 版本能力补充规则",
    },
    {
      id: "model-doubao-seed-translation",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-translation(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 4096,
        maxOutputTokens: 3072,
        pricing: {
          input: 1.2,
          output: 3.6,
          unit: "CNY",
          note: "每百万 token",
        },
        features: {
          streaming: true,
        },
        description:
          "Doubao Seed Translation：面向翻译增强场景的专用模型，4K 上下文 / 3K 输出，适合多语言互译与本地化；不支持工具调用和多模态输入。",
        recommendedFor: ["机器翻译", "多语言本地化"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed Translation（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-embedding-vision",
      matchType: "model",
      matchValue: "(?:^|/)doubao-embedding-vision(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 128000,
        pricing: {
          input: 0.7,
          output: 1.8,
          unit: "CNY",
          note: "文本输入 0.7 元/百万 token，图片输入 1.8 元/百万 token",
        },
        capabilities: {
          embedding: true,
          vision: true,
          video: true,
        },
        description:
          "Doubao Embedding Vision：多模态向量化模型，支持文本、图片和视频输入，128K 上下文，最高 2048 维并支持降维到 1024 维使用。",
        recommendedFor: ["多模态检索", "语义搜索", "向量数据库"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Embedding Vision（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seedream-5-5",
      matchType: "model",
      matchValue: "(?:^|/)(?:doubao-)?seedream-5[.-]5(?:-\\d{6})?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/doubao-color.svg",
        group: "ByteDance",
        capabilities: {
          imageGeneration: true,
          vision: true,
          iterativeRefinement: true,
        },
        description:
          "Doubao Seedream 5.5：支持多轮图像编辑、参考图生成、图层拆分与透明 PNG 输出。输入图 ¥0.05/张，输出图 ¥0.13/张，图层按张计费。",
      },
      priority: 36,
      enabled: true,
      description: "Doubao Seedream 5.5 图像生成与编辑",
    },
    {
      id: "model-doubao-seedream-5-0",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seedream-5[.-]0(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        capabilities: {
          imageGeneration: true,
          vision: true,
          iterativeRefinement: true,
        },
        releaseDate: "2026-06-28",
        description:
          "Doubao Seedream 5.0：豆包图像创作模型，支持文生图、单图/多参考图生图与图层拆分；Pro 质量更高，Flash 更偏速率与成本。",
        recommendedFor: ["文生图", "图像编辑", "参考图生成"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seedream 5.0 系列（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seedream-5-0-flash",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seedream-5[.-]0-flash(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        releaseDate: "2026-09-15",
        description:
          "Doubao Seedream 5.0 Flash：豆包高速图像创作模型，支持文生图与多参考图生图，适合高频、低成本出图。",
      },
      priority: 37,
      enabled: true,
      description: "模型正则 Doubao Seedream 5.0 Flash（含渠道后缀）覆盖规则",
    },
    {
      id: "model-doubao-seedream-4-x",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seedream-4[.-][05](?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        capabilities: {
          imageGeneration: true,
          vision: true,
          iterativeRefinement: true,
        },
        description:
          "Doubao Seedream 4.x：豆包上一代图像创作模型，支持文生图、单图/多参考图生图与组图生成。",
        recommendedFor: ["文生图", "图像编辑", "组图生成"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seedream 4.x 系列（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seedance-2-6",
      matchType: "model",
      matchValue: "(?:^|/)(?:doubao-)?seedance-2[.-]6(?:-\\d{6})?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/doubao-color.svg",
        group: "ByteDance",
        capabilities: {
          videoGeneration: true,
          vision: true,
          video: true,
          audio: true,
        },
        description:
          "Doubao Seedance 2.6：支持图片、视频与音频参考，生成、编辑或延长 4–30 秒视频，可选 720p、1080p 和 4K。",
      },
      priority: 36,
      enabled: true,
      description: "Doubao Seedance 2.6 视频生成与编辑",
    },
    {
      id: "model-doubao-seedance-2-5",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seedance-2[.-]5(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        releaseDate: "2026-06-28",
        description:
          "Doubao Seedance 2.5：豆包旗舰视频生成模型，支持全模态参考、首尾帧、文生视频、编辑与延长视频，4–30 秒，标准版最高 4K，Flash 版最高 720p。",
        recommendedFor: ["视频生成", "多模态参考生视频", "视频编辑"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seedance 2.5（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seedance-2-0",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seedance-2[.-]0(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        releaseDate: "2026-01-28",
        description:
          "Doubao Seedance 2.0：豆包视频生成模型，支持全模态参考、首尾帧、文生视频、编辑与延长视频，最高 4K、4~15 秒；Fast/Mini 为提速与低成本变体。",
        recommendedFor: ["视频生成", "参考生视频", "视频编辑"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seedance 2.0 系列（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-seed-1-6",
      matchType: "model",
      matchValue: "(?:^|/)doubao-seed-1[.-]6(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        contextLength: 262144,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Doubao Seed 1.6：豆包上一代多模态模型，256K 上下文，支持图像/视频理解、工具调用、结构化输出和可切换的深度思考；具体能力与价格以渠道为准。",
        recommendedFor: ["通用对话", "多模态任务", "代码补全"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Doubao Seed 1.6 系列（含渠道后缀）元数据规则",
    },
    {
      id: "model-doubao-legacy-pro",
      matchType: "model",
      matchValue:
        "(?:^|/)doubao-(?:1[.-]5-(?:pro|vision-pro)|pro-(?:256k|128k)|lite-128k)(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/doubao-color.svg`,
        group: "ByteDance",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "豆包 Pro / Lite 早期模型：支持文本对话与工具调用，Pro 系列提供 128K 或 256K 上下文，1.5 Pro 系列支持视觉理解；具体能力与价格以渠道为准。",
        recommendedFor: ["通用对话", "长文本处理"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则豆包 Pro / Lite 早期模型（含渠道后缀）元数据规则",
    },

    // === 腾讯混元系列模型 ===
    {
      id: "model-prefix-hunyuan",
      matchType: "modelPrefix",
      matchValue: "hunyuan-",
      properties: {
        icon: `/model-icons/hunyuan-color.svg`,
        group: "Hunyuan",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "混元系列模型图标",
    },
    {
      id: "model-hunyuan-mt-7b",
      matchType: "model",
      matchValue: "(?:^|/)hunyuan-mt-7b(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/hunyuan-color.svg`,
        group: "Hunyuan",
        tokenizer: "gpt4o",
        description:
          "Hunyuan-MT-7B：腾讯混元机器翻译模型，适合多语言翻译与本地化；它不是通用工具调用模型。",
        recommendedFor: ["机器翻译", "多语言本地化"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 Hunyuan-MT-7B（含渠道前缀和后缀）元数据规则",
    },
    {
      id: "model-hunyuan-hy3-hy4",
      matchType: "model",
      matchValue: "^hy[34](?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/hunyuan-color.svg`,
        group: "Hunyuan",
        tokenizer: "gpt4o",
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Hunyuan HY3 / HY4 系列：腾讯混元混合推理模型，面向代码、工具调用与 Agent 工作流；能力开关和配额以渠道实际配置为准。",
        recommendedFor: ["Agent 工作流", "代码生成", "复杂推理"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 Hunyuan HY3 / HY4（含渠道后缀）元数据规则",
    },
    {
      id: "model-hunyuan-hy4",
      matchType: "model",
      matchValue: "^hy4(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/hunyuan-color.svg`,
        group: "Hunyuan",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        releaseDate: "2026-08-28",
        description:
          "Hunyuan HY4（Hy4 preview）：腾讯混元新一代 MoE 旗舰，770B 总参数 / 49B 激活、1M 上下文，默认高强度思考（可 no_think 关闭），面向代码、工具调用与 Agent 工作流；Apache 2.0 开源权重。",
        recommendedFor: [
          "Agent 工作流",
          "代码生成",
          "复杂推理",
          "长上下文分析",
        ],
      },
      priority: 40,
      enabled: true,
      exclusive: true,
      description:
        "模型正则 Hunyuan HY4 / Hy4 preview（含量化与渠道后缀）元数据规则",
    },

    {
      id: "model-minimax-m3.1-flash",
      matchType: "model",
      matchValue: "(?:^|/)MiniMax-M3\\.1-Flash$",
      useRegex: true,
      properties: {
        icon: "/model-icons/minimax-color.svg",
        group: "MiniMax",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        maxOutputTokens: 524288,
        capabilities: {
          vision: true,
          video: true,
          audio: false,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        pricing: {
          input: 0.15,
          output: 0.6,
          cacheHitInput: 0.015,
          unit: "USD",
          note: "MiniMax 国际平台标准计费，每百万 token；推理默认 max",
        },
        description:
          "MiniMax M3.1 Flash：开放权重多模态 MoE，支持文本、图像和视频输入，1M 上下文，面向代码与 Agent；推理从 low 至 max，模型始终思考。",
        recommendedFor: ["多模态 Agent", "代码生成", "长上下文分析"],
      },
      priority: 38,
      enabled: true,
      description: "MiniMax M3.1 Flash 精确元数据",
    },
    {
      id: "model-ernie-5.5-flash-preview",
      matchType: "model",
      matchValue: "(?:^|/)ernie-5\\.5-flash-preview(?:-(?:bf16|fp8))?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/wenxin-color.svg",
        group: "Baidu",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        capabilities: {
          vision: false,
          audio: false,
          video: false,
          toolUse: true,
          thinking: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "ERNIE 5.5 Flash Preview：百度 Apache 2.0 开放权重文本推理模型，最高 1M 上下文，支持代码、工具调用与 Agent；模型始终思考，API 价格以渠道为准。",
        recommendedFor: ["代码生成", "工具调用", "自部署"],
      },
      priority: 38,
      enabled: true,
      description: "ERNIE 5.5 Flash Preview 与权重量化变体",
    },
    {
      id: "model-ling-3.1-flash",
      matchType: "model",
      matchValue: "(?:^|/)ling-3\\.1-flash(?:-1019)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/ling.png",
        group: "InclusionAI",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        capabilities: {
          vision: false,
          audio: false,
          video: false,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Ling 3.1 Flash / 1019：InclusionAI 开放权重文本 MoE，560B 总参数、25B 激活，1M 上下文，支持思考开关、工具调用与代码任务。",
        recommendedFor: ["代码生成", "Agent 工作流", "自部署"],
      },
      priority: 38,
      enabled: true,
      description: "Ling 3.1 Flash 与 1019 更新",
    },
    {
      id: "model-ling-3.2-air",
      matchType: "model",
      matchValue: "(?:^|/)ling-3\\.2-air$",
      useRegex: true,
      properties: {
        icon: "/model-icons/ling.png",
        group: "InclusionAI",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          video: true,
          audio: false,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Ling 3.2 Air：InclusionAI 开放权重多模态 MoE，124B 总参数、5.5B 激活，支持图像、视频、工具调用与思考开关；官方部署示例使用 256K 上下文，上限以宿主配置为准。",
        recommendedFor: ["多模态 Agent", "文档理解", "自部署"],
      },
      priority: 38,
      enabled: true,
      description: "Ling 3.2 Air 多模态与工具能力",
    },

    // === 百度文心系列模型 ===
    {
      id: "model-prefix-ernie",
      matchType: "modelPrefix",
      matchValue: "ernie-",
      properties: {
        icon: `/model-icons/wenxin-color.svg`,
        group: "Baidu",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "ERNIE 系列模型图标",
    },

    // === MiniMax 系列模型 ===
    ...[
      { id: "minimax-m4", input: 5, output: 20, cacheHitInput: 0.3 },
      { id: "minimax-m4-highspeed", input: 10, output: 40, cacheHitInput: 0.6 },
    ].map(({ id, ...pricing }) => ({
      id: `model-${id}`,
      matchType: "model" as const,
      matchValue: `(?:^|/)${id}(?::[\\w.-]+)?$`,
      useRegex: true,
      properties: {
        icon: "/model-icons/minimax-color.svg",
        group: "MiniMax",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        maxOutputTokens: 262144,
        pricing: {
          ...pricing,
          unit: "CNY",
          note: "MiniMax 国内按量计费，每百万 token",
        },
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort" as const,
          reasoningEffortOptions: ["low", "medium", "high", "xhigh", "max"],
        },
        adaptiveThinking: true,
        description: `MiniMax M4${id.endsWith("highspeed") ? " 高速版" : ""}：支持图像和视频理解、工具调用与自适应思考，1M 上下文、256K 输出，默认思考强度 max。`,
      },
      priority: 37,
      enabled: true,
      description: `${id} 多模态能力与价格`,
    })),
    {
      id: "model-minimax-m3",
      matchType: "model",
      matchValue: "(?:^|/)MiniMax-M3$",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        capabilities: {
          thinking: true,
          thinkingConfigType: "switch",
          vision: true,
          toolUse: true,
          jsonOutput: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description:
          "MiniMax-M3：MiniMax M 系列语言模型，原生多模态、1M 上下文，面向 Agent 推理、工具调用、代码和长上下文任务。",
        recommendedFor: [
          "Agent 工作流",
          "代码生成",
          "长上下文分析",
          "多模态任务",
        ],
      },
      priority: 37,
      enabled: true,
      description: "模型正则 MiniMax-M3 元数据规则",
    },
    {
      id: "model-minimax-m2-family",
      matchType: "model",
      matchValue:
        "(?:^|/)MiniMax-M(?:2\\.7(?:-highspeed)?|2\\.5(?:-highspeed)?)$",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        tokenizer: "gpt4o",
        contextLength: 204800,
        capabilities: {
          thinking: true,
          thinkingConfigType: "switch",
          toolUse: true,
          jsonOutput: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description:
          "MiniMax-M2.7 / M2.5 系列语言模型，覆盖 highspeed 极速版，204.8K 上下文，适合 Agent、代码和长文档任务。",
        recommendedFor: [
          "Agent 工作流",
          "代码生成",
          "长文档分析",
          "高吞吐对话",
        ],
      },
      priority: 36,
      enabled: true,
      description:
        "模型正则 MiniMax-M2.7 / M2.7-highspeed / M2.5 / M2.5-highspeed 元数据规则",
    },
    {
      id: "model-minimax-m2-legacy-family",
      matchType: "model",
      matchValue: "(?:^|/)MiniMax-M(?:2\\.1(?:-highspeed)?|2)$",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        tokenizer: "gpt4o",
        capabilities: {
          thinking: true,
          thinkingConfigType: "switch",
          toolUse: true,
          jsonOutput: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description:
          "MiniMax-M2.1 / M2 历史语言模型，覆盖 highspeed 极速版，适合代码、Agent 和多轮对话任务。",
        recommendedFor: [
          "代码生成",
          "Agent 工作流",
          "中文对话",
          "历史模型兼容",
        ],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 MiniMax-M2.1 / M2.1-highspeed / M2 元数据规则",
    },
    {
      id: "model-minimax-hailuo-2-family",
      matchType: "model",
      matchValue: "(?:^|/)MiniMax[-_ ]Hailuo[-_ ](?:2\\.3(?:[-_ ]Fast)?|02)$",
      useRegex: true,
      properties: {
        icon: `/model-icons/hailuo-color.svg`,
        group: "MiniMax",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        features: {
          vision: true,
        },
        description:
          "MiniMax Hailuo 2 系列视频生成模型，覆盖 Hailuo 2.3、2.3 Fast 和 Hailuo 02 历史模型。",
        recommendedFor: ["文生视频", "图生视频", "短片生成", "创意视频"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 MiniMax Hailuo 2.3 / 2.3 Fast / 02 元数据规则",
    },
    {
      id: "model-minimax-speech-family",
      matchType: "model",
      matchValue: "(?:^|/)Speech-(?:2\\.8|2\\.6|02)-(?:HD|Turbo)$",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        capabilities: {
          audioGeneration: true,
        },
        features: {
          audio: true,
        },
        description:
          "MiniMax Speech 系列语音生成模型，覆盖 2.8、2.6 和 02 的 HD / Turbo 变体。",
        recommendedFor: ["语音合成", "配音", "情绪语音", "低延迟 TTS"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 MiniMax Speech HD / Turbo 元数据规则",
    },
    {
      id: "model-minimax-image-01-family",
      matchType: "model",
      matchValue: "(?:^|/)image-01(?:-live)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        capabilities: {
          imageGeneration: true,
          vision: true,
        },
        features: {
          vision: true,
        },
        description:
          "MiniMax image-01 系列图像生成模型，覆盖 image-01 和 image-01-live，支持文生图和图生图场景。",
        recommendedFor: ["图像生成", "图生图", "卡通风格", "插画创作"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 MiniMax image-01 / image-01-live 元数据规则",
    },
    {
      id: "model-minimax-music-family",
      matchType: "model",
      matchValue: "(?:^|/)music-(?:2\\.6|cover)(?:-free)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        capabilities: {
          musicGeneration: true,
          audio: true,
        },
        features: {
          audio: true,
        },
        description:
          "MiniMax music 系列音乐生成模型，覆盖 music-2.6、music-cover 及其 free 变体。",
        recommendedFor: ["音乐生成", "翻唱生成", "歌词创作", "风格迁移"],
      },
      priority: 35,
      enabled: true,
      description:
        "模型正则 MiniMax music-2.6 / music-cover / free 变体元数据规则",
    },
    {
      id: "model-prefix-minimax-m-family",
      matchType: "modelPrefix",
      matchValue: "MiniMax[-/]?M(?:1|2(?:\\.\\d+)?|3)(?:-[\\w.-]+)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        tokenizer: "gpt4o",
        capabilities: {
          thinking: true,
          toolUse: true,
        },
        description:
          "MiniMax M 系列长上下文推理模型，覆盖 MiniMax-M1、MiniMax-M2/M2.x 和 MiniMax-M3 变体。",
      },
      priority: 30,
      enabled: true,
      description: "模型正则 MiniMax M 系列元数据规则",
    },
    {
      id: "model-prefix-abab",
      matchType: "modelPrefix",
      matchValue: "abab",
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "MiniMax ABAB 系列模型图标",
    },
    {
      id: "model-prefix-minimax",
      matchType: "modelPrefix",
      matchValue: "minimax-",
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "MiniMax 系列模型图标",
    },
    {
      id: "model-prefix-minimax-m2",
      matchType: "modelPrefix",
      matchValue: "minimax-m2",
      properties: {
        icon: `/model-icons/minimax-color.svg`,
        group: "MiniMax",
        description: "MiniMax M2 系列模型",
      },
      priority: 25,
      enabled: true,
      description: "模型前缀 minimax-m2 元数据规则",
    },

    // === 零一万物系列模型 ===
    {
      id: "model-prefix-yi",
      matchType: "modelPrefix",
      matchValue: "yi-",
      properties: {
        icon: `/model-icons/yi-color.svg`,
        group: "Yi",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "Yi 系列模型图标",
    },

    // === 百川系列模型 ===
    {
      id: "model-prefix-baichuan",
      matchType: "modelPrefix",
      matchValue: "baichuan",
      properties: {
        icon: `/model-icons/baichuan-color.svg`,
        group: "Baichuan",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "百川系列模型图标",
    },

    // === InternLM 系列模型 ===
    {
      id: "model-prefix-intern-s1",
      matchType: "modelPrefix",
      matchValue: "intern-s1",
      properties: {
        icon: `/model-icons/internlm-color.svg`,
        group: "InternLM",
        tokenizer: "gpt4o",
        capabilities: {
          thinking: true,
          thinkingConfigType: "switch",
          toolUse: true,
        },
        description: "Intern-S1 系列推理模型（上海 AI 实验室）",
      },
      priority: 25,
      enabled: true,
      description: "模型前缀 intern-s1 元数据规则",
    },
    {
      id: "model-prefix-internvl",
      matchType: "modelPrefix",
      matchValue: "internvl",
      properties: {
        icon: `/model-icons/internlm-color.svg`,
        group: "InternLM",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
        },
        description: "InternVL 系列视觉语言模型（上海 AI 实验室）",
      },
      priority: 20,
      enabled: true,
      description: "模型前缀 internvl 元数据规则",
    },
    {
      id: "model-prefix-internlm",
      matchType: "modelPrefix",
      matchValue: "internlm",
      properties: {
        icon: `/model-icons/internlm-color.svg`,
        group: "InternLM",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "InternLM 系列模型图标",
    },

    // === MiniCPM 系列模型 ===
    {
      id: "model-prefix-minicpm",
      matchType: "modelPrefix",
      matchValue: "minicpm",
      properties: {
        group: "MiniCPM",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description: "MiniCPM 系列模型（面壁智能）",
      },
      priority: 20,
      enabled: true,
      description: "模型前缀 minicpm 元数据规则",
    },

    // === Skywork 系列模型 ===
    {
      id: "model-prefix-skywork",
      matchType: "modelPrefix",
      matchValue: "skywork",
      properties: {
        icon: `/model-icons/skywork-color.svg`,
        group: "Skywork",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "Skywork 系列模型图标",
    },

    // === RWKV 系列模型 ===
    {
      id: "model-prefix-rwkv",
      matchType: "modelPrefix",
      matchValue: "rwkv",
      properties: {
        icon: `/model-icons/rwkv-color.svg`,
        group: "RWKV",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "RWKV 系列模型图标",
    },

    // === 字节跳动 Seed 系列模型 ===
    {
      id: "model-prefix-bytedance-seed",
      matchType: "modelPrefix",
      matchValue: "^(?:bytedance-seed|seed-)",
      useRegex: true,
      properties: {
        icon: `/model-icons/bytedance-color.svg`,
        group: "ByteDance",
      },
      priority: 20,
      enabled: true,
      description: "字节跳动 Seed 系列模型图标",
    },
    {
      id: "model-prefix-hunter-alpha",
      matchType: "modelPrefix",
      matchValue: "hunter-alpha",
      properties: {
        icon: `/model-icons/bytedance-color.svg`,
        group: "ByteDance",
        description: "Hunter Alpha 模型",
      },
      priority: 25,
      enabled: true,
      description: "模型前缀 hunter-alpha 元数据规则",
    },

    // === StepFun 系列模型 ===
    {
      id: "model-step-5",
      matchType: "model",
      matchValue: "(?:^|/)step-5(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/stepfun-color.svg`,
        group: "StepFun",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        maxOutputTokens: 65536,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        releaseDate: "2026-09",
        description:
          "Step 5 Preview：阶跃星辰（StepFun）旗舰多模态模型，面向长程 Agent 任务，百万级上下文，支持图像/视频理解、思考模式与工具调用。",
        recommendedFor: [
          "Agent 工作流",
          "长上下文分析",
          "多模态任务",
          "复杂推理",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Step 5（含渠道后缀）元数据规则",
    },
    {
      id: "model-prefix-step-models",
      matchType: "modelPrefix",
      matchValue: "step-",
      properties: {
        icon: `/model-icons/stepfun-color.svg`,
        group: "StepFun",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "StepFun step- 模型 ID 兜底分组",
    },
    {
      id: "model-prefix-stepfun",
      matchType: "modelPrefix",
      matchValue: "stepfun",
      properties: {
        icon: `/model-icons/stepfun-color.svg`,
        group: "StepFun",
      },
      priority: 20,
      enabled: true,
      description: "StepFun 系列模型图标",
    },

    // === 昆仑万维 SkyReels ===
    {
      id: "model-prefix-skyreels",
      matchType: "modelPrefix",
      matchValue: "skyreels",
      properties: {
        icon: `/model-icons/skyreels.svg`,
        group: "Kunlun",
        capabilities: {
          videoGeneration: true,
        },
        description: "昆仑万维 SkyReels 视频生成模型",
      },
      priority: 30,
      enabled: true,
      description: "模型前缀 skyreels 元数据规则",
    },

    // === 生数科技 Vidu ===
    {
      id: "model-prefix-vidu",
      matchType: "modelPrefix",
      matchValue: "vidu",
      properties: {
        icon: `/model-icons/vidu.svg`,
        group: "ShengShu",
        capabilities: {
          videoGeneration: true,
        },
        description: "生数科技 Vidu 视频生成模型",
      },
      priority: 30,
      enabled: true,
      description: "模型前缀 vidu 元数据规则",
    },

    // === 小米 MiMo ===
    {
      id: "model-prefix-mimo",
      matchType: "modelPrefix",
      matchValue: "mimo",
      properties: {
        icon: `/model-icons/xiaomimimo.svg`,
        group: "Xiaomi",
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "小米 MiMo 系列推理与 Agent 模型，支持工具调用、思考模式和结构化输出；具体多模态能力以版本和渠道为准。",
        recommendedFor: ["Agent 工作流", "代码生成", "复杂推理", "结构化输出"],
      },
      priority: 25,
      enabled: true,
      description: "模型前缀 MiMo 元数据规则",
    },
    {
      id: "model-mimo-v2.5-family",
      matchType: "model",
      matchValue: "(?:^|/)mimo-v2\\.5(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        contextLength: 1000000,
        capabilities: {
          vision: true,
        },
        description:
          "MiMo-V2.5：小米原生多模态推理模型，支持图像理解、工具调用与思考模式，1M 上下文；渠道路由的能力开关以实际配置为准。",
        recommendedFor: [
          "多模态 Agent",
          "图像理解",
          "复杂推理",
          "长上下文分析",
        ],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 MiMo-V2.5（含渠道后缀）元数据规则",
    },
    {
      id: "model-mimo-v2.6-family",
      matchType: "model",
      matchValue: "(?:^|/)mimo-v2\\.6(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        contextLength: 1048576,
        maxOutputTokens: 131072,
        capabilities: {
          vision: true,
          video: true,
          audio: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
          jsonOutput: true,
        },
        releaseDate: "2026-09",
        description:
          "MiMo-V2.6 系列：小米开源全模态模型，支持文本/图像/视频/音频输入，1M 上下文、131K 输出，Pro 变体登顶开源综合榜；含 Flash 与 UltraSpeed 高速变体。",
        recommendedFor: [
          "多模态 Agent",
          "长上下文分析",
          "代码生成",
          "复杂推理",
        ],
      },
      priority: 36,
      enabled: true,
      description:
        "模型正则 MiMo-V2.6（含 Pro / Flash / UltraSpeed 与渠道后缀）元数据规则",
    },

    // === 盘古系列模型 ===
    {
      id: "model-prefix-pangu",
      matchType: "modelPrefix",
      matchValue: "pangu",
      properties: {
        icon: `/model-icons/ascend_tribe.png`,
        group: "Pangu",
      },
      priority: 20,
      enabled: true,
      description: "盘古系列模型图标",
    },

    // === MOSS 系列模型 ===
    {
      id: "model-prefix-moss",
      matchType: "modelPrefix",
      matchValue: "moss",
      properties: {
        icon: `/model-icons/openmoss.svg`,
        group: "MOSS",
      },
      priority: 20,
      enabled: true,
      description: "MOSS 系列模型图标",
    },

    // === FunAudioLLM 系列模型 ===
    {
      id: "model-prefix-funaudiollm",
      matchType: "modelPrefix",
      matchValue: "cosyvoice|sensevoice",
      useRegex: true,
      properties: {
        icon: `/model-icons/FunAudioLLM.png`,
        group: "FunAudioLLM",
        description:
          "FunAudioLLM 语音模型系列；CosyVoice 用于语音合成，SenseVoice 用于语音理解或转写。",
      },
      priority: 20,
      enabled: true,
      description: "FunAudioLLM 系列基础元数据",
    },
    {
      id: "model-cosyvoice",
      matchType: "model",
      matchValue:
        "(?:^|/)cosyvoice(?:\\d+(?:[.-]\\d+)?[a-z0-9._-]*)?(?:[:._-][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/FunAudioLLM.png`,
        group: "FunAudioLLM",
        capabilities: {
          audioGeneration: true,
        },
        description:
          "CosyVoice 语音合成模型：将文本生成自然语音；具体可用音色、语言和流式能力以所接入渠道为准。",
        recommendedFor: ["语音合成", "配音", "多语言 TTS"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 CosyVoice（含版本、规模和渠道后缀）元数据规则",
    },
    {
      id: "model-paddleocr-vl",
      matchType: "model",
      matchValue: "(?:^|/)paddleocr-vl(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        group: "PaddleOCR",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          document: true,
          jsonOutput: true,
        },
        features: {
          vision: true,
        },
        description:
          "PaddleOCR-VL：PaddlePaddle 面向文档图像理解与 OCR 的视觉语言模型，适合文字识别、版面解析、表格和票据处理。",
        recommendedFor: ["OCR", "文档解析", "表格识别", "票据识别"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 PaddleOCR-VL（含版本和渠道前缀）元数据规则",
    },

    // === IndexTeam 系列模型 ===
    {
      id: "model-prefix-indextts",
      matchType: "modelPrefix",
      matchValue: "indextts",
      properties: {
        icon: `/model-icons/IndexTeam.svg`,
        group: "IndexTeam",
      },
      priority: 20,
      enabled: true,
      description: "IndexTTS 系列模型图标",
    },

    // === 网易有道 BCE 系列模型 ===
    {
      id: "model-prefix-bce",
      matchType: "modelPrefix",
      matchValue: "bce-",
      properties: {
        icon: `/model-icons/netease-youdao.svg`,
        group: "Netease Youdao",
      },
      priority: 20,
      enabled: true,
      description: "网易有道 BCE 系列模型图标",
    },

    // === FishAudio 系列模型 ===
    {
      id: "model-prefix-fish-speech",
      matchType: "modelPrefix",
      matchValue: "fish-speech",
      properties: {
        icon: `/model-icons/fishaudio.svg`,
        group: "FishAudio",
      },
      priority: 20,
      enabled: true,
      description: "FishAudio 系列模型图标",
    },

    // === 快手 Kolors 系列模型 ===
    {
      id: "model-prefix-kolors",
      matchType: "modelPrefix",
      matchValue: "kolors|kat-coder",
      useRegex: true,
      properties: {
        icon: `/model-icons/kolors-color.svg`,
        group: "Kwai",
      },
      priority: 20,
      enabled: true,
      description: "Kolors 系列模型图标",
    },

    // === Inclusion AI 系列模型 ===
    {
      id: "model-prefix-inclusionai",
      matchType: "modelPrefix",
      matchValue: "inclusionai|ling|elephant",
      useRegex: true,
      properties: {
        icon: `/model-icons/ling.png`,
        group: "InclusionAI",
      },
      priority: 20,
      enabled: true,
      description: "Inclusion AI (灵) 系列模型图标",
    },

    // === Agnes AI (Sapiens AI) 系列模型 ===
    {
      id: "model-agnes-3.0-flash",
      matchType: "model",
      matchValue: "agnes-3.0-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          thinking: true,
          thinkingConfigType: "budget",
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Agnes-3.0-Flash：Agnes AI 新一代快速多模态模型，适合标题生成、图片理解/转写、推理和工具调用。",
        recommendedFor: ["标题生成", "图片转写", "复杂推理", "Agent 工作流"],
      },
      priority: 31,
      enabled: true,
      description: "Agnes-3.0-Flash 最新模型元数据",
    },
    {
      id: "model-agnes-2.5-pro-beta",
      matchType: "model",
      matchValue: "agnes-2.5-pro-beta",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        capabilities: {
          vision: true,
          thinking: true,
          thinkingConfigType: "budget",
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Agnes-2.5-Pro-Beta：2.5 Pro 的 Beta 路由，支持图片理解、复杂推理与 Agent 工具调用。",
        recommendedFor: ["复杂推理", "图片转写", "代码生成", "Agent 工作流"],
      },
      priority: 31,
      enabled: true,
      description: "Agnes-2.5-Pro-Beta 模型元数据",
    },
    {
      id: "model-agnes-image-2.5-flash",
      matchType: "model",
      matchValue: "agnes-image-2.5-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
          vision: true,
        },
        features: {
          vision: true,
        },
        description:
          "Agnes-Image-2.5-Flash：新一代图像生成与编辑模型，支持文生图、图生图与多图参考。",
        recommendedFor: ["图像生成", "图像编辑", "多图合成"],
      },
      priority: 31,
      enabled: true,
      description: "Agnes-Image-2.5-Flash 最新模型元数据",
    },
    {
      id: "model-agnes-video-2.5-flash",
      matchType: "model",
      matchValue: "agnes-video-2.5-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        features: {
          vision: true,
        },
        description:
          "Agnes-Video-2.5-Flash：快速视频生成与图生视频模型，支持图片参考创作。",
        recommendedFor: ["文生视频", "图生视频", "短视频创作"],
      },
      priority: 31,
      enabled: true,
      description: "Agnes-Video-2.5-Flash 最新模型元数据",
    },
    {
      id: "model-agnes-2.5-flash",
      matchType: "model",
      matchValue: "agnes-2.5-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        contextLength: 512000,
        maxOutputTokens: 65536,
        capabilities: {
          vision: true,
          thinking: true,
          thinkingConfigType: "budget",
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Agnes-2.5-Flash：512K 上下文、65.5K 输出上限，支持图片理解、思考、工具调用与流式对话；适合标题生成和图片转写。",
        recommendedFor: ["代码生成", "复杂推理", "多轮对话"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-2.5-Flash 思考模型元数据",
    },

    {
      id: "model-agnes-2.5-pro-alpha",
      matchType: "model",
      matchValue: "agnes-2.5-pro-alpha",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        capabilities: {
          thinking: true,
          thinkingConfigType: "budget",
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Agnes-2.5-Pro-Alpha 是 Agnes 2.5 系列的高性能预览文本模型，适用于复杂推理、代码生成与 Agent 工具调用。",
        recommendedFor: ["复杂推理", "代码生成", "Agent 工作流"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-2.5-Pro-Alpha 模型元数据",
    },
    {
      id: "model-agnes-2.5-pro",
      matchType: "model",
      matchValue: "agnes-2.5-pro",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        capabilities: {
          thinking: true,
          thinkingConfigType: "budget",
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Agnes-2.5-Pro 是 Agnes 2.5 系列高性能文本模型，适用于复杂推理、代码生成与 Agent 工具调用。",
        recommendedFor: ["复杂推理", "代码生成", "Agent 工作流"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-2.5-Pro 模型元数据",
    },
    {
      id: "model-agnes-image-2.0-flash",
      matchType: "model",
      matchValue: "agnes-image-2.0-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
        },
        features: {
          vision: true,
        },
        description:
          "Agnes-Image-2.0-Flash 是 Agnes 图像生成与编辑模型，适用于文生图、图生图和多图参考创作。",
        recommendedFor: ["图像生成", "图像编辑", "多图合成"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-Image-2.0-Flash 模型元数据",
    },
    {
      id: "model-agnes-image-2.1-flash",
      matchType: "model",
      matchValue: "agnes-image-2.1-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
        },
        features: {
          vision: true,
        },
        description:
          "Agnes-Image-2.1-Flash 是 Agnes 图像生成与编辑模型，适用于文生图、图生图和多图参考创作。",
        recommendedFor: ["图像生成", "图像编辑", "多图合成"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-Image-2.1-Flash 模型元数据",
    },
    {
      id: "model-agnes-video-2.5",
      matchType: "model",
      matchValue: "agnes-video-2.5",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        features: {
          vision: true,
        },
        description:
          "Agnes-Video-2.5 是 Agnes 异步视频生成模型，适用于文生视频、图生视频和多图参考视频创作。",
        recommendedFor: ["文生视频", "图生视频", "多图参考视频"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-Video-2.5 模型元数据",
    },
    {
      id: "model-agnes-video-v2.0",
      matchType: "model",
      matchValue: "agnes-video-v2.0",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        features: {
          vision: true,
        },
        description:
          "Agnes-Video-V2.0 是 Agnes 异步视频生成模型，适用于文生视频、图生视频和多图参考视频创作。",
        recommendedFor: ["文生视频", "图生视频", "多图参考视频"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-Video-V2.0 模型元数据",
    },
    // === Agnes AI (Sapiens AI) 系列模型 ===
    {
      id: "model-agnes-2.0-flash",
      matchType: "model",
      matchValue: "agnes-2.0-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 65500,
        pricing: {
          input: 0.1,
          output: 0.2,
          unit: "USD",
          note: "每百万 token",
        },
        capabilities: {
          thinking: true,
          thinkingConfigType: "budget",
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Agnes-2.0-Flash 是 Sapiens AI 开发的快速语言模型，面向 Agent 工作流、工具调用、编码、推理和多轮对话。",
        recommendedFor: ["Agent 工作流", "代码生成", "工具调用", "多轮对话"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-2.0-Flash 官方模型元数据",
    },
    {
      id: "model-agnes-1.5-flash",
      matchType: "model",
      matchValue: "agnes-1.5-flash",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 65500,
        pricing: {
          input: 0.07,
          output: 0.15,
          unit: "USD",
          note: "每百万 token；最大输出 65.5K token",
        },
        capabilities: {
          vision: true,
        },
        features: {
          streaming: true,
          vision: true,
        },
        description:
          "Agnes-1.5-Flash 是低延迟、高并发、低成本部署优化的轻量大语言模型，支持文本和图片多模态输入。",
        recommendedFor: ["实时对话", "高并发服务", "多模态输入"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-1.5-Flash 官方模型元数据",
    },
    {
      id: "model-agnes-1.5-pro",
      matchType: "model",
      matchValue: "agnes-1.5-pro",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 256000,
        pricing: {
          input: 0.16,
          output: 0.8,
          unit: "USD",
          note: "每百万 token；官方已标记 Deprecated",
        },
        capabilities: {
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Agnes-1.5-Pro 是面向高级自然语言理解、生成和推理的文本模型，官方文档已标记为 Deprecated。",
        recommendedFor: ["复杂推理", "文本生成"],
      },
      priority: 30,
      enabled: true,
      description: "Agnes-1.5-Pro 官方模型元数据（Deprecated）",
    },
    {
      id: "model-prefix-agnes-image",
      matchType: "modelPrefix",
      matchValue: "agnes-image-",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          imageGeneration: true,
          iterativeRefinement: true,
        },
        pricing: {
          unit: "USD",
          note: "官方定价 $0.003 / image",
        },
        description:
          "Agnes Image 系列图像生成与编辑模型，支持文生图、图生图、多图输入和 OpenAI Images API 兼容请求结构。",
        recommendedFor: ["图像生成", "图像编辑", "多图合成"],
      },
      priority: 25,
      enabled: true,
      description: "Agnes Image 系列模型元数据",
    },
    {
      id: "model-prefix-agnes-video",
      matchType: "modelPrefix",
      matchValue: "agnes-video-",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        capabilities: {
          videoGeneration: true,
          vision: true,
        },
        pricing: {
          unit: "USD",
          note: "官方定价 $0.005 / second",
        },
        description:
          "Agnes Video 系列异步视频生成模型，支持文生视频、图生视频、多图参考视频和关键帧动画。",
        recommendedFor: ["文生视频", "图生视频", "关键帧动画"],
      },
      priority: 25,
      enabled: true,
      description: "Agnes Video 系列模型元数据",
    },
    {
      id: "model-prefix-agnes",
      matchType: "modelPrefix",
      matchValue: "agnes-",
      properties: {
        icon: `/model-icons/agnes.png`,
        group: "Agnes AI",
        tokenizer: "gpt4o",
        description: "Agnes AI / Sapiens AI 系列模型",
      },
      priority: 20,
      enabled: true,
      description: "Agnes 系列模型图标",
    },
  ];
