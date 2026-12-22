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
 * 国际其他模型前缀匹配规则
 *
 * 包括 xAI (Grok)、Meta (Llama)、Mistral、Cohere、AI21、Microsoft (Phi)、
 * Stability AI、BAAI、Black Forest Labs (FLUX) 等。
 */
import type { LegacyModelMetadataRule } from "@aiohub/model-metadata-core";
import type { ModelMetadataProperties } from "../../types/model-metadata";

export const internationalModelRules: LegacyModelMetadataRule<ModelMetadataProperties>[] =
  [
    // === Perplexity 系列模型 ===
    {
      id: "model-prefix-sonar",
      matchType: "modelPrefix",
      matchValue: "sonar",
      properties: {
        icon: `/model-icons/perplexity-color.svg`,
        group: "Perplexity",
        tokenizer: "gpt4o",
        capabilities: {
          webSearch: true,
          toolUse: true,
        },
        description:
          "Perplexity Sonar 系列搜索增强模型（Sonar / Sonar Pro / Reasoning Pro / Deep Research）",
      },
      priority: 20,
      enabled: true,
      description: "模型前缀 sonar 元数据规则",
    },
    {
      id: "model-sonar-reasoning-pro",
      matchType: "model",
      matchValue: "sonar-reasoning-pro",
      properties: {
        icon: `/model-icons/perplexity-color.svg`,
        group: "Perplexity",
        tokenizer: "gpt4o",
        capabilities: {
          webSearch: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "switch",
        },
        description:
          "Sonar Reasoning Pro：高级多步 CoT 推理与增强检索，面向复杂问题求解与深度分析",
        recommendedFor: ["复杂推理", "深度问答", "多源信息整合"],
      },
      priority: 30,
      enabled: true,
      description: "模型 sonar-reasoning-pro 元数据规则",
    },
    {
      id: "model-sonar-deep-research",
      matchType: "model",
      matchValue: "sonar-deep-research",
      properties: {
        icon: `/model-icons/perplexity-color.svg`,
        group: "Perplexity",
        tokenizer: "gpt4o",
        capabilities: {
          webSearch: true,
          fileSearch: true,
          thinking: true,
          thinkingConfigType: "switch",
        },
        description:
          "Sonar Deep Research：穷尽式多源研究工作流，自动规划并生成带引用的深度报告",
        recommendedFor: ["深度研究", "报告生成", "文献综述"],
      },
      priority: 30,
      enabled: true,
      description: "模型 sonar-deep-research 元数据规则",
    },
    // === xAI 系列模型 ===
    {
      id: "model-prefix-grok",
      matchType: "modelPrefix",
      matchValue: "grok-",
      properties: {
        icon: `/model-icons/grok.svg`,
        group: "xAI",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "Grok 系列模型图标",
    },
    {
      id: "model-grok-4.5",
      matchType: "model",
      matchValue: "(?:^|/)grok-4\\.5(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/grok.svg`,
        group: "xAI",
        tokenizer: "gpt4o",
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high"],
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Grok 4.5：xAI 的推理与 Agent 模型，支持可配置推理、工具调用和结构化输出；上下文上限与具体能力以渠道路由为准。",
        recommendedFor: ["Agent 工作流", "复杂推理", "结构化输出"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 Grok 4.5（含渠道后缀）元数据规则",
    },
    {
      id: "model-prefix-imagine",
      matchType: "modelPrefix",
      matchValue: "imagine-",
      properties: {
        icon: `/model-icons/xai.svg`,
        group: "xAI",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "xAI Imagine 系列模型图标",
    },
    {
      id: "model-grok-image",
      matchType: "modelPrefix",
      matchValue: "grok-.*image",
      useRegex: true,
      properties: {
        icon: `/model-icons/grok.svg`,
        group: "xAI",
        capabilities: {
          imageGeneration: true,
        },
        description: "Grok 图像生成与编辑模型",
      },
      priority: 30,
      enabled: true,
      description: "模型正则 grok-.*image 元数据规则",
    },
    {
      id: "model-grok-4.6",
      matchType: "model",
      matchValue: "(?:^|/)grok[-.]4[-.]6(?::free)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/grok.svg`,
        group: "xAI",
        tokenizer: "gpt4o",
        contextLength: 500000,
        maxOutputTokens: 128000,
        pricing: {
          input: 2.0,
          output: 6.0,
          unit: "USD",
          note: "每百万 token；聚合渠道的 :free 变体价格以渠道为准",
        },
        capabilities: {
          vision: true,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high"],
        },
        description:
          "Grok 4.6：xAI 旗舰模型，agentic 工具调用、低幻觉、可配置推理，500K 上下文。",
        recommendedFor: [
          "工具调用",
          "代码生成",
          "长上下文分析",
          "Agent 工作流",
        ],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 grok 4.6 元数据规则",
    },
    {
      id: "model-grok-4.7",
      matchType: "model",
      matchValue: "(?:^|/)grok[-.]4[-.]7(?::free)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/grok.svg`,
        group: "xAI",
        tokenizer: "gpt4o",
        contextLength: 500000,
        maxOutputTokens: 500000,
        pricing: {
          input: 2.0,
          output: 6.0,
          cacheHitInput: 0.5,
          unit: "USD",
          note: "每百万 token；聚合渠道的 :free 变体价格以渠道为准",
        },
        capabilities: {
          vision: true,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high"],
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        description:
          "Grok 4.7：xAI 最新旗舰模型（2026-09-21 发布），agentic 工具调用、低幻觉、可配置推理，500K 上下文。",
        recommendedFor: [
          "工具调用",
          "代码生成",
          "长上下文分析",
          "Agent 工作流",
        ],
      },
      priority: 37,
      enabled: true,
      description: "模型正则 grok 4.7 元数据规则",
    },
    {
      id: "model-grok-4.1-fast",
      matchType: "model",
      matchValue:
        "(?:^|/)(?:grok[-.]4[-.]1[-.]fast|grok-4-1-fast-(?:non-)?reasoning)(?::free)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/grok.svg`,
        group: "xAI",
        tokenizer: "gpt4o",
        contextLength: 2000000,
        maxOutputTokens: 30000,
        pricing: {
          input: 0.2,
          output: 0.5,
          cacheHitInput: 0.05,
          unit: "USD",
          note: "每百万 token；聚合渠道的 :free 变体价格以渠道为准",
        },
        capabilities: {
          vision: true,
          toolUse: true,
          jsonOutput: true,
        },
        description:
          "Grok 4.1 Fast / Non-Reasoning：xAI 面向高速 agentic tool calling 的多模态长上下文模型，支持 2M token 上下文。",
        recommendedFor: ["工具调用", "长上下文分析", "高吞吐对话"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 grok 4.1 fast 元数据规则",
    },

    // 2026-12-02：榜单候选经厂商文档核对，来源见模型元数据架构文档。
    {
      id: "model-muse-wonder-ember",
      matchType: "model",
      matchValue: "(?:^|/)(?:muse-wonder-1\\.0|muse-ember-1\\.[01])$",
      useRegex: true,
      properties: {
        icon: "/model-icons/meta-color.svg",
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          document: true,
          toolUse: true,
          computerUse: true,
          webSearch: true,
          jsonOutput: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: [
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
          ],
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Muse Wonder / Ember：Meta 多模态推理模型，支持 1M 上下文、工具调用、计算机操作、搜索与结构化输出。",
      },
      priority: 38,
      enabled: true,
      description: "Muse Wonder / Ember 共享能力",
    },
    {
      id: "model-muse-wonder-1.0",
      matchType: "model",
      matchValue: "(?:^|/)muse-wonder-1\\.0$",
      useRegex: true,
      properties: {
        pricing: {
          input: 4,
          output: 20,
          cacheHitInput: 0.2,
          unit: "USD",
          note: "Meta Model API Standard，每百万 token；搜索另计 $2.50/千次查询",
        },
        description:
          "Muse Wonder 1.0：预览版多模态模型，面向复杂软件工程和长程 Agent。Muse Wonder Full 由 Muse Code 订阅提供。",
        recommendedFor: ["复杂代码任务", "长程 Agent", "计算机操作"],
      },
      priority: 39,
      enabled: true,
      description: "Muse Wonder 1.0 价格",
    },
    {
      id: "model-muse-ember-1.1",
      matchType: "model",
      matchValue: "(?:^|/)muse-ember-1\\.1$",
      useRegex: true,
      properties: {
        maxOutputTokens: 524288,
        pricing: {
          input: 0.07,
          output: 0.35,
          cacheHitInput: 0.002,
          unit: "USD",
          note: "Meta Model API Standard，每百万 token，所有上下文长度同价",
        },
        description:
          "Muse Ember 1.1：面向批量多模态处理与智能体子任务，1M 上下文、512K 输出，支持 minimal 至 max 推理。",
      },
      priority: 39,
      enabled: true,
      description: "Muse Ember 1.1 价格与输出限制",
    },
    {
      id: "model-muse-ember-1.0",
      matchType: "model",
      matchValue: "(?:^|/)muse-ember-1\\.0$",
      useRegex: true,
      properties: {
        maxOutputTokens: 524288,
        pricing: {
          input: 0.1,
          output: 0.5,
          cacheHitInput: 0.004,
          unit: "USD",
          note: "Meta Model API Standard，每百万 token；输入超过 200K（含缓存）时整次请求按输入 $0.30、输出 $1.50、缓存 $0.012 计费；搜索 $2.50/千次查询",
        },
        description:
          "Muse Ember 1.0：Meta 高吞吐多模态执行模型，1M 上下文、512K 输出，支持 minimal 至 max 推理。",
        recommendedFor: ["批量处理", "Agent 子任务", "路由分类"],
      },
      priority: 39,
      enabled: true,
      description: "Muse Ember 1.0 价格与输出限制",
    },
    {
      id: "model-muse-spark-open",
      matchType: "model",
      matchValue: "(?:^|/)muse-spark-open(?:-816b-a42b)?(?:-(?:bf16|nvfp4))?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/meta-color.svg",
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high", "xhigh"],
        },
        description:
          "Muse Spark Open：Meta 开放权重多模态 MoE，816B 总参数、42B 激活，1M 上下文。自部署或通过托管渠道使用，价格以渠道为准。",
        recommendedFor: ["多模态 Agent", "代码生成", "自部署"],
      },
      priority: 38,
      enabled: true,
      description: "Muse Spark Open 模型与权重 ID",
    },
    {
      id: "model-muse-glimmer-1.5",
      matchType: "model",
      matchValue:
        "(?:^|/)muse-glimmer-1\\.5(?:-30b(?:-(?:bf16|nvfp4|gguf|int4))?)?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/meta-color.svg",
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        capabilities: {
          vision: true,
          video: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high", "xhigh"],
        },
        description:
          "Muse Glimmer 1.5：30B 开放权重模型，支持图像与视频输入、并行工具调用和 1M 上下文，默认思考强度 xhigh。",
      },
      priority: 38,
      enabled: true,
      description: "Muse Glimmer 1.5 与 30B 量化版本",
    },
    {
      id: "model-muse-glimmer",
      matchType: "model",
      matchValue: "(?:^|/)muse-glimmer(?:-30b)?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/meta-color.svg",
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 131072,
        capabilities: {
          vision: true,
          audio: false,
          video: false,
          toolUse: true,
          thinking: true,
        },
        description:
          "Muse Glimmer：Meta 30B 开放权重图文推理模型，默认 128K 上下文，面向本地 Agent；推理强度由宿主模板的 reasoning_strength 配置。",
        recommendedFor: ["本地 Agent", "图像理解", "自部署"],
      },
      priority: 38,
      enabled: true,
      description: "Muse Glimmer 及本地量化标签",
    },
    {
      id: "model-amazon-ergo-1.0",
      matchType: "model",
      matchValue: "(?:^|/)(?:(?:global\\.|us\\.)?amazon[./])?ergo-1\\.0$",
      useRegex: true,
      properties: {
        icon: "/model-icons/bedrock-color.svg",
        group: "Amazon",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        maxOutputTokens: 131072,
        releaseDate: "2026-12-01",
        knowledgeCutoff: "2026-05",
        capabilities: {
          vision: false,
          audio: false,
          video: false,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        pricing: {
          input: 1,
          output: 3,
          cacheHitInput: 0.03,
          unit: "USD",
          note: "Amazon Bedrock Global CRIS，每百万 token；30 分钟缓存写入 $1.25；US CRIS 输入 $1.10、输出 $3.30、缓存读 $0.033、缓存写 $1.375",
        },
        description:
          "Amazon Ergo 1.0：开放权重文本 MoE，1.1T 总参数、55B 激活，1M 上下文、128K 输出，面向代码与长程 Agent；可通过 Bedrock 跨区域推理调用。",
        recommendedFor: ["代码生成", "长程 Agent", "专业任务"],
      },
      priority: 38,
      enabled: true,
      description: "Ergo 1.0、Bedrock 原始与跨区域 ID",
    },
    ...[
      { variant: "flash", input: 0.21, output: 0.6, cacheHitInput: 0.025 },
      { variant: "nano", input: 0.105, output: 0.3, cacheHitInput: 0.0125 },
    ].map(({ variant, ...pricing }) => ({
      id: `model-mistral-5-${variant}`,
      matchType: "model" as const,
      matchValue: `(?:^|/)mistral-5(?:-0)?-${variant}(?::[\\w.-]+)?$`,
      useRegex: true,
      properties: {
        icon: "/model-icons/mistral-color.svg",
        group: "Mistral",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        maxOutputTokens: 256000,
        capabilities: {
          vision: true,
          thinking: true,
          toolUse: true,
          jsonOutput: true,
          prefixCompletion: true,
        },
        pricing: {
          ...pricing,
          unit: "USD",
          note: "Mistral 官方每百万 token 标准价",
        },
        releaseDate: "2026-12-17",
        description: `Mistral 5 ${variant === "flash" ? "Flash" : "Nano"} 公开预览：支持图文输入、推理、工具调用与结构化输出，1M 上下文、256K 输出。`,
      },
      priority: 38,
      enabled: true,
      description: `Mistral 5 ${variant} 与 5-0 别名`,
    })),
    {
      id: "model-mistral-large-4",
      matchType: "model",
      matchValue: "(?:^|/)mistral-large(?:-4(?:-0)?)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/mistral-color.svg",
        group: "Mistral",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        capabilities: {
          vision: true,
          document: true,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        pricing: {
          input: 0.7,
          output: 2.1,
          cacheHitInput: 0.07,
          unit: "USD",
          note: "Mistral 官方标准计费，每百万 token；区域端点加价 10%；mistral-large 为可变别名",
        },
        description:
          "Mistral Large 4：开放权重多模态 MoE，1.05T 总参数、52B 激活，1M 上下文，支持指令、推理、工具调用与文档问答。",
        recommendedFor: ["多模态 Agent", "代码生成", "文档问答"],
      },
      priority: 38,
      enabled: true,
      description: "Mistral Large 4 与官方别名",
    },
    {
      id: "model-inkling-2",
      matchType: "model",
      matchValue:
        "(?:^|/)inkling-2-(?:small|mini)(?:-(?:mxfp8|nvfp4|gguf))?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        group: "Thinking Machines",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        capabilities: {
          vision: true,
          audio: false,
          video: false,
          thinking: true,
          toolUse: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Inkling 2 Small / Mini：Thinking Machines 开放权重图文推理模型，支持 1M 上下文，适合代码、工具调用与自部署；宿主可配置的上下文以实际渠道为准。",
        recommendedFor: ["代码生成", "图像理解", "Agent 工作流"],
      },
      priority: 38,
      enabled: true,
      description: "Inkling 2 图文能力与权重变体",
    },
    {
      id: "model-inkling-2-small",
      matchType: "model",
      matchValue:
        "(?:^|/)inkling-2-small(?:-(?:mxfp8|nvfp4|gguf))?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        releaseDate: "2026-11-05",
        pricing: {
          input: 0.3,
          output: 1,
          cacheHitInput: 0.03,
          unit: "USD",
          note: "Tinker Serverless inference Beta，每百万 token；该 API 当前上下文 256K，开放权重支持最高 1M；其他托管渠道另定价",
        },
        description:
          "Inkling 2 Small：594B 总参数、17B 激活的开放权重图文推理模型，支持最高 1M 上下文。",
      },
      priority: 39,
      enabled: true,
      description: "Inkling 2 Small 官方推理价格",
    },
    {
      id: "model-inkling-2-mini",
      matchType: "model",
      matchValue:
        "(?:^|/)inkling-2-mini(?:-(?:mxfp8|nvfp4|gguf))?(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        releaseDate: "2026-11-20",
        description:
          "Inkling 2 Mini：26.4B 总参数、3.4B 激活的循环 Transformer 图文模型，最高 1M 上下文，约 20GB 权重，适合本地代码与 Agent。",
        pricing: {
          unit: "USD",
          note: "Tinker 训练平台采样计费为每百万 token prefill $0.15、sample $0.50、缓存 prefill $0.015；Serverless inference 当前未列此型号，托管推理价格以渠道为准",
        },
      },
      priority: 39,
      enabled: true,
      description: "Inkling 2 Mini 规格与采样计费说明",
    },
    {
      id: "model-reflection-beam-1.0",
      matchType: "model",
      matchValue:
        "(?:^|/)(?:reflection-)?beam-1\\.0(?:-501b-a23b)?(?:-(?:bf16|fp8|nvfp4))?$",
      useRegex: true,
      properties: {
        group: "Reflection",
        tokenizer: "gpt4o",
        contextLength: 1000000,
        knowledgeCutoff: "2026-06-30",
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
          "Beam 1.0：Reflection 开放权重文本 MoE，501B 总参数、23B 激活，1M 上下文，面向代码、工具调用与推理；托管价格以渠道为准。",
        recommendedFor: ["代码生成", "Agent 工作流", "自部署"],
      },
      priority: 38,
      enabled: true,
      description: "Reflection Beam 1.0 与权重变体",
    },
    {
      id: "model-solar-pro-4",
      matchType: "model",
      matchValue: "(?:^|/)solar-pro-4(?:-260806)?$",
      useRegex: true,
      properties: {
        icon: "/model-icons/upstage-color.svg",
        group: "Upstage",
        tokenizer: "gpt4o",
        contextLength: 512000,
        maxOutputTokens: 128000,
        releaseDate: "2026-08-06",
        knowledgeCutoff: "2026-02",
        capabilities: {
          vision: false,
          audio: false,
          video: false,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        pricing: {
          input: 0.15,
          output: 0.6,
          cacheHitInput: 0.03,
          unit: "USD",
          note: "Upstage 官方当前优惠价，每百万 token；原价输入 $0.30、输出 $1.20、缓存 $0.06，优惠结束时间尚未公布",
        },
        description:
          "Solar Pro 4：Upstage 文本推理模型，512K 上下文、128K 输出，支持工具调用与结构化输出，擅长英日韩文档和代码任务。",
        recommendedFor: ["代码生成", "文档处理", "多语言 Agent"],
      },
      priority: 38,
      enabled: true,
      description: "Solar Pro 4 与 260806 快照",
    },
    {
      id: "model-solar-pro-4-contributor",
      matchType: "model",
      matchValue: "(?:^|/)solar-pro-4(?:-260806)?-contributor$",
      useRegex: true,
      properties: {
        icon: "/model-icons/upstage-color.svg",
        group: "Upstage",
        tokenizer: "gpt4o",
        contextLength: 512000,
        maxOutputTokens: 128000,
        releaseDate: "2026-11-23",
        knowledgeCutoff: "2026-02",
        capabilities: {
          vision: false,
          audio: false,
          video: false,
          toolUse: true,
          jsonOutput: true,
          thinking: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
        },
        pricing: {
          input: 0.09,
          output: 0.36,
          cacheHitInput: 0.018,
          unit: "USD",
          note: "每百万 token；Contributor 为原价 30%，须由组织所有者开通；请求和响应保存 1 年并用于模型训练",
        },
        description:
          "Solar Pro 4 Contributor：与标准版相同的模型能力，按 Contributor 价格计费；请求和响应会被保存并用于训练。",
        recommendedFor: ["代码生成", "文档处理"],
      },
      priority: 38,
      enabled: true,
      description: "Solar Pro 4 Contributor 独立价格与数据条款",
    },

    {
      id: "model-amazon-ergo-1.0-us",
      matchType: "model",
      matchValue: "(?:^|/)us\\.amazon\\.ergo-1\\.0$",
      useRegex: true,
      properties: {
        pricing: {
          input: 1.1,
          output: 3.3,
          cacheHitInput: 0.033,
          unit: "USD",
          note: "Amazon Bedrock US CRIS，每百万 token；30 分钟缓存写入 $1.375",
        },
      },
      priority: 39,
      enabled: true,
      description: "Ergo US CRIS 独立价格",
    },

    // === Meta 系列模型 ===
    {
      id: "model-muse-spark-1.2-1.3",
      matchType: "model",
      matchValue:
        "(?:^|/)(?:meta/)?muse-spark-1\\.(?:2|3)(?:-contributor)?(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/meta-color.svg`,
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 1048576,
        capabilities: {
          vision: true,
          audio: true,
          video: true,
          document: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["minimal", "low", "medium", "high", "xhigh"],
          jsonOutput: true,
        },
        features: {
          streaming: true,
          functionCalling: true,
          vision: true,
        },
        description:
          "Muse Spark 1.2 / 1.3：Meta 原生多模态推理模型，面向长程编码、Agent 与多 Agent 工作流；支持文本、图像、音频、视频和文档输入、工具调用、结构化输出及可配置推理强度。Contributor 变体的请求与输出可能用于模型训练。",
        recommendedFor: [
          "多模态 Agent",
          "代码生成",
          "长上下文分析",
          "复杂推理",
        ],
      },
      priority: 38,
      enabled: true,
      description:
        "模型正则 Muse Spark 1.2 / 1.3（含 Meta 前缀、Contributor 与渠道后缀）元数据规则",
    },
    {
      id: "model-llama-3.3-70b-instruct",
      matchType: "model",
      matchValue: "(?:^|/)Llama-3\\.3-70B-Instruct$",
      useRegex: true,
      properties: {
        icon: `/model-icons/meta-color.svg`,
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 128000,
        capabilities: {
          toolUse: true,
          jsonOutput: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        releaseDate: "2024-12",
        knowledgeCutoff: "2023-12",
        description:
          "Llama 3.3 70B Instruct：Meta 开放权重多语言文本模型，128K 上下文，适合对话、代码、RAG 与结构化输出。",
        recommendedFor: ["多语言对话", "RAG", "代码生成", "结构化输出"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Llama-3.3-70B-Instruct 元数据规则",
    },
    {
      id: "model-llama-3.1-instruct",
      matchType: "model",
      matchValue: "(?:^|/)Llama-3\\.1-(?:8B|70B|405B)-Instruct(?:-Turbo)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/meta-color.svg`,
        group: "Meta",
        tokenizer: "gpt4o",
        contextLength: 128000,
        capabilities: {
          toolUse: true,
          jsonOutput: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        releaseDate: "2024-07",
        description:
          "Llama 3.1 Instruct：Meta 8B/70B/405B 开放权重指令模型家族，原生支持 128K 上下文。",
        recommendedFor: ["长上下文对话", "本地部署", "多语言任务"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 Llama-3.1 Instruct 元数据规则",
    },
    {
      id: "model-prefix-llama3_2",
      matchType: "modelPrefix",
      matchValue: "llama-?3[._-]?2",
      useRegex: true,
      properties: {
        icon: `/model-icons/meta-color.svg`,
        group: "Meta",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description: "Llama 3.2 系列模型",
      },
      priority: 25,
      enabled: true,
      description: "模型正则 llama-?3[._-]?2 元数据规则",
    },
    {
      id: "model-prefix-llama",
      matchType: "modelPrefix",
      matchValue: "(?<!o)llama[1-9-]",
      useRegex: true,
      properties: {
        icon: `/model-icons/meta-color.svg`,
        group: "Meta",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description: "Llama 系列模型",
      },
      priority: 20,
      enabled: true,
      description: "模型正则 (?<!o)llama[1-9-] 元数据规则",
    },

    // === Mistral 系列模型 ===
    {
      id: "model-mixtral-8x7b-instruct",
      matchType: "model",
      matchValue: "(?:^|/)Mixtral-8x7B-Instruct-v0\\.1$",
      useRegex: true,
      properties: {
        icon: `/model-icons/mistral-color.svg`,
        group: "Mistral",
        tokenizer: "gpt4o",
        contextLength: 32768,
        capabilities: {
          toolUse: true,
        },
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        releaseDate: "2023-12",
        description:
          "Mixtral 8x7B Instruct v0.1：Mistral AI 的稀疏 MoE 指令模型，32K 上下文，Apache 2.0 开放权重。",
        recommendedFor: ["通用对话", "开源部署", "中长上下文任务"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Mixtral-8x7B-Instruct-v0.1 元数据规则",
    },
    {
      id: "model-prefix-mistral",
      matchType: "modelPrefix",
      matchValue: "mistral-",
      properties: {
        icon: `/model-icons/mistral-color.svg`,
        group: "Mistral",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "Mistral 系列模型图标",
    },
    {
      id: "model-prefix-mixtral",
      matchType: "modelPrefix",
      matchValue: "mixtral-",
      properties: {
        icon: `/model-icons/mistral-color.svg`,
        group: "Mistral",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "Mixtral 系列模型图标",
    },

    // === Cohere 系列模型 ===
    {
      id: "model-command-a-plus",
      matchType: "model",
      matchValue: "command-a-plus(?:-05-2026)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 128000,
        maxOutputTokens: 64000,
        capabilities: {
          vision: true,
          toolUse: true,
          thinking: true,
          thinkingConfigType: "budget",
          jsonOutput: true,
        },
        description:
          "Command A+：Cohere Command A 家族 MoE 模型，支持视觉输入、推理、工具调用、结构化输出和多语言任务。",
        recommendedFor: ["多模态 Agent", "企业工作流", "多语言任务"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 command-a-plus 元数据规则",
    },
    {
      id: "model-command-a-reasoning",
      matchType: "model",
      matchValue: "command-a-reasoning(?:-08-2025)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 32000,
        capabilities: {
          toolUse: true,
          thinking: true,
          thinkingConfigType: "budget",
          jsonOutput: true,
        },
        description:
          "Command A Reasoning：Cohere 首个推理模型，面向复杂 Agent、工具调用和多语言问题求解，256K 上下文。",
        recommendedFor: ["复杂推理", "Agent 工作流", "工具调用"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 command-a-reasoning 元数据规则",
    },
    {
      id: "model-command-a-vision",
      matchType: "model",
      matchValue: "command-a-vision(?:-07-2025)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 128000,
        maxOutputTokens: 8000,
        capabilities: {
          vision: true,
          document: true,
          jsonOutput: true,
        },
        description:
          "Command A Vision：Cohere 企业级视觉模型，支持图表、表格、OCR、文档问答和自然语言图像理解。",
        recommendedFor: ["图像理解", "OCR", "文档问答", "图表分析"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 command-a-vision 元数据规则",
    },
    {
      id: "model-command-a-translate",
      matchType: "model",
      matchValue: "command-a-translate(?:-08-2025)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 8000,
        maxOutputTokens: 8000,
        capabilities: {
          toolUse: true,
          jsonOutput: true,
        },
        description:
          "Command A Translate：Cohere 机器翻译专用模型，支持 23 种语言，8K 输入 + 8K 输出。",
        recommendedFor: ["机器翻译", "多语言本地化", "企业私有翻译"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 command-a-translate 元数据规则",
    },
    {
      id: "model-command-a-code",
      matchType: "model",
      matchValue: "command-a-code",
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 8000,
        capabilities: {
          toolUse: true,
          jsonOutput: true,
        },
        description:
          "Command A Code：Command A 家族代码专用变体，面向代码生成、SQL 和企业级开发任务。",
        recommendedFor: ["代码生成", "SQL", "企业开发辅助"],
      },
      priority: 36,
      enabled: true,
      description: "模型 command-a-code 元数据规则",
    },
    {
      id: "model-command-a-search",
      matchType: "model",
      matchValue: "command-a-search",
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 8000,
        capabilities: {
          toolUse: true,
          webSearch: true,
          jsonOutput: true,
        },
        description:
          "Command A Search：Command A 家族搜索增强变体，适合检索、引用和事实整合工作流。",
        recommendedFor: ["搜索增强问答", "RAG", "事实核查"],
      },
      priority: 36,
      enabled: true,
      description: "模型 command-a-search 元数据规则",
    },
    {
      id: "model-command-a",
      matchType: "model",
      matchValue: "command-a(?:-03-2025)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 256000,
        maxOutputTokens: 8000,
        pricing: {
          input: 2.5,
          output: 10,
          unit: "USD",
          note: "每百万 token",
        },
        capabilities: {
          toolUse: true,
          jsonOutput: true,
        },
        description:
          "Command A：Cohere 企业级主力模型，111B 参数，面向工具调用、Agent、RAG 和多语言任务，256K 上下文。",
        recommendedFor: ["企业 Agent", "RAG", "工具调用", "多语言对话"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 command-a 元数据规则",
    },
    {
      id: "model-command-r-plus",
      matchType: "model",
      matchValue: "command-r-plus(?:-(?:08|04)-2024)?",
      useRegex: true,
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 128000,
        maxOutputTokens: 4000,
        pricing: {
          input: 2.5,
          output: 10,
          unit: "USD",
          note: "每百万 token；command-r-plus 无日期别名为旧版，官方已标记 Deprecated",
        },
        capabilities: {
          toolUse: true,
          jsonOutput: true,
        },
        description:
          "Command R+：Cohere 面向复杂 RAG、多步工具调用和企业工作流的长上下文模型；无日期别名为旧版。",
        recommendedFor: ["复杂 RAG", "多步工具调用", "企业知识库"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 command-r-plus 元数据规则",
    },
    {
      id: "model-command-light",
      matchType: "model",
      matchValue: "command-light",
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        contextLength: 4000,
        maxOutputTokens: 4000,
        deprecated: true,
        description:
          "Command Light：Cohere 旧版轻量 Command 模型，官方已于 2025-09 标记 Deprecated。",
        recommendedFor: ["轻量文本生成"],
      },
      priority: 36,
      enabled: true,
      description: "模型 command-light 元数据规则",
    },
    {
      id: "model-prefix-command",
      matchType: "modelPrefix",
      matchValue: "command-",
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "Command 系列模型图标",
    },
    {
      id: "model-prefix-aya",
      matchType: "modelPrefix",
      matchValue: "aya-",
      properties: {
        icon: `/model-icons/cohere-color.svg`,
        group: "Cohere",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "Aya 系列模型图标",
    },

    // === AI21 系列模型 ===
    {
      id: "model-prefix-jamba",
      matchType: "modelPrefix",
      matchValue: "jamba-",
      properties: {
        icon: `/model-icons/aionlabs-color.svg`,
        group: "AI21",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
      },
      priority: 20,
      enabled: true,
      description: "Jamba 系列模型图标",
    },

    // === Microsoft 系列模型 ===
    {
      id: "model-phi-3-mini-4k",
      matchType: "model",
      matchValue: "(?:^|/)Phi-3-mini-4k-instruct$",
      useRegex: true,
      properties: {
        icon: `/model-icons/microsoft-color.svg`,
        group: "Microsoft",
        tokenizer: "gpt4o",
        contextLength: 4096,
        maxOutputTokens: 4096,
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        releaseDate: "2024-04",
        description:
          "Phi-3 Mini 4K Instruct：Microsoft 3.8B 轻量开放模型，4K 上下文，适合端侧和低资源推理。",
        recommendedFor: ["端侧部署", "轻量对话", "低资源推理"],
      },
      priority: 36,
      enabled: true,
      description: "模型正则 Phi-3-mini-4k-instruct 元数据规则",
    },
    {
      id: "model-prefix-phi-3",
      matchType: "modelPrefix",
      matchValue: "phi-3",
      properties: {
        icon: `/model-icons/microsoft-color.svg`,
        group: "Microsoft",
        tokenizer: "gpt4o",
        defaultPostProcessingRules: [
          "convert-system-to-user",
          "merge-consecutive-roles",
        ],
        description: "Phi-3 系列轻量开放模型",
      },
      priority: 25,
      enabled: true,
      description: "模型前缀 phi-3 元数据规则",
    },
    {
      id: "model-prefix-microsoft",
      matchType: "modelPrefix",
      matchValue: "microsoft",
      properties: {
        icon: `/model-icons/microsoft-color.svg`,
        group: "Microsoft",
      },
      priority: 15,
      enabled: true,
      description: "Microsoft 系列模型（通过 ID 匹配）",
    },
    {
      id: "model-prefix-phi",
      matchType: "modelPrefix",
      matchValue: "phi-",
      properties: {
        icon: `/model-icons/microsoft-color.svg`,
        group: "Microsoft",
        tokenizer: "gpt4o",
      },
      priority: 20,
      enabled: true,
      description: "Phi 系列模型图标",
    },
    {
      id: "model-phi-4-ollama",
      matchType: "model",
      matchValue: "^phi4(?::[\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/microsoft-color.svg`,
        group: "Microsoft",
        tokenizer: "gpt4o",
        contextLength: 16384,
        description:
          "Phi-4：Microsoft 14B 开放权重推理模型，适合数学、科学与代码等文本推理任务；本地运行时的上下文和工具能力取决于宿主。",
        recommendedFor: ["文本推理", "数学", "科学问答", "本地部署"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 Ollama Phi-4 标签元数据规则",
    },

    // === Stability AI 系列模型 ===
    {
      id: "model-prefix-stable-diffusion",
      matchType: "modelPrefix",
      matchValue: "stable-diffusion",
      properties: {
        icon: `/model-icons/stability-color.svg`,
        group: "Stability AI",
      },
      priority: 20,
      enabled: true,
      description: "Stable Diffusion 系列模型图标",
    },

    // === BAAI 系列模型 ===
    {
      id: "model-prefix-bge",
      matchType: "modelPrefix",
      matchValue: "bge-",
      properties: {
        icon: `/model-icons/baai.svg`,
        group: "BAAI",
        description:
          "BAAI BGE 向量检索模型系列，包含 embedding 与 reranker 变体。",
      },
      priority: 20,
      enabled: true,
      description: "BAAI BGE 系列基础元数据",
    },
    {
      id: "model-bge-m3",
      matchType: "model",
      matchValue: "(?:^|/)bge-m3(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/baai.svg`,
        group: "BAAI",
        capabilities: {
          embedding: true,
        },
        description:
          "BGE-M3：BAAI 多语言、多功能的文本向量模型，适用于语义检索、RAG、文本聚类与相似度匹配。",
        recommendedFor: ["Embedding", "RAG", "语义检索", "多语言检索"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 BGE-M3（含渠道前缀和后缀）元数据规则",
    },
    {
      id: "model-bge-reranker-v2-m3",
      matchType: "model",
      matchValue: "(?:^|/)bge-reranker-v2-m3(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/baai.svg`,
        group: "BAAI",
        capabilities: {
          rerank: true,
        },
        description:
          "BGE-Reranker-v2-M3：BAAI 多语言重排序模型，用于对召回候选进行相关性重排。",
        recommendedFor: ["Rerank", "RAG 重排序", "多语言检索"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 BGE-Reranker-v2-M3（含渠道前缀和后缀）元数据规则",
    },
    {
      id: "model-gte-base",
      matchType: "model",
      matchValue: "(?:^|/)gte-base(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        group: "Thenlper",
        contextLength: 512,
        capabilities: {
          embedding: true,
        },
        description:
          "GTE-base：General Text Embeddings 基础文本向量模型，生成 768 维稠密向量，适合语义搜索、聚类和文本相似度任务。",
        recommendedFor: ["Embedding", "RAG", "语义检索", "文本相似度"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 GTE-base（含渠道前缀和后缀）元数据规则",
    },
    {
      id: "model-gte-large",
      matchType: "model",
      matchValue: "(?:^|/)gte-large(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        group: "Thenlper",
        capabilities: {
          embedding: true,
        },
        description:
          "GTE-large：General Text Embeddings 大型文本向量模型，适合语义搜索、检索增强生成和文本相似度任务。",
        recommendedFor: ["Embedding", "RAG", "语义检索", "文本相似度"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 GTE-large（含渠道前缀和后缀）元数据规则",
    },
    {
      id: "model-nomic-embed-text",
      matchType: "model",
      matchValue: "(?:^|[/-])nomic-embed-text(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        group: "Nomic AI",
        capabilities: {
          embedding: true,
        },
        description:
          "nomic-embed-text：Nomic 的开放文本向量模型，仅用于生成 embedding，适合语义检索与 RAG。",
        recommendedFor: ["Embedding", "RAG", "语义检索"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 nomic-embed-text（含本地标签）元数据规则",
    },
    {
      id: "model-mxbai-embed-large",
      matchType: "model",
      matchValue: "(?:^|/)mxbai-embed-large(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        group: "Mixedbread AI",
        contextLength: 512,
        capabilities: {
          embedding: true,
        },
        description:
          "mxbai-embed-large：Mixedbread AI 的大型文本向量模型，适合语义检索、文本匹配和 RAG；本地标签默认 512 token 上下文。",
        recommendedFor: ["Embedding", "RAG", "语义检索", "文本相似度"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 mxbai-embed-large（含本地标签）元数据规则",
    },

    // === Black Forest Labs 系列模型 ===
    {
      id: "model-prefix-flux",
      matchType: "model",
      matchValue:
        "(?:^|black-forest-labs/)flux(?:[._-][\\w.-]+)?(?:[:][\\w.-]+)?$",
      useRegex: true,
      properties: {
        icon: `/model-icons/flux.svg`,
        group: "Black Forest Labs",
      },
      priority: 20,
      enabled: true,
      description:
        "Black Forest Labs FLUX 系列模型图标（不匹配同名非 BFL 模型）",
    },
    {
      id: "model-deepgram-flux-tts",
      matchType: "model",
      matchValue: "(?:^|/)flux-tts(?:[-:.][\\w.-]+)?$",
      useRegex: true,
      properties: {
        capabilities: {
          audioGeneration: true,
        },
        description:
          "Deepgram Flux TTS：面向自然、富表现力英文语音合成的文本转语音模型。",
        recommendedFor: ["Text-to-Speech", "语音合成", "英文语音"],
      },
      priority: 35,
      enabled: true,
      description: "模型正则 Deepgram Flux TTS（含渠道后缀）元数据规则",
    },
  ];
