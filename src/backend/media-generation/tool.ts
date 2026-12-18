// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  imageParamError,
  imageReservedParams,
  resolveModelExecution,
} from "@aiohub/llm-core";
import { supportsImageProviderParams } from "../../llm-apis/adapters/openai/image-params";
import {
  DEFAULT_MEDIA_TIMEOUT,
  type MediaGenerationOptions,
} from "../../llm-apis/types";
import type { BeforeModelRequest } from "../../llm-apis/execution/modelRequestCheck";
import type { LlmProfile, LlmModelInfo } from "../../types/llm-profiles";
import { AGENT_ASSET_PROTOCOL } from "../../shared/agents/asset-refs";
import type { AgentImageReader } from "../agents/image-access";
import {
  imageReferenceCapabilities,
  maxReferenceImages,
} from "./reference-capabilities";
import { generateAssetPlaceholder } from "../../shared/chat/asset-placeholders";
import { assertChatMedia } from "../file-operator/inspect-media";
import type { LocalMediaReference } from "../../types/local-media";
import {
  MEDIA_AGENT_KINDS,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
  MEDIA_AGENT_MODELS,
  MEDIA_AGENT_TOOL_ID,
  mediaAgentModelBindings,
  type MediaAgentKind,
  type MediaAssetResult,
} from "../../shared/runtime/media-generation";
import type {
  JsonValue,
  ToolArguments,
  ToolParameter,
} from "../../shared/runtime/tools";
import type { ChannelTaskChatOptions } from "../../background-runtime/channel-task-protocol";
import type { MediaFileExports } from "./file-export";
import { useMediaGenParamRules } from "../../tools/media-generator/composables/useMediaGenParamRules";
import {
  ToolRuntimeError,
  type ToolService,
  type ToolMethod,
  type ToolCallContext,
} from "../tools/types";

export interface MediaAgentPorts {
  agentImages?: AgentImageReader;
  exports?: Pick<MediaFileExports, "prepare">;
  settings(): Promise<Readonly<ToolArguments>>;
  profiles(signal: AbortSignal): Promise<LlmProfile[]>;
  generate(
    options: ChannelTaskChatOptions,
    kind: MediaAgentKind,
    context: ToolCallContext,
    beforeModelRequest?: BeforeModelRequest
  ): Promise<MediaAssetResult>;
  queryTask(
    taskId: string | undefined,
    context: ToolCallContext
  ): Promise<JsonValue>;
  readReferenceImage(
    id: string,
    signal: AbortSignal
  ): Promise<ReferenceImage | null>;
  resolveAssetPath(relative: string, signal: AbortSignal): Promise<string>;
}

type ReferenceImage = NonNullable<
  MediaGenerationOptions["inputAttachments"]
>[number];
const referenceImagesField = "reference_images";
const referenceIdsField = "reference_asset_ids";
const maskIdField = "mask_asset_id";

function referencePosition(field: string, index: number) {
  return `${field}[${index}]（第 ${index + 1} 张参考图）`;
}

function referenceError(position: string, error?: unknown) {
  return error instanceof ToolRuntimeError
    ? new ToolRuntimeError(
        error.code,
        `${position}：${error.message}`,
        error.details
      )
    : new ToolRuntimeError(
        "REFERENCE_IMAGE_UNAVAILABLE",
        `${position}：图片已移除或无法读取，请重新选择图片`
      );
}

function chatImage(id: JsonValue, position: string, context: ToolCallContext) {
  if (
    typeof id !== "string" ||
    !id.trim() ||
    id.startsWith(AGENT_ASSET_PROTOCOL) ||
    id.startsWith("agent-asset-entry://")
  )
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      `${position}：请提供聊天图片的 asset_id`
    );
  try {
    assertChatMedia([id], context);
  } catch (error) {
    throw referenceError(position, error);
  }
  return { id, position, agent: false };
}

function validateReferences(
  field: string,
  count: number,
  hasMask: boolean
): BeforeModelRequest {
  return async (profile, modelId) => {
    const { limit, supportsMask } = imageReferenceCapabilities(
      profile,
      modelId
    );
    if (count > limit) {
      const reason =
        limit === 0
          ? "无法使用参考图"
          : limit === 1
            ? "只能使用首张参考图"
            : `最多接收 ${limit} 张参考图`;
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `${referencePosition(field, limit)}：${profile.name} / ${modelId} ${reason}`
      );
    }
    if (hasMask && !supportsMask)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `mask_asset_id：${profile.name} / ${modelId} 当前生成方式无法使用遮罩`
      );
  };
}

