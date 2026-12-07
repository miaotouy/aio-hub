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

import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  OUTPUT_TOKEN_INPUT_MAX,
  isSamplingParameterUnsupported,
  resolveModelExecution,
} from "@aiohub/llm-core";
import type { LlmParameters, ThinkingOverride } from "./llm";
import type {
  LlmParameterSupport,
  LlmModelInfo,
  ModelCapabilities,
  LlmProfile,
} from "@/types/llm-profiles";
import {
  getModelFamily,
  getProfileSupportedParameters,
} from "../../llm-apis/request-builder";

/**
 * 所有支持发送给 LLM 的参数键列表（白名单）
 * 用于过滤掉内部状态字段（如 enabledParameters, contextManagement 等）
 */
export const ALL_LLM_PARAMETER_KEYS = [
  // 基础采样参数
  "temperature",
  "maxTokens",
  "topP",
  "topK",
  "frequencyPenalty",
  "presencePenalty",
  "seed",
  "stop",
  // 高级参数
  "n",
  "logprobs",
  "topLogprobs",
  "maxCompletionTokens",
  "logitBias",
  "store",
  "responsesStore",
  "include",
  "user",
  "serviceTier",
  // 响应格式
  "responseFormat",
  // 工具调用
  "tools",
  "toolChoice",
  "parallelToolCalls",
  // 多模态输出
  "modalities",
  "audio",
  "prediction",
  // 特殊功能
  "webSearchEnabled",
  "webSearchOptions",
  "streamOptions",
  "metadata",
  "stopSequences",
  "claudeMetadata",
  // 思考能力相关
  "thinkingEnabled",
  "thinkingBudget",
  "reasoningEffort",
  "includeThoughts",
  // Gemini 特有参数
  "safetySettings",
] as const;

export type ParameterType = "slider" | "switch" | "select" | "number" | "text";

export interface ParameterConfig {
  key: keyof LlmParameters;
  label: string;
  type: ParameterType;
  description: string;
  group: "basic" | "advanced" | "special";
  supportedKey: keyof LlmParameterSupport; // 用于判断是否显示

  // Slider/Number specific
  min?: number;
  max?: number;
  step?: number;
  precision?: number;

  // Select specific
  options?: { label: string; value: any }[];

  // Default value for reset
  defaultValue?: any;

  // Transform functions (optional)
  format?: (val: any) => any;
  parse?: (val: any) => any;

  // Placeholder for text/number input
  placeholder?: string;

  // Suggestions for number/slider input
  suggestions?: { label: string; value: number }[];

  // Hide the enable/disable switch
  hideSwitch?: boolean;
}

