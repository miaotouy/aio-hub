// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_MEDIA_TIMEOUT,
  type MediaGenerationOptions,
} from "../../llm-apis/types";
import type { LlmProfile, LlmModelInfo } from "../../types/llm-profiles";
import type { Asset } from "../../types/asset-management";
import type { LocalMediaReference } from "../../types/local-media";
import {
  MEDIA_AGENT_KINDS,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
  MEDIA_AGENT_INSPECT_IMAGE,
  MEDIA_AGENT_MODELS,
  MEDIA_AGENT_TOOL_ID,
  type MediaAgentKind,
  type MediaAssetResult,
} from "../../shared/runtime/media-generation";
import type {
  JsonValue,
  ToolArguments,
  ToolParameter,
} from "../../shared/runtime/tools";
import type { ChannelTaskChatOptions } from "../../background-runtime/channel-task-protocol";
import { useMediaGenParamRules } from "../../tools/media-generator/composables/useMediaGenParamRules";
import {
  ToolRuntimeError,
  type ToolService,
  type ToolMethod,
  type ToolCallContext,
} from "../tools/types";

export interface MediaAgentPorts {
  settings(): Promise<Readonly<ToolArguments>>;
  profiles(signal: AbortSignal): Promise<LlmProfile[]>;
  generate(
    options: ChannelTaskChatOptions,
    kind: MediaAgentKind,
    context: ToolCallContext
  ): Promise<MediaAssetResult>;
  getImageAsset(id: string, signal: AbortSignal): Promise<Asset | null>;
  readReferenceImage(
    id: string,
    signal: AbortSignal
  ): Promise<ReferenceImage | null>;
  resolveAssetPath(relative: string, signal: AbortSignal): Promise<string>;
}

type ReferenceImage = NonNullable<
  MediaGenerationOptions["inputAttachments"]
>[number];
const referenceIdsField = "reference_asset_ids";

async function prepareReferenceImages(
  value: JsonValue | undefined,
  context: ToolCallContext,
  readReferenceImage: MediaAgentPorts["readReferenceImage"]
): Promise<ReferenceImage[] | undefined> {
  if (value === undefined) return;
  if (
    !Array.isArray(value) ||
    value.some((id) => typeof id !== "string" || !id.trim())
  )
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      "参考图 ID 必须是字符串数组"
    );
  const ids = value as string[];
  assertChatImages(ids, context);
  const images: ReferenceImage[] = [];
  const prepared = new Map<string, ReferenceImage>();
  for (const id of ids) {
    context.signal.throwIfAborted();
    let image = prepared.get(id);
    if (!image) {
      image = (await readReferenceImage(id, context.signal)) ?? undefined;
      if (!image)
        throw new ToolRuntimeError(
          "REFERENCE_IMAGE_UNAVAILABLE",
          `参考图已移除或无法读取（${id}），请重新选择图片`
        );
      prepared.set(id, image);
    }
    images.push(image);
  }
  return images.length ? images : undefined;
}

function assertChatImages(ids: readonly string[], context: ToolCallContext) {
  if (!context.chatSessionId || !context.referenceImageAssetIds)
    throw new ToolRuntimeError(
      "REFERENCE_CHAT_REQUIRED",
      "请在聊天中使用消息附件或生成结果中的图片 ID"
    );
  const allowed = new Set(context.referenceImageAssetIds);
  if (ids.some((id) => !allowed.has(id)))
    throw new ToolRuntimeError(
      "REFERENCE_NOT_IN_CONTEXT",
      "该图片不在本轮聊天上下文中，请重新发送该图片"
    );
}