async function prepareReferenceImages(
  args: ToolArguments,
  context: ToolCallContext,
  ports: MediaAgentPorts,
  options: ChannelTaskChatOptions
): Promise<BeforeModelRequest | undefined> {
  const mixed = args[referenceImagesField] !== undefined;
  if (mixed && args[referenceIdsField] !== undefined)
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      "reference_images 与 reference_asset_ids 只能选择一个"
    );
  const field = mixed ? referenceImagesField : referenceIdsField;
  const value = args[field];
  const maskId = args[maskIdField];
  if (value !== undefined && !Array.isArray(value))
    throw new ToolRuntimeError("INVALID_ARGUMENTS", `${field} 必须是数组`);
  if (
    maskId !== undefined &&
    (!value?.length || typeof maskId !== "string" || !maskId.trim())
  )
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      "局部编辑需要参考原图和 mask_asset_id 遮罩图片"
    );
  if (!value?.length) return;
  if (value.length > maxReferenceImages)
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      `${referencePosition(field, maxReferenceImages)}：一次最多使用 ${maxReferenceImages} 张参考图`
    );

  const sources = value.map((item, index) => {
    const position = referencePosition(field, index);
    if (!mixed) return chatImage(item, position, context);
    if (
      typeof item === "string" &&
      item.startsWith(AGENT_ASSET_PROTOCOL) &&
      item.length > AGENT_ASSET_PROTOCOL.length
    )
      return { id: item, position, agent: true };
    if (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      Object.keys(item).length === 1 &&
      "asset_id" in item
    )
      return chatImage(item.asset_id, position, context);
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      `${position}：请使用角色素材地址或 {"asset_id":"聊天图片ID"}`
    );
  });
  const mask =
    maskId === undefined ? undefined : chatImage(maskId, maskIdField, context);
  const prepared = new Map<string, ReferenceImage>();
  async function read({ id, position, agent }: (typeof sources)[number]) {
    context.signal.throwIfAborted();
    const cached = prepared.get(id);
    if (cached) return cached;
    let image: ReferenceImage | null;
    try {
      if (agent) {
        if (!ports.agentImages)
          throw new ToolRuntimeError(
            "REFERENCE_IMAGE_UNAVAILABLE",
            "当前环境无法读取角色素材"
          );
        image = await ports.agentImages(id, context, position);
      } else image = await ports.readReferenceImage(id, context.signal);
    } catch (error) {
      context.signal.throwIfAborted();
      throw referenceError(position, error);
    }
    context.signal.throwIfAborted();
    if (image?.type !== "image" || !image.b64?.trim())
      throw referenceError(position);
    prepared.set(id, image);
    return image;
  }
  const images: ReferenceImage[] = [];
  for (const source of sources) images.push(await read(source));
  options.inputAttachments = images;
  if (mask) options.mask = (await read(mask)).b64;
  return validateReferences(field, images.length, !!mask);
}

const { sanitizeParams, usesAspectRatioMode, buildXaiSizeParams } =
  useMediaGenParamRules();

function imageBatchRange(model: LlmModelInfo) {
  const batch = model.mediaGenParams?.batchSize;
  return batch && batch.supported !== false
    ? { min: Math.max(1, batch.min ?? 1), max: batch.max ?? 10 }
    : { min: 1, max: 1 };
}

function imageProtocolParameter(
  profile: LlmProfile,
  model: LlmModelInfo
): GenerationParameter[] {
  if (model.capabilities?.preferChat) return [];
  if (profile.type !== "virtual") {
    try {
      const route = resolveModelExecution({
        profile,
        model,
        operation: "image",
      });
      if (
        !supportsImageProviderParams(
          route.adapterId,
          route.effectiveProfile,
          model.id
        )
      )
        return [];
    } catch {
      // An unresolved binding must not block discovery of the other models.
      return [];
    }
  }
  return [
    {
      name: "params",
      type: "object",
      required: false,
      description:
        "OpenAI Images 协议参数，按原字段名填写，优先于同名常规参数。请用 get_model_parameters 确认模型支持。",
      details: {
        protocol: "openai-images",
        ...(profile.type === "virtual"
          ? { requiresCompatibleMember: true }
          : {}),
        generation: "JSON 请求体，保留字段类型",
        edit: "multipart 文本字段，限字符串、数字和布尔值",
        reserved: imageReservedParams,
        n: imageBatchRange(model),
        example: { size: "1024x1024", quality: "high", output_format: "webp" },
      },
    },
  ];
}

