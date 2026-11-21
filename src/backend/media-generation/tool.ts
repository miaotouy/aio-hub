// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_MEDIA_TIMEOUT,
  type MediaGenerationOptions,
} from "../../llm-apis/types";
import type { LlmProfile, LlmModelInfo } from "../../types/llm-profiles";
import type { LocalMediaReference } from "../../types/local-media";
import {
  MEDIA_AGENT_KINDS,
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
  resolveAssetPath(relative: string, signal: AbortSignal): Promise<string>;
}

const { sanitizeParams, usesAspectRatioMode, buildXaiSizeParams } =
  useMediaGenParamRules();

export function createMediaAgentTool(ports: MediaAgentPorts): ToolService {
  return {
    id: MEDIA_AGENT_TOOL_ID,
    name: "媒体生成",
    description: "使用已为 Agent 绑定的渠道和模型生成媒体，完成后返回资产。",
    settingsFields: MEDIA_AGENT_KINDS.map((kind) => ({
      name: kind,
      type: "string",
      label: MEDIA_AGENT_MODELS[kind].label,
    })),
    methods: [],
    async getMethods(signal) {
      const settings = await ports.settings();
      if (!MEDIA_AGENT_KINDS.some((kind) => settings[kind])) return [];
      const profiles = await ports.profiles(signal);
      signal.throwIfAborted();
      return MEDIA_AGENT_KINDS.flatMap((kind) => {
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
              description: `通过 ${profile.name} 的 ${model.name || model.id} 生成${spec.label}，完成并入库后返回资产。`,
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
              const { assets, assetIds } = await ports.generate(
                options,
                kind,
                context
              );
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
                });
              }
              return {
                success: true,
                type: kind,
                assets: assets.map((asset) => ({
                  id: asset.id,
                  name: asset.name,
                  type: asset.type,
                  mimeType: asset.mimeType,
                  path: `appdata://${asset.path}`,
                })),
                assetIds,
                localMedia,
              } as unknown as JsonValue;
            },
          },
        ];
      });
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
    if (name === "prompt" || args[name] === undefined) continue;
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
    ...(kind === "image" &&
    (model.capabilities?.preferChat || profile.type === "openai-responses")
      ? { messages: [{ role: "user", content: prompt }] }
      : {}),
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
