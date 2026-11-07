// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.

import {
  executeAsyncMediaTask,
  openAiVideoTaskAdapter,
  openRouterVideoTaskAdapter,
  isOpenRouterProfile,
  type AsyncMediaRequest,
  type JsonValue,
  type ProviderProfile,
} from "@aiohub/llm-core";
import type { LlmResponse, MediaGenerationOptions } from "../../types";
import { toMediaProgressUpdate } from "../../types";
import type { ChatAdapterPorts } from "../../execution/chatAdapterPorts";
import type { LlmProfile } from "../../../types/llm-profiles";
import { toCoreMediaInput } from "../media-input";
import { createOpenAiHeaders } from "./headers";

export async function executeOpenAiVideo(
  profile: LlmProfile,
  options: MediaGenerationOptions,
  ports: ChatAdapterPorts
): Promise<LlmResponse> {
  const apiStyle = detectVideoApiStyle(profile, options.modelId);
  const inputs = (
    await Promise.all((options.inputAttachments ?? []).map(toCoreMediaInput))
  ).filter((input): input is NonNullable<typeof input> => input !== undefined);
  const request: AsyncMediaRequest = {
    kind: "video",
    model: options.modelId,
    prompt: options.prompt ?? "",
    inputs,
    parameters: {
      apiStyle,
      ...definedJson({
        size:
          apiStyle === "openrouter"
            ? options.size
            : (options.size ?? "1280x720"),
      }),
      ...definedJson({
        durationSeconds:
          apiStyle === "openrouter"
            ? options.durationSeconds
            : (options.durationSeconds ?? 8),
      }),
      ...definedJson({
        aspectRatio: options.aspectRatio,
        resolution: options.resolution,
        seed: options.seed,
        generateAudio: options.generateAudio,
        watermark: options.watermark,
        cameraFixed: options.cameraFixed,
      }),
      providerParameters: buildProviderParameters(profile, options, apiStyle),
    },
  };
  const endpoints: Record<string, string> = {};
  if (profile.customEndpoints?.videos) {
    endpoints.videos = profile.customEndpoints.videos;
    endpoints.arkVideos = profile.customEndpoints.videos;
  }
  if (profile.customEndpoints?.videoStatus) {
    endpoints.videoStatus = profile.customEndpoints.videoStatus;
  }
  if (profile.customEndpoints?.videoContent) {
    endpoints.videoContent = profile.customEndpoints.videoContent;
  }
  const providerProfile: ProviderProfile = {
    provider: profile.type,
    baseUrl:
      profile.baseUrl ||
      (isOpenRouterProfile(profile)
        ? "https://openrouter.ai/api/v1"
        : "https://api.openai.com/v1"),
    apiKey: profile.apiKeys?.[0],
    headers: createOpenAiHeaders(
      profile,
      options.requestId,
      ports.resolveCustomHeaders
    ),
    endpoints,
  };
  const extended = options as unknown as Record<string, unknown>;
  const task = await executeAsyncMediaTask({
    adapter:
      apiStyle === "openrouter"
        ? openRouterVideoTaskAdapter
        : openAiVideoTaskAdapter,
    profile: providerProfile,
    request,
    transport: ports.transport,
    transportOptions: {
      requestId: options.requestId ?? `video-${Date.now()}`,
      signal: options.signal,
      observer: options.transportObserver,
      timeoutMs: options.timeout,
      network: {
        strategy: options.forceProxy ? "proxy" : options.networkStrategy,
        relaxInvalidCerts: options.relaxIdCerts,
        http1Only: options.http1Only,
      },
    },
    pollIntervalMs:
      typeof extended.pollIntervalMs === "number"
        ? Math.max(0, extended.pollIntervalMs)
        : 5_000,
    onProgress: options.onMediaProgress
      ? (task) => options.onMediaProgress?.(toMediaProgressUpdate(task))
      : undefined,
  });
  if (apiStyle === "ark" && !task.assets?.length) {
    throw new Error(
      `Ark video generation task ${task.id} finished without a video URL in the status response (status: succeeded).`
    );
  }
  const thumbnailUrl = readString(task.metadata?.thumbnailUrl);
  return {
    content: task.assets?.length
      ? "Video generated successfully."
      : "No video generated.",
    videos: (task.assets ?? []).map((asset) =>
      asset.kind === "inline-base64"
        ? {
            id: task.id,
            b64_json: decodeBase64(asset.data),
            status: "completed" as const,
            thumbnailUrl,
          }
        : {
            id: task.id,
            url: asset.kind === "remote-url" ? asset.url : asset.id,
            status: "completed" as const,
            thumbnailUrl,
          }
    ),
    progress: task.progress ?? 100,
  };
}

function buildProviderParameters(
  profile: LlmProfile,
  options: MediaGenerationOptions,
  apiStyle: "openai" | "ark" | "agnes" | "openrouter"
): Record<string, JsonValue> {
  // Agnes 采用严格白名单校验，llm-core 已按官方文档构造请求体，
  // 任何多余字段（含 negative_prompt、providerParameters 展开）都会返回 400。
  if (apiStyle === "agnes") {
    return {};
  }
  const values: Record<string, unknown> = {
    ...(options.params ?? {}),
    ...(options.extraBody ?? {}),
    negative_prompt: options.negativePrompt,
    seed: options.seed,
    aspect_ratio: options.aspectRatio,
    resolution: options.resolution,
    guidance_scale: options.guidanceScale,
    prompt_enhancement: options.promptEnhancement,
    safety_setting: options.safetySetting,
    generate_audio: options.generateAudio,
    watermark: options.watermark,
    camera_fixed: options.cameraFixed,
    movement_amplitude: options.movementAmplitude,
    quality: options.quality,
    style: options.style,
  };
  // Ark 用 prompt 内嵌 flag（--duration/--ratio），
  // 这组 snake_case 注入字段只适用于其他第三方 OpenAI 兼容网关。
  if (
    apiStyle !== "ark" &&
    !(profile.baseUrl || "").includes("api.openai.com")
  ) {
    values.duration = options.durationSeconds ?? 8;
    values.ratio = options.aspectRatio;
    values.prompt_optimizer = options.promptEnhancement;
  }
  return definedJson(values);
}

function detectVideoApiStyle(
  profile: LlmProfile,
  modelId: string
): "openai" | "ark" | "agnes" | "openrouter" {
  if (isOpenRouterProfile(profile)) return "openrouter";
  const baseUrl = (profile.baseUrl || "").toLowerCase();
  const model = modelId.toLowerCase();
  if (
    baseUrl.includes("ark.cn-") ||
    baseUrl.includes("volces.com/api/v3") ||
    model.includes("seedance") ||
    model.includes("doubao-seedance")
  ) {
    return "ark";
  }
  if (baseUrl.includes("agnes-ai.com") || model.includes("agnes-video-")) {
    return "agnes";
  }
  return "openai";
}

function definedJson(
  values: Record<string, unknown>
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(values)) {
    const normalized = toJson(value);
    if (normalized !== undefined) result[key] = normalized;
  }
  return result;
}

function toJson(value: unknown): JsonValue | undefined {
  if (
    value === null ||
    ["string", "number", "boolean"].includes(typeof value)
  ) {
    return value as JsonValue;
  }
  if (Array.isArray(value)) {
    const result = value.map(toJson);
    return result.every((item) => item !== undefined)
      ? (result as JsonValue[])
      : undefined;
  }
  if (typeof value === "object" && value !== null) {
    return definedJson(value as Record<string, unknown>);
  }
  return undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function decodeBase64(value: string): ArrayBuffer {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return buffer;
}