export const parameterConfigs: ParameterConfig[] = [
  // --- Basic Parameters ---
  {
    key: "temperature",
    label: "Temperature",
    type: "slider",
    description:
      "控制输出的随机性（0-2）。值越高，输出越随机；值越低，输出越确定。",
    group: "basic",
    supportedKey: "temperature",
    min: 0,
    max: 2,
    step: 0.01,
    precision: 2,
    defaultValue: 1,
  },
  {
    key: "maxTokens",
    label: "Max Tokens",
    type: "slider",
    description: "单次响应的最大 token 数量。",
    group: "basic",
    supportedKey: "maxTokens",
    min: 0,
    // max will be dynamic based on model context limit
    step: 256,
    defaultValue: DEFAULT_MAX_OUTPUT_TOKENS,
    suggestions: [
      { label: "4K", value: 4096 },
      { label: "8K", value: 8192 },
      { label: "16K", value: 16384 },
      { label: "32K", value: 32768 },
      { label: "64K", value: 65536 },
      { label: "128K", value: 131072 },
      { label: "256K", value: 262144 },
      { label: "512K", value: 524288 },
      { label: "1M", value: OUTPUT_TOKEN_INPUT_MAX },
    ],
  },
  {
    key: "topP",
    label: "Top P",
    type: "slider",
    description: "核采样概率（0-1）。控制候选词的多样性。",
    group: "basic",
    supportedKey: "topP",
    min: 0,
    max: 1,
    step: 0.01,
    precision: 2,
    defaultValue: 1,
  },
  {
    key: "topK",
    label: "Top K",
    type: "slider",
    description: "保留概率最高的 K 个候选词。",
    group: "basic",
    supportedKey: "topK",
    min: 1,
    max: 100,
    step: 1,
    defaultValue: 40,
  },
  {
    key: "frequencyPenalty",
    label: "Frequency Penalty",
    type: "slider",
    description: "降低重复词汇的出现频率（-2.0 到 2.0）。",
    group: "basic",
    supportedKey: "frequencyPenalty",
    min: -2,
    max: 2,
    step: 0.01,
    precision: 2,
    defaultValue: 0,
  },
  {
    key: "presencePenalty",
    label: "Presence Penalty",
    type: "slider",
    description: "鼓励模型谈论新话题（-2.0 到 2.0）。",
    group: "basic",
    supportedKey: "presencePenalty",
    min: -2,
    max: 2,
    step: 0.01,
    precision: 2,
    defaultValue: 0,
  },

  // --- Advanced Parameters ---
  {
    key: "seed",
    label: "Seed",
    type: "number",
    description: "随机种子，用于确定性采样。设置相同的种子可以获得相同的输出。",
    group: "advanced",
    supportedKey: "seed",
    placeholder: "随机",
    defaultValue: undefined,
  },
  {
    key: "stop",
    label: "Stop Sequences",
    type: "text",
    description: "停止序列，模型遇到这些文本时会停止生成。",
    group: "advanced",
    supportedKey: "stop",
    placeholder: "用逗号分隔多个序列",
    defaultValue: undefined,
    // format array to string for display
    format: (val: string[] | string | undefined) => {
      if (Array.isArray(val)) return val.join(", ");
      return val || "";
    },
    // parse string back to array
    parse: (val: string) =>
      val ? val.split(",").map((s) => s.trim()) : undefined,
  },
  {
    key: "maxCompletionTokens",
    label: "Max Completion Tokens",
    type: "slider",
    description: "补全中可生成的最大标记数。优先级高于 Max Tokens。",
    group: "advanced",
    supportedKey: "maxCompletionTokens",
    min: 1,
    max: OUTPUT_TOKEN_INPUT_MAX,
    step: 64,
    placeholder: "默认",
    defaultValue: undefined,
  },
  {
    key: "logprobs",
    label: "Logprobs",
    type: "switch",
    description: "是否返回 logprobs（对数概率）。",
    group: "advanced",
    supportedKey: "logprobs",
    defaultValue: false,
  },
  {
    key: "topLogprobs",
    label: "Top Logprobs",
    type: "slider",
    description: "返回的 top logprobs 数量（0-20）。",
    group: "advanced",
    supportedKey: "topLogprobs",
    min: 0,
    max: 20,
    step: 1,
    defaultValue: 0,
  },

  // --- Special Features ---
  // 思考能力相关参数：
  // - 所有思考相关参数都使用 supportedKey: "thinking"，由 Provider 层面控制是否显示整个区域
  // - 具体显示哪个控件由 Model 的 capabilities.thinkingConfigType 决定
  {
    key: "webSearchEnabled",
    label: "联网搜索",
    type: "switch",
    description:
      "启用后模型将自动调用搜索引擎获取实时信息。注意：此功能可能产生额外费用（如 Gemini ~$35/1000次）。",
    group: "special",
    supportedKey: "webSearch",
    defaultValue: false,
  },
  {
    key: "thinkingEnabled",
    label: "启用思考",
    type: "switch",
    description: "启用模型的思考/推理能力。",
    group: "special",
    supportedKey: "thinking",
    defaultValue: false,
  },
  {
    key: "thinkingBudget",
    label: "思考预算",
    type: "slider",
    description: "为思考过程分配的 Token 预算。",
    group: "special",
    supportedKey: "thinking", // 使用 thinking，由 thinkingConfigType 决定是否显示
    min: 1000,
    max: OUTPUT_TOKEN_INPUT_MAX,
    step: 1000,
    defaultValue: 8000,
  },
  {
    key: "reasoningEffort",
    label: "推理等级",
    type: "select",
    description: "设置模型的推理/思考等级。",
    group: "special",
    supportedKey: "thinking", // 使用 thinking，由 thinkingConfigType 决定是否显示
    defaultValue: "",
    options: [], // 选项将由 ModelParametersEditor 动态提供
  },
  {
    key: "includeThoughts",
    label: "包含思考摘要",
    type: "switch",
    description:
      "是否在响应中包含思考摘要（Gemini）。启用后，模型会返回思考过程。",
    group: "special",
    supportedKey: "thinkingConfig", // 使用 thinkingConfig，因为这是 Gemini 特有的配置
    defaultValue: false,
  },
];