function inspectImage(ports: MediaAgentPorts): ToolMethod {
  return {
    metadata: {
      name: MEDIA_AGENT_INSPECT_IMAGE,
      displayName: "查看图片",
      description:
        "按 asset_id 查看当前聊天中的一张图片，包括仅返回 ID 的生成结果。可写明要核对的细节。收到图片后再判断；如果只有转写，请说明依据。",
      agentCallable: true,
      executionMode: "sync",
      parameters: [
        {
          name: "asset_id",
          type: "string",
          required: true,
          description: "图片附件清单或生成回执中的图片 ID",
        },
        {
          name: "question",
          type: "string",
          description: "需要核对的细节，例如：招牌上是否写着 OPEN？",
        },
      ],
      returnType: "object",
    },
    async invoke(args, context) {
      const id = typeof args.asset_id === "string" ? args.asset_id.trim() : "";
      if (!id)
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请选择要查看的图片 ID"
        );
      assertChatImages([id], context);
      const asset = await ports.getImageAsset(id, context.signal);
      if (!asset)
        throw new ToolRuntimeError(
          "REFERENCE_IMAGE_UNAVAILABLE",
          "图片已移除或无法读取，请重新发送图片"
        );
      const path = await ports.resolveAssetPath(asset.path, context.signal);
      const question =
        typeof args.question === "string" ? args.question.trim() : "";
      const localMedia: LocalMediaReference[] = [
        {
          id: asset.id,
          type: "image",
          name: asset.name,
          mimeType: asset.mimeType,
          size: asset.size,
          path,
          assetPath: asset.path,
          agentImageResult: "inspect",
        },
      ];
      return {
        success: true,
        assetIds: [id],
        ...(question ? { question } : {}),
        localMedia,
      } as unknown as JsonValue;
    },
  };
}

const { sanitizeParams, usesAspectRatioMode, buildXaiSizeParams } =
  useMediaGenParamRules();

export function createMediaAgentTool(ports: MediaAgentPorts): ToolService {
  const inspect = inspectImage(ports);
  return {
    id: MEDIA_AGENT_TOOL_ID,
    name: "媒体生成",
    description: "使用已为 Agent 绑定的渠道和模型生成媒体，完成后返回资产。",
    settingsFields: [
      ...MEDIA_AGENT_KINDS.map((kind) => ({
        name: kind,
        type: "string" as const,
        label: MEDIA_AGENT_MODELS[kind].label,
      })),
      {
        name: MEDIA_AGENT_IMAGE_RETURN_SETTING,
        type: "boolean",
        label: "自动将生成图片发给 Agent",
      },
    ],
    defaultSettings: { [MEDIA_AGENT_IMAGE_RETURN_SETTING]: true },
    methods: [inspect],
    async getMethods(signal) {
      const settings = await ports.settings();
      if (!MEDIA_AGENT_KINDS.some((kind) => settings[kind])) return [inspect];
      const profiles = await ports.profiles(signal);
      signal.throwIfAborted();
      const generationMethods = MEDIA_AGENT_KINDS.flatMap((kind) => {
        const spec = MEDIA_AGENT_MODELS[kind];
        const selected = profiles
          .flatMap((profile) =>
            profile.enabled
              ? profile.models.map((model) => ({ profile, model }))
              : []
          )
          .find(
            ({ profile, model }) =>
              `${profile.id}:${model.id}` === settings[kind] &&
              model.capabilities?.[spec.capability] === true
          );
        if (!selected) return [];
        const { profile, model } = selected;
        const parameters = generationParameters(kind, model, profile.type);
        return [
          {
            timeoutMs: null,
            completionBound: true,
            metadata: {
              name: `generate_${kind}`,
              displayName: `生成${spec.label}`,
              description: `通过 ${profile.name} 的 ${model.name || model.id} 生成${spec.label}，完成并入库后返回资产。${kind === "image" ? "如需继续改图，从消息附件清单或生成结果选择 asset_id，按需传入 reference_asset_ids。如果只收到结果 ID 且需要看图，可调用已启用的 inspect_image。" : ""}`,
              agentCallable: true,
              executionMode: "sync" as const,
              parameters,
              returnType: "object",
            },
            summarizeRequest(args: Readonly<ToolArguments>) {
              return {
                模型: model.name || model.id,
                提示词: String(args.prompt ?? "").slice(0, 500),
              };
            },
            async invoke(args: ToolArguments, context: ToolCallContext) {
              const prompt =
                typeof args.prompt === "string" ? args.prompt.trim() : "";
              if (!prompt)
                throw new ToolRuntimeError(
                  "INVALID_ARGUMENTS",
                  "请输入生成提示词"
                );
              const options = buildOptions(
                args,
                parameters,
                kind,
                profile,
                model,
                prompt
              );
              if (kind === "image") {
                const attachments = await prepareReferenceImages(
                  args[referenceIdsField],
                  context,
                  ports.readReferenceImage
                );
                if (attachments)
                  (options as MediaGenerationOptions).inputAttachments =
                    attachments;
              }
              const { assets, assetIds } = await ports.generate(
                options,
                kind,
                context
              );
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
                const path = await ports.resolveAssetPath(
                  asset.path,
                  context.signal
                );
                localMedia.push({
                  id: asset.id,
                  type: asset.type,
                  name: asset.name,
                  mimeType: asset.mimeType,
                  size: asset.size,
                  path,
                  assetPath: asset.path,
                  ...(kind === "image" && asset.type === "image"
                    ? { agentImageResult: returnImages ? "auto" : "receipt" }
                    : {}),
                });
              }
              return {
                success: true,
                type: kind,
                ...(kind === "image" && !returnImages
                  ? { count: assetIds.length }
                  : {
                      assets: assets.map((asset) => ({
                        id: asset.id,
                        name: asset.name,
                        type: asset.type,
                        mimeType: asset.mimeType,
                        path: `appdata://${asset.path}`,
                      })),
                    }),
                assetIds,
                localMedia,
              } as unknown as JsonValue;
            },
          },
        ];
      });
      return [...generationMethods, inspect];
    },
  };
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
      name === referenceIdsField ||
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