function applyImageParams(
  options: ChannelTaskChatOptions,
  value: JsonValue,
  model: LlmModelInfo,
  parameters: GenerationParameter[]
) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "params 必须是 JSON 对象");
  if (!Object.keys(value).length) return;
  if (!parameters.some(({ name }) => name === "params"))
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      "当前模型暂不支持 params，请用 get_model_parameters 查询常规参数"
    );
  const { n, ...fields } = value;
  const error = imageParamError(fields, !!options.inputAttachments?.length);
  if (error) throw new ToolRuntimeError("INVALID_ARGUMENTS", error);
  if (n !== undefined) {
    const { min, max } = imageBatchRange(model);
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `params.n：请输入 ${min} 到 ${max} 之间的整数`
      );
    options.n = n;
  }
  options.providerParams = fields;
}

export function createMediaAgentTool(ports: MediaAgentPorts): ToolService {
  return {
    id: MEDIA_AGENT_TOOL_ID,
    name: "媒体生成",
    description: "使用已为 Agent 绑定的渠道和模型生成媒体，完成后返回资产。",
    settingsFields: [
      ...MEDIA_AGENT_KINDS.map((kind) => ({
        name: kind,
        type: "json" as const,
        label: MEDIA_AGENT_MODELS[kind].label,
      })),
      {
        name: MEDIA_AGENT_IMAGE_RETURN_SETTING,
        type: "boolean",
        label: "自动将生成图片发给 Agent",
      },
    ],
    defaultSettings: { [MEDIA_AGENT_IMAGE_RETURN_SETTING]: true },
    methods: buildMethods(ports, {}, []),
    async getMethods(signal) {
      const settings = await ports.settings();
      const profiles = MEDIA_AGENT_KINDS.some((kind) => settings[kind])
        ? await ports.profiles(signal)
        : [];
      signal.throwIfAborted();
      return buildMethods(ports, settings, profiles);
    },
  };
}

