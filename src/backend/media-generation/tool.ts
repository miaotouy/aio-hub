// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { imageParamError, resolveModelExecution } from "@aiohub/llm-core";
import { imageParamProtocol } from "../../llm-apis/adapters/openai/image-params";
import {
  DEFAULT_MEDIA_TIMEOUT,
  type MediaGenerationOptions,
} from "../../llm-apis/types";
import type { BeforeModelRequest } from "../../llm-apis/execution/modelRequestCheck";
import type { LlmProfile, LlmModelInfo } from "../../types/llm-profiles";
import { isAssetReference } from "../../shared/agents/asset-refs";
import {
  imageBackgroundRule,
  imageTransparency,
} from "../../shared/image-transparency";
import type { createImageInfoReader } from "../agents/image-inspection";
import type { ImageInfo } from "../../background-runtime/context/image-inspection";
import type { AgentImageReader } from "../agents/image-access";
import type { workspaceImageReader } from "../agents/workspace-image";
import {
  imageReferenceCapabilities,
  maxReferenceImages,
} from "./reference-capabilities";
import { generateAssetPlaceholder } from "../../shared/chat/asset-placeholders";
import { assertChatMedia } from "../file-operator/inspect-media";
import type { LocalMediaReference } from "../../types/local-media";
import {
  MEDIA_AGENT_KINDS,
  MEDIA_GENERATE,
  MEDIA_CANCEL,
  MEDIA_TASK_STATUS,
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
import type { MediaFileExports, PreparedMediaExport } from "./file-export";
import { useMediaGenParamRules } from "../../tools/media-generator/composables/useMediaGenParamRules";
import {
  ToolRuntimeError,
  type ToolService,
  type ToolMethod,
  type ToolCallContext,
} from "../tools/types";

export interface MediaAgentPorts {
  agentImages?: AgentImageReader;
  readWorkspaceImage?: ReturnType<typeof workspaceImageReader>;
  imageInfo?: ReturnType<typeof createImageInfoReader>;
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
  cancelTask(taskId: string, context: ToolCallContext): Promise<JsonValue>;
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
    isAssetReference(id) ||
    id.startsWith("workspace:") ||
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
  return { id, position };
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
      (item.startsWith("workspace:") || isAssetReference(item))
    )
      return { id: item, position };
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
      `${position}：请使用 workspace:相对路径、角色素材地址或 {"asset_id":"聊天图片ID"}`
    );
  });
  const mask =
    maskId === undefined
      ? undefined
      : maskId.startsWith("workspace:")
        ? { id: maskId, position: maskIdField }
        : chatImage(maskId, maskIdField, context);
  const prepared = new Map<string, ReferenceImage>();
  async function read({ id, position }: (typeof sources)[number]) {
    context.signal.throwIfAborted();
    const cached = prepared.get(id);
    if (cached) return cached;
    let image: ReferenceImage | null;
    try {
      if (id.startsWith("workspace:")) {
        if (!ports.readWorkspaceImage)
          throw new ToolRuntimeError(
            "REFERENCE_IMAGE_UNAVAILABLE",
            "当前环境无法读取工作区图片"
          );
        const { bytes, mimeType, ext } = await ports.readWorkspaceImage(
          id,
          context
        );
        // Workspace files are transient inputs, with no reusable asset ID.
        image = {
          type: "image",
          name: `reference.${ext}`,
          mimeType,
          size: bytes.length,
          b64: `data:${mimeType};base64,${bytes.toString("base64")}`,
        };
      } else if (isAssetReference(id)) {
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

type ImageProtocol = "virtual" | ReturnType<typeof imageParamProtocol>;

function imageBatchRange(model: LlmModelInfo, protocol: ImageProtocol) {
  if (protocol === "openai-responses") return { min: 1, max: 1 };
  const batch = model.mediaGenParams?.batchSize;
  return batch && batch.supported !== false
    ? { min: Math.max(1, batch.min ?? 1), max: batch.max ?? 10 }
    : { min: 1, max: 1 };
}

function imageProtocol(
  profile: LlmProfile,
  model: LlmModelInfo
): ImageProtocol {
  if (model.capabilities?.preferChat) return;
  if (profile.type === "virtual") return "virtual";
  try {
    const route = resolveModelExecution({ profile, model, operation: "image" });
    return imageParamProtocol(
      route.adapterId,
      route.effectiveProfile,
      model.id
    );
  } catch {
    // An unresolved binding must not block discovery of the other models.
    return;
  }
}

function applyImageParams(
  options: ChannelTaskChatOptions,
  value: ToolArguments,
  model: LlmModelInfo,
  protocol: ImageProtocol
) {
  const { n, ...fields } = value;
  const error = imageParamError(
    fields,
    protocol === "openai-images" && !!options.inputAttachments?.length
  );
  if (error) throw new ToolRuntimeError("INVALID_ARGUMENTS", error);
  if (n !== undefined) {
    const { min, max } = imageBatchRange(model, protocol);
    if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `params.n：请输入 ${min} 到 ${max} 之间的整数`
      );
    options.n = n;
  }
  if (Object.keys(fields).length) options.providerParams = fields;
}

export function createMediaAgentTool(ports: MediaAgentPorts): ToolService {
  return {
    id: MEDIA_AGENT_TOOL_ID,
    name: "媒体生成",
    description: "使用角色已绑定的渠道和模型。",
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

const selectionFields: ToolParameter[] = [
  {
    name: "kind",
    type: MEDIA_AGENT_KINDS.map((kind) => `'${kind}'`).join(" | "),
    required: true,
  },
  {
    name: "model",
    type: "string",
    required: false,
    description: "填 list_models 的完整标识，省略用该类型默认模型",
  },
];
const generationFields: ToolParameter[] = [
  ...selectionFields,
  {
    name: "async",
    type: "boolean",
    required: false,
    description:
      "默认等待成品。填 true 先取 task_id，稍后在原会话用 get_task_status 取回成品。VCP 回调仅支持异步生图，节点需同时开放生成和查询。",
  },
  {
    name: "prompt",
    type: "string",
    required: true,
    description: "语音填朗读原文",
  },
  {
    name: "inputs",
    type: "object",
    required: false,
    description:
      '仅图片。工作区图片可直接用 workspace:相对路径，角色素材用 query_assets 返回的 ref。例如 {"reference_images":["workspace:草稿.png",{"asset_id":"聊天图片ID"}],"mask_asset_id":"workspace:遮罩.png"}',
  },
  {
    name: "params",
    type: "object",
    required: false,
    description: '按 get_model_parameters 填，如 {"size":"1024x1024"}',
  },
  {
    name: "export_path",
    type: "string",
    required: false,
    description:
      "默认仅入库。另存用本机绝对路径，多份用已有目录或以 /、\\ 结尾，单份也可指定扩展名匹配的文件。生成前检查权限，导出失败仍保留资产。",
  },
  {
    name: "allow_overwrite",
    type: "boolean",
    required: false,
    description: "仅导出，默认 false，文件覆盖策略优先",
  },
];
const imageInputs: ToolParameter[] = [
  {
    name: referenceImagesField,
    type: "array",
    required: false,
    description: `按顺序混用当前会话的 "workspace:相对路径"、query_assets 返回的 ref 与 {"asset_id":"聊天图片ID"}，重复项保留。每次最多 ${maxReferenceImages} 张，模型可能有更低的上限。`,
  },
  {
    name: maskIdField,
    type: "string",
    required: false,
    description:
      "遮罩填 workspace:相对路径或本轮聊天图片 ID，原图放在 reference_images 首位。透明区域表示待编辑部分。",
  },
];
const acceptedImageInputs: ToolParameter[] = [
  ...imageInputs,
  { name: referenceIdsField, type: "array", required: false },
];

function objectField(args: ToolArguments, key: string): ToolArguments {
  const value = args[key];
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ToolRuntimeError("INVALID_ARGUMENTS", `${key} 必须是 JSON 对象`);
  return value;
}

function validateFields(
  values: ToolArguments,
  fields: ToolParameter[],
  prefix: string
) {
  for (const [key, value] of Object.entries(values)) {
    const field = fields.find((item) => item.name === key);
    if (!field)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `${prefix}.${key}：当前模型未声明该参数，请用 get_model_parameters 查询`
      );
    if ((Array.isArray(value) ? "array" : typeof value) !== field.type)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `${prefix}.${key} 应为 ${field.type}`
      );
  }
}

function buildMethods(
  ports: MediaAgentPorts,
  settings: Readonly<ToolArguments>,
  profiles: LlmProfile[]
): ToolMethod[] {
  const candidates = profiles
    .filter((profile) => profile.enabled)
    .flatMap((profile) => profile.models.map((model) => ({ profile, model })));
  const catalog = MEDIA_AGENT_KINDS.flatMap((kind) => {
    const capability = MEDIA_AGENT_MODELS[kind].capability;
    const entries = mediaAgentModelBindings(settings[kind]).flatMap(
      (binding) => {
        const selected = candidates.find(
          ({ profile, model }) =>
            `${profile.id}:${model.id}` === binding &&
            model.capabilities?.[capability] === true
        );
        if (!selected) return [];
        const { profile, model } = selected;
        return [
          {
            kind,
            binding,
            profile,
            model,
            parameters: generationParameters(kind, model, profile.type),
          },
        ];
      }
    );
    return entries.map((entry, index) => ({
      ...entry,
      info: {
        kind,
        method: MEDIA_GENERATE,
        model: entry.binding,
        isDefault: index === 0,
        profileId: entry.profile.id,
        profileName: entry.profile.name,
        modelId: entry.model.id,
        modelName: entry.model.name || entry.model.id,
        ...(kind === "image"
          ? { transparency: imageTransparency(entry.model.mediaGenParams) }
          : {}),
      },
    }));
  });
  const findModel = (args: ToolArguments) =>
    catalog.find(
      (entry) =>
        entry.kind === args.kind &&
        (args.model === undefined || entry.binding === args.model)
    );
  function choose(
    args: ToolArguments
  ): (typeof catalog)[number] & { protocol: ImageProtocol } {
    const kind = MEDIA_AGENT_KINDS.find((value) => value === args.kind);
    if (!kind)
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        `kind 可选 ${MEDIA_AGENT_KINDS.join("、")}`
      );
    const entry = findModel(args);
    if (!entry)
      throw new ToolRuntimeError(
        "MEDIA_MODEL_UNAVAILABLE",
        args.model === undefined
          ? bindingHint(kind)
          : "所选模型未绑定或已不可用，请用 list_models 查询可用模型。"
      );
    const protocol =
      kind === "image" ? imageProtocol(entry.profile, entry.model) : undefined;
    return { ...entry, protocol };
  }
  return [
    {
      kind: "query",
      metadata: {
        name: "list_models",
        nativeDirectory: { group: "models", delivery: "deferred" },
        displayName: "查询可用模型",
        description: "列出各类型的模型、渠道和默认项。",
        agentCallable: true,
        parameters: [],
        returnType: "object",
      },
      invoke: () => ({ models: catalog.map((entry) => entry.info) }),
    },
    {
      kind: "query",
      metadata: {
        name: "get_model_parameters",
        nativeDirectory: { group: "models", delivery: "deferred" },
        displayName: "查询模型参数",
        description:
          "查询模型的 params 和图片 inputs，含默认值、可选值与限制。",
        agentCallable: true,
        parameters: selectionFields,
        returnType: "object",
      },
      invoke(args, context) {
        const { info, kind, model, parameters, protocol } = choose(args);
        return {
          ...info,
          parameters: [
            ...generationFields.filter(
              (field) =>
                field.name === "async" &&
                context.allowAsyncMedia &&
                (!context.asyncMediaServer || kind === "image")
            ),
            ...(kind === "image"
              ? imageInputs.map((field) => ({
                  ...field,
                  path: `inputs.${field.name}`,
                }))
              : []),
            ...parameters
              .filter(
                (field) => field.name !== "n" || protocol !== "openai-responses"
              )
              .map(({ details, ...field }) => ({
                ...field,
                ...details,
                ...(field.name === "n" && protocol
                  ? imageBatchRange(model, protocol)
                  : {}),
                path: `params.${field.name}`,
              })),
          ],
        } as unknown as JsonValue;
      },
    },
    {
      timeoutPolicy: "domain",
      completionBound: true,
      metadata: {
        name: MEDIA_GENERATE,
        displayName: "生成媒体",
        description:
          "使用默认模型时直接填 kind 和 prompt。展示图片用回执的 display；音视频用带 controls 的 audio/video 标签，src 填资产 path。",
        agentCallable: true,
        executionMode: "sync",
        parameters: generationFields,
        returnType: "object",
      },
      summarizeRequest(args) {
        const entry = findModel(args);
        return {
          媒体类型: entry
            ? MEDIA_AGENT_MODELS[entry.kind].label
            : String(args.kind ?? ""),
          模型: entry?.info.modelName ?? "未绑定",
          提示词: String(args.prompt ?? "").slice(0, 500),
          ...(args.async === true && { 异步: true }),
          ...(typeof args.export_path === "string"
            ? { 导出路径: args.export_path.slice(0, 4096) }
            : {}),
        };
      },
      async invoke(args, context) {
        if (args.async !== undefined && typeof args.async !== "boolean")
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "async 需要布尔值");
        if (args.async && context.asyncMediaServer && args.kind !== "image")
          throw new ToolRuntimeError(
            "METHOD_NOT_ALLOWED",
            "VCP 异步生成仅支持图片"
          );
        if (args.async && !context.allowAsyncMedia)
          throw new ToolRuntimeError(
            "ASYNC_MEDIA_UNAVAILABLE",
            "请同时启用生成媒体和查询生成任务，VCP 节点也需开放这两项，或省略 async 等待成品"
          );
        const { kind, model, profile, parameters, protocol } = choose(args);
        const prompt =
          typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt)
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请输入生成提示词");
        const inputs = objectField(args, "inputs");
        const params = objectField(args, "params");
        if (params.async !== undefined)
          throw new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            "请把 params.async 移到顶层 async"
          );
        validateFields(
          inputs,
          kind === "image" ? acceptedImageInputs : [],
          "inputs"
        );
        for (const field of [...acceptedImageInputs, ...parameters]) {
          if (args[field.name] !== undefined) {
            const group = acceptedImageInputs.includes(field)
              ? "inputs"
              : "params";
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              `请把 ${field.name} 放入 ${group}.${field.name}`
            );
          }
        }
        const useProtocolFields =
          protocol &&
          (protocol !== "virtual" ||
            Object.keys(params).some(
              (key) => !parameters.some((field) => field.name === key)
            ));
        if (!useProtocolFields) validateFields(params, parameters, "params");
        const defaults = Object.fromEntries(
          parameters
            .filter((p) => p.defaultValue !== undefined)
            .map((p) => [p.name, p.defaultValue!])
        );
        const options = buildOptions(
          { ...defaults, ...params },
          parameters,
          kind,
          profile,
          model,
          prompt
        );
        if (protocol === "openai-responses") options.n = 1;
        // Keep the same context for private reference reads and their dispatch guard.
        // Carry the receipt through later queue, provider and export progress updates.
        let accepted = false;
        if (args.async) {
          const report = context.reportProgress;
          context = {
            ...context,
            reportProgress(message, value, data) {
              report(message, value, {
                mediaAccepted: accepted,
                ...(data !== undefined && { detail: data }),
              });
            },
          };
        }
        const beforeModelRequest =
          kind === "image"
            ? await prepareReferenceImages(inputs, context, ports, options)
            : undefined;
        if (useProtocolFields && Object.keys(params).length)
          applyImageParams(options, params, model, protocol);
        if (args.export_path !== undefined && !ports.exports)
          throw new ToolRuntimeError(
            "MEDIA_EXPORT_UNAVAILABLE",
            "当前运行环境尚未提供媒体导出"
          );
        const exportPlan = await ports.exports?.prepare(
          args,
          options.n ?? 1,
          context
        );
        context.signal.throwIfAborted();
        if (args.async) {
          accepted = true;
          context.reportProgress("已受理媒体生成", 0);
        }
        const { assets, assetIds, timing } = beforeModelRequest
          ? await ports.generate(options, kind, context, beforeModelRequest)
          : await ports.generate(options, kind, context);
        const receipt = await mediaReceipt(
          assets,
          assetIds,
          kind,
          context,
          ports,
          context.settings[MEDIA_AGENT_IMAGE_RETURN_SETTING] !== false,
          exportPlan
        );
        const requestedSize = options.providerParams?.size ?? options.size;
        return {
          success: true,
          ...(kind === "image" && typeof requestedSize === "string"
            ? { requested_size: requestedSize }
            : {}),
          ...(timing
            ? { queue_ms: timing.queueMs, execution_ms: timing.executionMs }
            : {}),
          type: kind,
          task_id: context.taskId,
          count: assetIds.length,
          ...receipt,
        } as unknown as JsonValue;
      },
    },
    {
      metadata: {
        name: MEDIA_TASK_STATUS,
        nativeDirectory: {
          group: "models",
          delivery: "deferred",
          keywords: ["生成任务进度", "图片生成进度", "图生成完", "图出完了"],
        },
        displayName: "查询生成任务",
        description:
          "查当前会话本角色的进度、资产 ID、路径和导出结果。指定任务 ID 取回成品，省略 ID 列最近 20 项。",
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
    {
      metadata: {
        name: MEDIA_CANCEL,
        displayName: "取消异步生成",
        description: "取消当前会话本角色已受理的异步媒体任务，返回任务状态。",
        agentCallable: true,
        parameters: [
          {
            name: "task_id",
            type: "string",
            required: true,
            description: "异步生成回执中的任务 ID",
          },
        ],
        returnType: "object",
      },
      invoke(args, context) {
        if (typeof args.task_id !== "string" || !args.task_id.trim())
          throw new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            "请提供异步生成任务 ID"
          );
        return ports.cancelTask(args.task_id.trim(), context);
      },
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
    if (args[name] === undefined) continue;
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
  model: LlmModelInfo,
  provider: LlmProfile["type"]
): GenerationParameter[] {
  const rules = model.mediaGenParams;
  const result: GenerationParameter[] = [];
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
    option("background", "背景透明度", imageBackgroundRule(rules));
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

export async function mediaReceipt(
  assets: MediaAssetResult["assets"],
  assetIds: string[],
  kind: MediaAgentKind,
  context: ToolCallContext,
  ports: Pick<MediaAgentPorts, "resolveAssetPath" | "imageInfo">,
  returnImages: boolean,
  exportPlan?: PreparedMediaExport
) {
  const localMedia: LocalMediaReference[] = [];
  const measured = new Map<string, ImageInfo>();
  for (const asset of assets) {
    if (
      asset.type !== "image" &&
      asset.type !== "video" &&
      asset.type !== "audio"
    )
      continue;
    const path = await ports.resolveAssetPath(asset.path, context.signal);
    if (asset.type === "image" && ports.imageInfo) {
      const info = await ports.imageInfo(path, context.signal);
      if (info) measured.set(asset.id, info);
    }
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
          }
        : {}),
    });
  }

  const exported = await exportPlan?.save(assets);
  const paths = new Map(localMedia.map((media) => [media.id, media.path]));
  const exportPaths = new Map(
    exported?.files.map((file) => [file.assetId, file.path])
  );
  return {
    assets: assets.map((asset) => ({
      id: asset.id,
      name: asset.name,
      type: asset.type,
      mimeType: asset.mimeType,
      path: `appdata://${asset.path}`,
      ...(asset.type === "image"
        ? {
            ...measured.get(asset.id),
            ...(asset.metadata?.width && asset.metadata.height
              ? {
                  actual_size: `${asset.metadata.width}x${asset.metadata.height}`,
                }
              : {}),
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
  };
}