function generationParameters(
  kind: MediaAgentKind,
  model: LlmModelInfo,
  provider: LlmProfile["type"]
): ToolParameter[] {
  const rules = model.mediaGenParams;
  const result: ToolParameter[] = [
    {
      name: "prompt",
      type: "string",
      required: true,
      description: kind === "speech" ? "待朗读的文字" : "生成提示词",
    },
  ];
  if (kind === "image")
    result.push({
      name: referenceIdsField,
      type: "array",
      description:
        "从本轮聊天上下文取得的图片 asset_id 字符串数组；按数组顺序使用原图。省略则仅按文字生成。",
    });
  const add = (
    name: string,
    type: string,
    description: string,
    defaultValue?: JsonValue
  ) =>
    result.push({
      name,
      type,
      description,
      ...(defaultValue === undefined ? {} : { defaultValue }),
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
    const choices = rule.options?.map(({ value }) => value).join("、");
    add(name, "string", choices ? `${label}：${choices}` : label, rule.default);
  };
  const number = (
    name: string,
    label: string,
    rule?: { supported?: boolean; min?: number; max?: number; default?: number }
  ) => {
    if (!rule || rule.supported === false) return;
    const limits = [
      rule.min == null ? "" : `最小 ${rule.min}`,
      rule.max == null ? "" : `最大 ${rule.max}`,
    ].filter(Boolean);
    add(
      name,
      "number",
      limits.length ? `${label}（${limits.join("，")}）` : label,
      rule.default
    );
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
    } else if (rules?.size)
      option("size", "尺寸", {
        options: rules.size.presets,
        default: rules.size.default,
      });
    if (rules?.negativePrompt?.supported)
      add("negative_prompt", "string", "负向提示词");
    if (rules?.seed?.supported) add("seed", "number", "随机种子，留空则随机");
  }
  if (kind === "image") {
    option("quality", "质量", rules?.quality);
    option("style", "风格", rules?.style);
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
        provider === "openrouter" ? "输出格式：mp3、pcm" : "模型支持的音频格式"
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
    add(
      "suno_mode",
      "string",
      "simple：用提示词描述歌曲；custom：把提示词作为歌词"
    );
    add("title", "string", "自定义歌曲标题");
    add("tags", "string", "自定义歌曲风格");
    add("make_instrumental", "boolean", "生成纯音乐");
  }
  return result;
}