function buildMethods(
  ports: MediaAgentPorts,
  settings: Readonly<ToolArguments>,
  profiles: LlmProfile[]
): ToolMethod[] {
  const candidates = profiles
    .filter((profile) => profile.enabled)
    .flatMap((profile) => profile.models.map((model) => ({ profile, model })));
  const catalog = new Map<
    MediaAgentKind,
    {
      model: ToolArguments;
      parameters: GenerationParameter[];
    }[]
  >();
  const generators = MEDIA_AGENT_KINDS.map((kind): ToolMethod => {
    const spec = MEDIA_AGENT_MODELS[kind];
    const selectedModels = mediaAgentModelBindings(settings[kind]).flatMap(
      (binding) => {
        const selected = candidates.find(
          ({ profile, model }) =>
            `${profile.id}:${model.id}` === binding &&
            model.capabilities?.[spec.capability] === true
        );
        return selected
          ? [
              {
                ...selected,
                binding,
                parameters: [
                  ...generationParameters(
                    kind,
                    selected.model,
                    selected.profile.type
                  ),
                  ...(kind === "image"
                    ? imageProtocolParameter(selected.profile, selected.model)
                    : []),
                ],
              },
            ]
          : [];
      }
    );
    const selected = selectedModels[0];
    const modelParameter: GenerationParameter = {
      name: "model",
      type: "string",
      required: false,
      description:
        "模型标识，使用 list_models 返回的 model；省略时使用默认模型。",
    };
    const parameters =
      selectedModels.length > 1
        ? [
            ...new Map(
              selectedModels.flatMap(({ parameters }) =>
                parameters.map(
                  ({ defaultValue, ...parameter }) =>
                    [parameter.name, parameter] as const
                )
              )
            ).values(),
          ]
        : (selected?.parameters ??
          generationParameters(kind, undefined, undefined));
    const choose = (value: JsonValue | undefined) => {
      const entry =
        value === undefined
          ? selected
          : selectedModels.find((entry) => entry.binding === value);
      if (!entry)
        throw new ToolRuntimeError(
          "MEDIA_MODEL_UNAVAILABLE",
          value === undefined
            ? bindingHint(kind)
            : "所选模型未绑定或已不可用，请用 list_models 查询可用模型。"
        );
      return entry;
    };
    const setup = bindingHint(kind);
    const playbackTag = kind === "video" ? "video" : "audio";
    const playback =
      kind === "image"
        ? " 在聊天正文展示图片时，直接使用回执中的 display，也可用 ![图片说明](【file::图片ID】)，图片ID 填该项的 id。"
        : ` 在 AIO Hub 聊天中展示成品时，用 <${playbackTag} controls src="资产的 path"></${playbackTag}>，将 src 替换为回执中的完整 path。`;
    catalog.set(
      kind,
      selectedModels.map((selected, index) => ({
        model: {
          model: selected.binding,
          isDefault: index === 0,
          kind,
          method: `generate_${kind}`,
          profileId: selected.profile.id,
          profileName: selected.profile.name,
          modelId: selected.model.id,
          modelName: selected.model.name || selected.model.id,
        },
        parameters: selected.parameters,
      }))
    );
    return {
      timeoutPolicy: "domain" as const,
      completionBound: true,
      metadata: {
        name: `generate_${kind}`,
        displayName: `生成${spec.label}`,
        description: selected
          ? `生成${spec.label}，已绑定 ${selectedModels.length} 个模型，默认 ${selected.profile.name} / ${selected.model.name || selected.model.id}。可用 list_models 查询并用 model 选择模型；参数取值用 get_model_parameters 查询（kind=${kind}，可传 model）。${playback}`
          : `生成${spec.label}。当前没有可用绑定。${setup}`,
        agentCallable: true,
        executionMode: "sync",
        parameters: [modelParameter, ...parameters].map(
          ({ details, ...parameter }) => parameter
        ),
        returnType: "object",
      },
      summarizeRequest(args) {
        return {
          模型:
            selectedModels.find((entry) => entry.binding === args.model)?.model
              .name ||
            selected?.model.name ||
            "未绑定",
          提示词: String(args.prompt ?? "").slice(0, 500),
          ...(typeof args.export_path === "string"
            ? { 导出路径: args.export_path.slice(0, 4096) }
            : {}),
        };
      },
      async invoke(args, context) {
        const { profile, model, parameters } = choose(args.model);
        const prompt =
          typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt)
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请输入生成提示词");
        const options = buildOptions(
          {
            ...Object.fromEntries(
              parameters
                .filter((parameter) => parameter.defaultValue !== undefined)
                .map((parameter) => [parameter.name, parameter.defaultValue!])
            ),
            ...args,
          },
          parameters,
          kind,
          profile,
          model,
          prompt
        );
        const beforeModelRequest =
          kind === "image"
            ? await prepareReferenceImages(args, context, ports, options)
            : undefined;
        if (args.params !== undefined)
          applyImageParams(options, args.params, model, parameters);
        if (args.export_path !== undefined && !ports.exports)
          throw new ToolRuntimeError(
            "MEDIA_EXPORT_UNAVAILABLE",
            "当前运行环境尚未提供媒体导出"
          );
        const exportPlan = await ports.exports?.prepare(
          args,
          Number((options as MediaGenerationOptions).n ?? 1),
          context
        );
        const { assets, assetIds } = beforeModelRequest
          ? await ports.generate(options, kind, context, beforeModelRequest)
          : await ports.generate(options, kind, context);
        const returnImages =
          context.settings[MEDIA_AGENT_IMAGE_RETURN_SETTING] !== false;
        const localMedia: LocalMediaReference[] = [];
        for (const asset of assets) {
          if (
            asset.type !== "image" &&
            asset.type !== "video" &&
            asset.type !== "audio"
          )
            continue;
          const path = await ports.resolveAssetPath(asset.path, context.signal);
          localMedia.push({
            id: asset.id,
            type: asset.type,
            name: asset.name,
            mimeType: asset.mimeType,
            size: asset.size,
            path,
            assetPath: asset.path,
            ...(kind === "image" && asset.type === "image"
              ? {
                  agentImageResult: returnImages ? "auto" : "receipt",
                  ...(context.chatSessionId && context.agent
                    ? { generatedByAgentId: context.agent.id }
                    : {}),
                }
              : {}),
          });
        }
        const exported = await exportPlan?.save(assets);
        const paths = new Map(
          localMedia.map((media) => [media.id, media.path])
        );
        const exportPaths = new Map(
          exported?.files.map((file) => [file.assetId, file.path])
        );
        return {
          success: true,
          type: kind,
          task_id: context.taskId,
          count: assetIds.length,
          assets: assets.map((asset) => ({
            id: asset.id,
            name: asset.name,
            type: asset.type,
            mimeType: asset.mimeType,
            path: `appdata://${asset.path}`,
            ...(asset.type === "image"
              ? {
                  display: `<img src="${generateAssetPlaceholder(asset.id).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}" alt="生成图片">`,
                }
              : {}),
            ...(paths.has(asset.id) ? { localPath: paths.get(asset.id)! } : {}),
            ...(exportPaths.has(asset.id)
              ? { exportPath: exportPaths.get(asset.id)! }
              : {}),
          })),
          ...(exported ? { export: exported } : {}),
          assetIds,
          localMedia,
        } as unknown as JsonValue;
      },
    };
  });
  return [
    ...generators,
    {
      kind: "query",
      metadata: {
        name: "list_models",
        displayName: "查询可用模型",
        description:
          "列出已为 Agent 绑定且可用的媒体模型、所属渠道及对应的生成方法。",
        agentCallable: true,
        parameters: [],
        returnType: "object",
      },
      invoke: () => ({
        models: Array.from(catalog.values()).flatMap((entries) =>
          entries.map(({ model }) => model)
        ),
      }),
    },
    {
      kind: "query",
      metadata: {
        name: "get_model_parameters",
        displayName: "查询模型参数",
        description:
          "查询指定媒体类型和模型的生成参数、默认值和取值限制；省略 model 时使用默认模型。",
        agentCallable: true,
        parameters: [
          {
            name: "kind",
            type: "string",
            required: true,
            description: `媒体类型，可选 ${MEDIA_AGENT_KINDS.join("、")}`,
          },
          {
            name: "model",
            type: "string",
            required: false,
            description: "list_models 返回的 model，省略时使用默认模型",
          },
        ],
        returnType: "object",
      },
      invoke(args) {
        const kind = MEDIA_AGENT_KINDS.find((value) => value === args.kind);
        if (!kind)
          throw new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            `kind 可选 ${MEDIA_AGENT_KINDS.join("、")}`
          );
        const entries = catalog.get(kind) ?? [];
        const entry =
          args.model === undefined
            ? entries[0]
            : entries.find((entry) => entry.model.model === args.model);
        if (!entry)
          throw new ToolRuntimeError(
            "MEDIA_MODEL_UNAVAILABLE",
            bindingHint(kind)
          );
        return {
          ...entry.model,
          parameters: entry.parameters.map(({ details, ...parameter }) => ({
            ...parameter,
            ...details,
          })),
        };
      },
    },
    {
      metadata: {
        name: "get_task_status",
        displayName: "查询生成任务",
        description:
          "按任务 ID 查询本角色在当前会话中发起的生成任务，返回状态、进度、成品资产 ID、文件路径和导出结果。省略 ID 可列出最近 20 个生成任务。",
        agentCallable: true,
        parameters: [
          {
            name: "task_id",
            type: "string",
            required: false,
            description: "生成回执中的任务 ID",
          },
        ],
        returnType: "object",
      },
      invoke: (args, context) =>
        ports.queryTask(
          typeof args.task_id === "string" ? args.task_id.trim() : undefined,
          context
        ),
    },
  ];
}