/**
 * 判断参数是否被目标模型支持
 * 复用 ModelParametersEditor.vue 中的 shouldShowParameter 逻辑
 */
export function isParameterSupportedByModel(
  key: keyof LlmParameters,
  supportedParameters: LlmParameterSupport,
  capabilities?: ModelCapabilities,
  modelId?: string,
  provider?: string,
  model?: LlmModelInfo
): boolean {
  const config = parameterConfigs.find((c) => c.key === key);
  if (!config) {
    // 对于不在配置列表中的参数（如 custom, contextManagement 等），保留
    return true;
  }

  // 对于思考相关的参数，直接根据模型自身 capabilities 判断
  if (config.supportedKey === "thinking") {
    if (capabilities?.thinking === false) return false;
    const thinkingType = capabilities?.thinkingConfigType ?? "none";
    switch (key) {
      case "thinkingEnabled":
        return thinkingType === "switch" || thinkingType === "budget";
      case "thinkingBudget":
        return thinkingType === "budget";
      case "reasoningEffort":
        return thinkingType === "effort";
      default:
        return false;
    }
  }

  // 对于 includeThoughts，需要检查 thinkingConfig 支持
  if (key === "includeThoughts") {
    if (modelId) {
      return (
        getModelFamily(modelId, provider, model) === "gemini" &&
        (supportedParameters.thinkingConfig === true ||
          capabilities?.thinking === true)
      );
    }

    // 兼容没有模型上下文的旧调用方。
    return supportedParameters.thinkingConfig === true;
  }

  // 对于其他参数，检查 provider 是否支持
  return supportedParameters[config.supportedKey] === true;
}

/**
 * 过滤参数，只保留目标模型支持的参数
 * 用于 @ 切换模型重新生成等场景
 *
 * @param parameters 原始参数
 * @param supportedParameters 目标 provider 支持的参数
 * @param capabilities 目标模型的能力
 * @param modelId 目标模型 ID
 * @param provider 目标模型或 Profile 的 Provider 标识
 * @param model 目标模型的持久化元数据，用于识别兼容渠道中的模型家族
 * @returns 过滤后的参数
 */
export function filterParametersForModel(
  parameters: LlmParameters,
  supportedParameters: LlmParameterSupport,
  capabilities?: ModelCapabilities,
  modelId?: string,
  provider?: string,
  model?: LlmModelInfo
): LlmParameters {
  const filteredParams: LlmParameters & Record<string, any> = {};

  // 遍历原始参数
  for (const [key, value] of Object.entries(parameters)) {
    if (value === undefined) continue;

    // 特殊处理的字段，始终保留
    if (
      key === "custom" ||
      key === "enabledParameters" ||
      key === "contextManagement" ||
      key === "contextCacheOptimization" ||
      key === "contextPostProcessing"
    ) {
      filteredParams[key] = value;
      continue;
    }

    if (
      modelId &&
      isSamplingParameterUnsupported(key, { model: modelId, ...parameters })
    )
      continue;

    // 检查参数是否被目标模型支持
    if (
      isParameterSupportedByModel(
        key as keyof LlmParameters,
        supportedParameters,
        capabilities,
        modelId,
        provider,
        model
      )
    ) {
      filteredParams[key] = value;
    }
  }

  // 更新 enabledParameters 列表，只保留支持的参数
  if (
    filteredParams.reasoningEffort !== undefined &&
    (!filteredParams.reasoningEffort ||
      !capabilities?.reasoningEffortOptions?.includes(
        filteredParams.reasoningEffort
      ))
  )
    delete filteredParams.reasoningEffort;
  if (filteredParams.enabledParameters) {
    filteredParams.enabledParameters = filteredParams.enabledParameters.filter(
      (paramKey) =>
        (paramKey !== "reasoningEffort" ||
          filteredParams.reasoningEffort !== undefined) &&
        !(
          modelId &&
          isSamplingParameterUnsupported(paramKey, {
            model: modelId,
            ...parameters,
          })
        ) &&
        isParameterSupportedByModel(
          paramKey as keyof LlmParameters,
          supportedParameters,
          capabilities,
          modelId,
          provider,
          model
        )
    );
  }

  return filteredParams as LlmParameters;
}

