// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { validateCoverInput } from "./minimax-music/protocol";
import type {
  JsonValue,
  MediaInput,
  SyncMediaRequest,
  SyncMediaResponse,
} from "@aiohub/llm-core";
import type { MediaGenerationOptions, LlmResponse } from "../types";
export async function toCoreImageRequest(
  options: MediaGenerationOptions
): Promise<SyncMediaRequest> {
  const inputs = (
    await Promise.all((options.inputAttachments ?? []).map(toCoreMediaInput))
  ).filter((input): input is MediaInput => input !== undefined);
  const mask = options.mask
    ? await toCoreMediaInput({ type: "mask", b64: options.mask })
    : undefined;
  const ext = options as MediaGenerationOptions & Record<string, unknown>;
  return {
    kind: "image",
    model: options.modelId,
    prompt: options.prompt ?? "",
    inputs,
    mask,
    count: options.n,
    providerParams: options.providerParams,
    size: options.size,
    quality: options.quality,
    style: options.style,
    responseFormat: resolveResponseFormat(options.responseFormat),
    seed: options.seed,
    negativePrompt: options.negativePrompt,
    guidanceScale: options.guidanceScale,
    inferenceSteps: options.numInferenceSteps,
    aspectRatio: options.aspectRatio,
    extensions: {
      ...options.params,
      ...options.extraBody,
      ...toJsonExtensions({
        user: ext.user,
        background: ext.background,
        inputFidelity: ext.inputFidelity,
        partialImages: ext.partialImages,
        outputCompression: ext.outputCompression,
        moderation: ext.moderation,
        aspect_ratio: ext.aspect_ratio,
        resolution: ext.resolution,
        output_format: options.outputFormat,
      }),
    },
  };
}

export async function toCoreMediaInput(
  attachment: unknown
): Promise<MediaInput | undefined> {
  if (!attachment) return undefined;
  if (attachment instanceof Blob) {
    return {
      type: "image",
      filename: "reference.png",
      source: {
        kind: "bytes",
        data: new Uint8Array(await attachment.arrayBuffer()),
        contentType: attachment.type || "image/png",
      },
    };
  }
  if (typeof attachment === "string") {
    return fromStringSource("image", attachment);
  }
  if (typeof attachment !== "object") return undefined;
  const value = attachment as Record<string, unknown>;
  const type = normalizeMediaType(value.type);
  if (!type) return undefined;
  const path = readString(value.path);
  const contentType = readString(value.mimeType) ?? defaultContentType(type);
  if (path) {
    return {
      type,
      role: normalizeRole(value.role),
      filename: readString(value.name),
      source: {
        kind: "local-file",
        ref: { kind: "local-file-ref", path, contentType },
      },
    };
  }
  const source = readString(value.b64) ?? readString(value.url);
  const input = source
    ? fromStringSource(type, source, contentType)
    : undefined;
  if (!input) return undefined;
  input.role = normalizeRole(value.role);
  input.filename = readString(value.name);
  return input;
}

function fromStringSource(
  type: MediaInput["type"],
  source: string,
  fallbackContentType = defaultContentType(type)
): MediaInput {
  const match = source.match(/^data:([^;,]+);base64,(.*)$/s);
  return {
    type,
    source: match
      ? { kind: "inline-base64", contentType: match[1], data: match[2] }
      : /^https?:\/\//i.test(source)
        ? { kind: "remote-url", url: source }
        : {
            kind: "inline-base64",
            contentType: fallbackContentType,
            data: source,
          },
  };
}

export function toDesktopImageResponse(
  response: SyncMediaResponse
): LlmResponse {
  const images = response.assets.map((asset) => {
    if (asset.kind === "remote-url") {
      return { url: asset.url, revisedPrompt: asset.revisedPrompt };
    }
    if (asset.kind === "inline-base64") {
      return {
        b64_json: asset.data,
        revisedPrompt: asset.revisedPrompt,
        mimeType: asset.contentType,
      };
    }
    return { url: asset.id, revisedPrompt: asset.revisedPrompt };
  });
  return {
    content: response.content,
    images,
    revisedPrompt: readString(response.metadata?.revisedPrompt),
    seed: readNumber(response.metadata?.seed),
    timings: asRecord(response.metadata?.timings),
    systemFingerprint: readString(response.metadata?.systemFingerprint),
  };
}

function toJsonExtensions(
  values: Record<string, unknown>
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (
      value === null ||
      ["string", "number", "boolean"].includes(typeof value)
    ) {
      result[key] = value as JsonValue;
    }
  }
  return result;
}

function resolveResponseFormat(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function normalizeMediaType(value: unknown): MediaInput["type"] | undefined {
  return ["image", "audio", "video", "mask"].includes(String(value))
    ? (value as MediaInput["type"])
    : undefined;
}

function normalizeRole(value: unknown): MediaInput["role"] | undefined {
  return ["reference", "first_frame", "last_frame"].includes(String(value))
    ? (value as MediaInput["role"])
    : undefined;
}

function defaultContentType(type: MediaInput["type"]): string {
  if (type === "audio") return "audio/mpeg";
  if (type === "video") return "video/mp4";
  return "image/png";
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Task admission rejects malformed references rather than silently dropping a paid generation input. */
export function validateMediaTaskInput(options: Record<string, unknown>) {
  if (options.musicAction !== undefined) {
    if (
      options.musicAction !== "cover-preprocess" ||
      options.inputAttachments !== undefined ||
      options.mask !== undefined
    )
      throw new TypeError("音乐处理用途或参考输入无效");
    validateCoverInput(
      options as unknown as Pick<MediaGenerationOptions, "params">
    );
  }
  if (
    options.mediaOperation !== undefined &&
    !["image", "video", "audio", "music"].includes(
      String(options.mediaOperation)
    )
  )
    throw new TypeError("媒体请求用途无效");
  const media = [
    "prompt",
    "inputAttachments",
    "mask",
    "musicAction",
    "mediaOperation",
  ].some((key) => options[key] !== undefined);
  if (!media) return;
  if (
    [
      "decisionInput",
      "rerankQuery",
      "transcriptionInput",
      "embeddingInput",
    ].some((key) => options[key] !== undefined)
  )
    throw new TypeError("媒体输入与其他请求用途冲突");
  if (
    (options.prompt !== undefined && typeof options.prompt !== "string") ||
    (options.mask !== undefined && typeof options.mask !== "string")
  )
    throw new TypeError("媒体提示词或遮罩格式无效");
  if (options.inputAttachments === undefined) return;
  if (!Array.isArray(options.inputAttachments))
    throw new TypeError("媒体参考附件格式无效");
  for (const value of options.inputAttachments) {
    if (typeof value === "string" && value.trim()) continue;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new TypeError("媒体参考附件格式无效");
    const item = value as Record<string, unknown>;
    if (
      !["image", "video", "audio", "mask"].includes(String(item.type)) ||
      !["path", "b64", "url"].some(
        (key) => typeof item[key] === "string" && (item[key] as string).trim()
      ) ||
      ["path", "b64", "url", "mimeType", "name"].some(
        (key) =>
          item[key] !== undefined &&
          (typeof item[key] !== "string" ||
            (key !== "b64" && /[\r\n\0]/.test(item[key] as string)))
      ) ||
      (item.role !== undefined &&
        !["reference", "first_frame", "last_frame"].includes(String(item.role)))
    )
      throw new TypeError("媒体参考附件格式无效");
  }
}