function bindingHint(kind: MediaAgentKind) {
  return `请在「媒体生成中心 → Agent 模型」中为${MEDIA_AGENT_MODELS[kind].label}选择可用模型。`;
}

const requestFields = {
  negative_prompt: "negativePrompt",
  image_size: "imageSize",
  aspect_ratio: "aspectRatio",
  duration: "durationSeconds",
  input_fidelity: "inputFidelity",
  output_format: "outputFormat",
  output_compression: "outputCompression",
  num_inference_steps: "numInferenceSteps",
  guidance_scale: "guidanceScale",
  prompt_enhancement: "promptEnhancement",
  generate_audio: "generateAudio",
  camera_fixed: "cameraFixed",
  movement_amplitude: "movementAmplitude",
} as const;
function buildOptions(
  args: ToolArguments,
  parameters: ToolParameter[],
  kind: MediaAgentKind,
  profile: LlmProfile,
  model: LlmModelInfo,
  prompt: string
): ChannelTaskChatOptions {
  const params: ToolArguments = {};
  for (const { name } of parameters) {
    if (
      name === "prompt" ||
      name === "params" ||
      name === referenceImagesField ||
      name === referenceIdsField ||
      name === maskIdField ||
      name === "export_path" ||
      name === "allow_overwrite" ||
      args[name] === undefined
    )
      continue;
    params[requestFields[name as keyof typeof requestFields] ?? name] =
      args[name];
  }
  const { voice, audio_format, speed, ...fields } = params;
  const rules = model.mediaGenParams;
  if (rules && usesAspectRatioMode(rules)) {
    Object.assign(
      fields,
      buildXaiSizeParams(
        String(
          fields.aspectRatio ?? rules.aspectRatioMode?.defaultRatio ?? "1:1"
        ),
        String(
          fields.resolution ?? rules.aspectRatioMode?.defaultResolution ?? ""
        ) || undefined
      )
    );
    delete fields.size;
  }
  const clean = rules ? sanitizeParams(fields, rules) : fields;
  return {
    ...clean,
    profileId: profile.id,
    modelId: model.id,
    prompt,
    mediaOperation: MEDIA_AGENT_MODELS[kind].operation,
    timeout: DEFAULT_MEDIA_TIMEOUT,
    maxRetries: 0,
    stream: false,
    ...(kind === "music" ? { params: clean } : {}),
    ...(kind === "speech"
      ? {
          audioConfig: {
            ...(typeof voice === "string" ? { voice } : {}),
            ...(typeof speed === "number" ? { speed } : {}),
            ...(typeof audio_format === "string"
              ? { responseFormat: audio_format }
              : {}),
          },
        }
      : {}),
  } as MediaGenerationOptions;
}