/**
 * 构建最终发送给 LLM API 的生效参数对象
 * 包含标准参数过滤和自定义参数合并
 *
 * @param params 智能体配置中的原始参数
 * @returns 扁平化的、可直接传给 API 的参数对象
 */
export function buildEffectiveParameters(
  params: LlmParameters
): Record<string, any> {
  const effectiveParams: Record<string, any> = {};

  // 1. 处理标准参数
  const isStrictFilter = Array.isArray(params.enabledParameters);
  const enabledList = new Set<string>(params.enabledParameters || []);

  for (const key of ALL_LLM_PARAMETER_KEYS) {
    const value = params[key as keyof Omit<LlmParameters, "custom">];
    if (value === undefined) continue;

    const isEnabled = isStrictFilter ? enabledList.has(key) : true;
    if (isEnabled) {
      effectiveParams[key] = value;
    }
  }

  // 2. 解包并添加自定义参数
  if (params.custom && typeof params.custom === "object") {
    const custom = params.custom as unknown as Record<string, any>;
    const isWrappedCustom =
      typeof custom.enabled === "boolean" &&
      custom.params !== null &&
      typeof custom.params === "object" &&
      !Array.isArray(custom.params);

    if (isWrappedCustom) {
      if (custom.enabled) {
        Object.assign(effectiveParams, custom.params);
      }
    } else {
      // 兼容旧版直接存储扁平参数对象的数据。
      Object.assign(effectiveParams, params.custom);
    }
  }

  return effectiveParams;
}

export const THINKING_PARAMETER_KEYS = [
  "reasoningEffort",
  "thinkingEnabled",
  "thinkingBudget",
] as const;
export const THINKING_OUTPUT_BUFFER = 4096;
export interface ResolveThinkingInput {
  agentParameters?: LlmParameters | null;
  sessionOverrides?: Partial<LlmParameters> | null;
  thinkingOverride?: ThinkingOverride | null;
  model?: LlmModelInfo | null;
  profile?: LlmProfile | null;
}
export type EffectiveThinkingSource =
  | "custom"
  | "override"
  | "session"
  | "agent"
  | "model-default"
  | "provider-default";

export function mergeThinkingParameters(
  input: ResolveThinkingInput
): LlmParameters {
  const base = input.agentParameters ?? {},
    session = input.sessionOverrides ?? {};
  const custom = (value: LlmParameters["custom"]): Record<string, any> => {
    if (!value) return {};
    if (
      typeof value.enabled === "boolean" &&
      value.params &&
      typeof value.params === "object"
    )
      return value.params;
    return value;
  };
  return {
    ...base,
    ...session,
    custom: {
      enabled:
        session.custom?.enabled ??
        base.custom?.enabled ??
        !!(session.custom || base.custom),
      params: { ...custom(base.custom), ...custom(session.custom) },
    },
  };
}

export function thinkingOutputLimit(model?: LlmModelInfo | null): number {
  return (
    model?.tokenLimits?.output ||
    model?.tokenLimits?.contextLength ||
    OUTPUT_TOKEN_INPUT_MAX
  );
}

/** Raise the output field actually sent by the adapters, then fit the budget under its limit. */
export function buildThinkingBudgetPatch(input: {
  parameters: LlmParameters;
  thinkingBudget: number;
  maxTokensLimit: number;
  supportedParameters?: LlmParameterSupport;
}): ThinkingOverride {
  const { parameters, maxTokensLimit } = input;
  const enabled = parameters.enabledParameters;
  const isEnabled = (key: "maxTokens" | "maxCompletionTokens") =>
    !enabled || enabled.includes(key);
  const key =
    (!input.supportedParameters ||
      input.supportedParameters.maxCompletionTokens === true) &&
    isEnabled("maxCompletionTokens") &&
    typeof parameters.maxCompletionTokens === "number"
      ? "maxCompletionTokens"
      : "maxTokens";
  const budget = Math.max(
    1,
    Math.min(
      Math.floor(input.thinkingBudget),
      Math.max(1, maxTokensLimit - 1024)
    )
  );
  const output = Math.min(
    maxTokensLimit,
    Math.max(
      isEnabled(key)
        ? (parameters[key] ?? DEFAULT_MAX_OUTPUT_TOKENS)
        : DEFAULT_MAX_OUTPUT_TOKENS,
      budget + THINKING_OUTPUT_BUFFER
    )
  );
  return {
    thinkingBudget: Math.min(budget, Math.max(1, output - 1024)),
    [key]: output,
  };
}