type GenerationParameter = ToolParameter & { details?: ToolArguments };

function generationParameters(
  kind: MediaAgentKind,
  model: LlmModelInfo | undefined,
  provider: LlmProfile["type"] | undefined
): GenerationParameter[] {
  const rules = model?.mediaGenParams;
  const result: GenerationParameter[] = [
    {
      name: "prompt",
      type: "string",
      required: true,
      description: kind === "speech" ? "待朗读的文字" : "生成提示词",
    },
    {
      name: "export_path",
      type: "string",
      required: false,
      description:
        "生成后复制原文件到本机绝对路径。单份成品可指定带正确扩展名的文件名；多份成品使用目录（已有目录或以 /、\\ 结尾）。调用模型前检查文件权限，沿用文件工具的大小与覆盖策略。省略时仅入库；导出失败保留资产，可查询路径后补存。",
    },
    {
      name: "allow_overwrite",
      type: "boolean",
      required: false,
      description:
        "导出是否允许覆盖已有文件，默认 false；文件工具保存的“总是覆盖”或“从不覆盖”策略优先。",
    },
  ];
  if (kind === "image")
    result.push(
      {
        name: referenceImagesField,
        type: "array",
        required: false,
        description:
          '按顺序混用角色素材地址与聊天图片，重复项保留。例如 ["agent-asset://self/setting/标准立绘",{"asset_id":"动作参考图ID"}]。与 reference_asset_ids 二选一。',
      },
      {
        name: referenceIdsField,
        type: "array",
        required: false,
        description:
          "本轮聊天图片的 asset_id 字符串数组，按顺序使用。与 reference_images 二选一。",
      },
      {
        name: maskIdField,
        type: "string",
        required: false,
        description:
          "局部编辑的遮罩图片 asset_id，来自当前聊天；原图由 reference_images 或 reference_asset_ids 提供。透明区域表示待编辑部分。",
      }
    );
  const add = (
    name: string,
    type: string,
    description: string,
    defaultValue?: JsonValue,
    details?: ToolArguments
  ) =>
    result.push({
      name,
      type,
      description,
      required: false,
      ...(defaultValue === undefined ? {} : { defaultValue }),
      ...(details && { details }),
    });
  const option = (
    name: string,
    label: string,
    rule?: {
      supported?: boolean;
      options?: { value: string }[];
      default?: string;
    }
  ) => {
    if (!rule || rule.supported === false) return;
    const choices = rule.options?.map(({ value }) => value);
    add(
      name,
      "string",
      label,
      rule.default,
      choices?.length ? { choices } : undefined
    );
  };
  const number = (
    name: string,
    label: string,
    rule?: {
      supported?: boolean;
      min?: number;
      max?: number;
      step?: number;
      default?: number;
      options?: { value: number }[];
    }
  ) => {
    if (!rule || rule.supported === false) return;
    add(name, "number", label, rule.default, {
      ...(rule.min !== undefined && { min: rule.min }),
      ...(rule.max !== undefined && { max: rule.max }),
      ...(rule.step !== undefined && { step: rule.step }),
      ...(rule.options?.length && {
        choices: rule.options.map(({ value }) => value),
      }),
    });
  };
  if (kind === "image" || kind === "video") {
    const mode = rules?.aspectRatioMode;
    if (mode) {
      option("aspect_ratio", "宽高比", {
        options: mode.ratios,
        default: mode.defaultRatio,
      });
      if (mode.resolutions?.length)
        option("resolution", "分辨率", {
          options: mode.resolutions,
          default: mode.defaultResolution,
        });
    } else if (kind === "image" && rules?.geminiImageConfig) {
      const config = rules.geminiImageConfig;
      option("aspect_ratio", "宽高比", {
        options: config.aspectRatios,
        default: config.defaultAspectRatio,
      });
      if (config.imageSizes?.length)
        option("image_size", "分辨率", {
          options: config.imageSizes,
          default: config.defaultImageSize,
        });
    } else if (rules?.size?.mode === "free") {
      const { constraints, presets, default: defaultSize } = rules.size;
      add("size", "string", "自定义尺寸，格式为 宽x高", defaultSize, {
        ...(constraints && { constraints }),
        ...(presets?.length && { examples: presets.map(({ value }) => value) }),
      });
    } else if (rules?.size)
      option("size", "尺寸", {
        options: rules.size.presets,
        default: rules.size.default,
      });
    if (rules?.negativePrompt?.supported)
      add("negative_prompt", "string", "负向提示词");
    number("seed", "随机种子，留空则随机", rules?.seed);
  }
  if (kind === "image") {
    option("quality", "质量", rules?.quality);
    option("style", "风格", rules?.style);
    option("background", "背景透明度", rules?.background);
    option("input_fidelity", "输入保真度", rules?.inputFidelity);
    option("output_format", "输出格式", rules?.outputFormat);
    option("moderation", "内容审核强度", rules?.moderation);
    number("n", "生成数量", rules?.batchSize);
    number("num_inference_steps", "推理步数", rules?.steps);
    number("guidance_scale", "引导系数", rules?.guidanceScale);
    number("output_compression", "压缩程度", rules?.outputCompression);
  }
  if (kind === "video") {
    number("duration", "生成时长（秒）", rules?.duration);
    option("movement_amplitude", "运动幅度", rules?.movementAmplitude);
    for (const [name, label, rule] of [
      ["prompt_enhancement", "增强提示词", rules?.promptEnhancement],
      ["generate_audio", "生成音频", rules?.generateAudio],
      ["camera_fixed", "固定镜头", rules?.cameraFixed],
      ["watermark", "水印", rules?.watermark],
    ] as const)
      if (rule?.supported) add(name, "boolean", label, rule.default);
  }
  if (kind === "speech") {
    add("voice", "string", "模型支持的音色标识；留空使用渠道默认音色");
    if (provider !== "audiocpp")
      add(
        "audio_format",
        "string",
        "模型支持的音频格式",
        undefined,
        provider === "openrouter" ? { choices: ["mp3", "pcm"] } : undefined
      );
    add("speed", "number", "模型支持的朗读语速");
    if (provider !== "audiocpp")
      add("instructions", "string", "朗读风格或语气");
  }
  if (kind === "music" && provider === "minimax-music") {
    add("lyrics", "string", "自定义歌词");
    add("is_instrumental", "boolean", "生成纯音乐");
  }
  if (kind === "music" && provider === "suno-newapi") {
    add("suno_mode", "string", "歌曲模式", undefined, {
      choices: ["simple", "custom"],
      description: "simple 用提示词描述歌曲，custom 把提示词作为歌词",
    });
    add("title", "string", "自定义歌曲标题");
    add("tags", "string", "自定义歌曲风格");
    add("make_instrumental", "boolean", "生成纯音乐");
  }
  return result;
}