const hasOwn = (value: object, key: PropertyKey) =>
  Object.prototype.hasOwnProperty.call(value, key);
const objectValue = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};

/** Raw protocol keys win over the abstract fields, just as they do in the adapters. */
function customThinking(params: Record<string, any>) {
  const wire = { ...objectValue(params.extraBody), ...params };
  const keys = [
    "reasoningEffort",
    "reasoning_effort",
    "thinkingEnabled",
    "thinkingBudget",
    "thinking",
    "reasoning",
    "output_config",
    "thinkingLevel",
    "thinkingConfig",
    "generationConfig",
  ].filter(
    (key) =>
      hasOwn(wire, key) &&
      (key !== "reasoning" || hasOwn(objectValue(wire[key]), "effort")) &&
      (key !== "output_config" || hasOwn(objectValue(wire[key]), "effort")) &&
      (key !== "generationConfig" ||
        hasOwn(objectValue(wire[key]), "thinkingConfig"))
  );
  const thinking = objectValue(wire.thinking);
  const config = {
    ...objectValue(wire.thinkingConfig),
    ...objectValue(objectValue(wire.generationConfig).thinkingConfig),
  };
  const effective: ThinkingOverride = {};
  const effort =
    wire.reasoning_effort ??
    objectValue(wire.reasoning).effort ??
    objectValue(wire.output_config).effort ??
    config.thinkingLevel ??
    config.thinking_level ??
    wire.thinkingLevel ??
    wire.reasoningEffort;
  if (typeof effort === "string") effective.reasoningEffort = effort;
  if (typeof wire.thinkingEnabled === "boolean")
    effective.thinkingEnabled = wire.thinkingEnabled;
  if (thinking.type) effective.thinkingEnabled = thinking.type !== "disabled";
  const budget =
    thinking.budget_tokens ??
    config.thinkingBudget ??
    config.thinking_budget ??
    wire.thinkingBudget;
  if (typeof budget === "number") effective.thinkingBudget = budget;
  return { keys, effective };
}

export function resolveEffectiveThinking(input: ResolveThinkingInput): {
  effective: ThinkingOverride;
  source: EffectiveThinkingSource;
  customOverrideKeys: string[];
} {
  const merged = mergeThinkingParameters(input);
  const standard = buildEffectiveParameters({ ...merged, custom: undefined });
  const type =
    input.model?.capabilities?.thinking === false
      ? "none"
      : (input.model?.capabilities?.thinkingConfigType ?? "none");
  const clean = (value: ThinkingOverride): ThinkingOverride => {
    if (type === "effort")
      return value.reasoningEffort &&
        input.model?.capabilities?.reasoningEffortOptions?.includes(
          value.reasoningEffort
        )
        ? { reasoningEffort: value.reasoningEffort }
        : {};
    if (
      (type === "budget" || type === "switch") &&
      typeof value.thinkingEnabled === "boolean"
    ) {
      return {
        thinkingEnabled: value.thinkingEnabled,
        ...(type === "budget" &&
          value.thinkingEnabled && {
            thinkingBudget:
              typeof value.thinkingBudget === "number" &&
              Number.isFinite(value.thinkingBudget) &&
              value.thinkingBudget > 0
                ? value.thinkingBudget
                : 4096,
          }),
      };
    }
    return {};
  };
  const override = input.thinkingOverride;
  const hasOverride =
    type === "effort"
      ? override?.reasoningEffort !== undefined
      : override?.thinkingEnabled !== undefined ||
        (type === "budget" && override?.thinkingBudget !== undefined);
  let effective = clean(hasOverride ? { ...standard, ...override } : standard);
  const field = type === "effort" ? "reasoningEffort" : "thinkingEnabled";
  let source: EffectiveThinkingSource = hasOverride
    ? "override"
    : input.sessionOverrides?.[field] !== undefined ||
        (type === "budget" &&
          effective.thinkingEnabled &&
          standard.thinkingBudget !== undefined &&
          input.sessionOverrides?.thinkingBudget !== undefined)
      ? "session"
      : "agent";
  if (!Object.keys(effective).length) {
    effective = clean(input.model?.defaultThinking ?? {});
    source = Object.keys(effective).length
      ? "model-default"
      : "provider-default";
  }
  // Model parameters are merged below request fields by modelRequestExecutor.
  // Native protocol fields still override the generated abstract fields later.
  const requestCustomParameters = buildEffectiveParameters({
    custom: merged.custom,
  });
  const customParameters = {
    ...input.model?.customParameters,
  };
  for (const key of Object.keys(effective)) delete customParameters[key];
  Object.assign(customParameters, requestCustomParameters);
  const custom = customThinking(customParameters);
  if (custom.keys.length) {
    effective = { ...effective, ...custom.effective };
    source = "custom";
  }
  if (effective.thinkingEnabled && type === "budget") {
    const finalParameters = {
      ...input.model?.customParameters,
      ...buildEffectiveParameters(merged),
    };
    const isVirtual = input.profile?.type === "virtual";
    const supportedParameters =
      input.profile && input.model && !isVirtual
        ? getProfileSupportedParameters(
            resolveModelExecution({
              profile: input.profile,
              model: input.model,
              operation: "chat",
            }).effectiveProfile
          )
        : undefined;
    const parameters = {
      maxTokens:
        requestCustomParameters.maxTokens ??
        override?.maxTokens ??
        finalParameters.maxTokens,
      maxCompletionTokens:
        requestCustomParameters.maxCompletionTokens ??
        override?.maxCompletionTokens ??
        finalParameters.maxCompletionTokens,
    };
    const budgetInput = {
      parameters,
      thinkingBudget: effective.thinkingBudget ?? 4096,
      maxTokensLimit: thinkingOutputLimit(input.model),
      supportedParameters,
    };
    effective = {
      ...effective,
      ...buildThinkingBudgetPatch(budgetInput),
      // Channel management selects the physical protocol later. Protect maxTokens
      // as well as any inherited maxCompletionTokens before either is filtered.
      ...(isVirtual &&
        buildThinkingBudgetPatch({
          ...budgetInput,
          supportedParameters: { maxCompletionTokens: false },
        })),
    };
  }
  return { effective, source, customOverrideKeys: custom.keys };
}

export function applyThinkingOverride(
  input: ResolveThinkingInput
): LlmParameters {
  const merged = mergeThinkingParameters(input);
  const { effective } = resolveEffectiveThinking(input);
  for (const key of THINKING_PARAMETER_KEYS) delete merged[key];
  const enabled = merged.enabledParameters
    ? new Set(
        merged.enabledParameters.filter(
          (key) =>
            !THINKING_PARAMETER_KEYS.includes(
              key as (typeof THINKING_PARAMETER_KEYS)[number]
            )
        )
      )
    : undefined;
  Object.assign(merged, effective);
  // Custom abstract fields are unpacked last; keep their budget/output values
  // aligned with the same runtime protection without changing saved settings.
  if (
    merged.custom?.enabled &&
    effective.thinkingEnabled &&
    input.model?.capabilities?.thinkingConfigType === "budget"
  ) {
    const params = { ...merged.custom.params };
    for (const key of [
      "thinkingBudget",
      "maxTokens",
      "maxCompletionTokens",
    ] as const)
      if (hasOwn(params, key) && effective[key] !== undefined)
        params[key] = effective[key];
    if (
      params.thinking &&
      typeof params.thinking === "object" &&
      hasOwn(params.thinking, "budget_tokens")
    )
      params.thinking = {
        ...params.thinking,
        budget_tokens: effective.thinkingBudget,
      };
    merged.custom = { ...merged.custom, params };
  }
  if (enabled) {
    for (const key of Object.keys(effective))
      enabled.add(
        key as NonNullable<LlmParameters["enabledParameters"]>[number]
      );
    merged.enabledParameters = [...enabled];
  }
  return merged;
}

export function isThinkingOverride(value: unknown): value is ThinkingOverride {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, v]) => {
    if (key === "reasoningEffort")
      return typeof v === "string" && v.length <= 128;
    if (key === "thinkingEnabled") return v === null || typeof v === "boolean";
    return (
      ["thinkingBudget", "maxTokens", "maxCompletionTokens"].includes(key) &&
      typeof v === "number" &&
      Number.isSafeInteger(v) &&
      v > 0
    );
  });
}
