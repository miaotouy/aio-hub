// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmResponse } from "../../../llm-apis/types";
import type {
  Asset,
  AssetImportOptions,
} from "../../../types/asset-management";
import type {
  MediaAssetOutput,
  MediaAssetResult,
  MediaAssetRetry,
} from "../../../shared/runtime/media-generation";
import { embedMetadata } from "../../../utils/generatedMediaMetadataWriter";
import { writeStandardMediaMetadata } from "../../../utils/standardMediaMetadataWriter";
import { waitForOwnerOperation } from "../../../utils/waitForOwnerOperation";
import {
  isRemoteMediaUrl,
  MediaAssetImportError,
  normalizeMediaAssetDownloadTimeout,
} from "../../../shared/runtime/media-generation";

interface MediaAssetInput {
  output: MediaAssetOutput;
  prompt: string;
  negativePrompt?: string;
  modelId: string;
  profileId: string;
  params: Record<string, unknown>;
}

interface MediaAssetPorts {
  download(url: string, signal: AbortSignal): Promise<ArrayBuffer>;
  importBytes(
    bytes: ArrayBuffer,
    name: string,
    options: AssetImportOptions
  ): Promise<Asset>;
  writeDerived(asset: Asset, metadata: object): Promise<void>;
  logger: { warn(message: string, error?: unknown): void };
}

/** The same media handling serves desktop background tasks and the workbench fallback. */
export async function storeGeneratedMedia(
  input: MediaAssetInput,
  response: LlmResponse,
  ports: MediaAssetPorts,
  signal: AbortSignal
): Promise<MediaAssetResult> {
  const items = [
    ...(response.images ?? []).map((item) => ({
      ...item,
      type: "image",
      mime: item.mimeType || "image/png",
      extension: "png",
    })),
    ...(response.videos ?? []).map((item) => ({
      ...item,
      type: "video",
      mime: "video/mp4",
      extension: "mp4",
    })),
    ...(response.audios ?? []).map((item) => ({
      ...item,
      type: "audio",
      mime: audioFormatToMimeType(item.format?.toLowerCase() || "mp3"),
      extension: /^[a-z0-9]{1,10}$/i.test(item.format ?? "")
        ? item.format!.toLowerCase()
        : "mp3",
    })),
  ];
  if (!items.length)
    throw new Error(
      response.content
        ? `响应中没有媒体资产：${response.content.slice(0, 120)}`
        : "响应中没有媒体资产"
    );

  const importFailure = (message: string) =>
    new MediaAssetImportError(message, getMediaAssetRetry(response));
  const { taskId, type, tags } = input.output;
  const downloadTimeout = normalizeMediaAssetDownloadTimeout(
    input.output.downloadTimeout
  );
  // Preserve the workbench's separate download budget and import watchdog.
  const timeout = AbortSignal.timeout(downloadTimeout * items.length + 120_000);
  const stage = AbortSignal.any([signal, timeout]);
  const assets: Asset[] = [];
  try {
    await waitForOwnerOperation(async () => {
      for (const [itemIndex, item] of items.entries()) {
        stage.throwIfAborted();
        try {
          const source = item.b64_json || item.url;
          if (!source) continue;
          const dataUrl =
            typeof source === "string" ? parseDataUrl(source) : null;
          const mime = dataUrl?.mimeType ?? item.mime;
          let bytes: ArrayBuffer;
          if (source instanceof ArrayBuffer) bytes = source;
          else if (dataUrl || item.b64_json) {
            const binary = atob(dataUrl?.base64 ?? source);
            bytes = new ArrayBuffer(binary.length);
            const decoded = new Uint8Array(bytes);
            for (let i = 0; i < decoded.length; i++)
              decoded[i] = binary.charCodeAt(i);
          } else {
            const download = AbortSignal.any([
              stage,
              AbortSignal.timeout(downloadTimeout),
            ]);
            bytes = await waitForOwnerOperation(
              () => ports.download(source, download),
              download
            );
          }
          if (!bytes.byteLength) continue;
          if (item.type === "audio" && tags) {
            try {
              bytes = await writeStandardMediaMetadata(
                bytes,
                mime,
                buildStandardAudioMetadata({
                  input,
                  response,
                  itemIndex,
                  settings: tags,
                })
              );
            } catch (error) {
              ports.logger.warn("写入标准音频元数据失败，已继续入库", error);
            }
          }
          const metadata = {
            prompt: input.prompt,
            negativePrompt: input.negativePrompt,
            modelId: input.modelId,
            params: input.params,
            revisedPrompt: response.revisedPrompt,
            seed: response.seed,
            genType: type,
            version: "1.0.0",
            itemIndex,
          };
          try {
            bytes = await embedMetadata(bytes, mime, metadata, ports.logger);
          } catch (error) {
            ports.logger.warn("嵌入生成参数失败，已继续入库", error);
          }
          stage.throwIfAborted();
          const asset = await ports.importBytes(
            bytes,
            `generated-${taskId}-${itemIndex}.${mimeTypeToExtension(mime, item.extension)}`,
            {
              sourceModule: "media-generator",
              origin: {
                type: "generated",
                source: response.revisedPrompt || taskId,
                sourceModule: "media-generator",
              },
            }
          );
          stage.throwIfAborted();
          assets.push(asset);
          const { sheetPlan, editablePrompt } = input.output;
          await ports.writeDerived(
            asset,
            sheetPlan ? { ...metadata, sheetPlan, editablePrompt } : metadata
          );
        } catch (error) {
          stage.throwIfAborted();
          ports.logger.warn(`处理第 ${itemIndex + 1} 个生成资产失败`, error);
          if (
            items.length === 1 &&
            error instanceof Error &&
            error.name === "TimeoutError"
          ) {
            throw new Error(`下载媒体超时（${downloadTimeout / 1000} 秒）`);
          }
        }
      }
    }, stage);
  } catch (error) {
    signal.throwIfAborted();
    // If some assets already made it into the catalog, return those and avoid
    // offering to re-import the entire batch.
    if (!assets.length) {
      throw importFailure(
        timeout.aborted
          ? "生成资产入库超时"
          : error instanceof Error
            ? error.message
            : "生成资产入库失败"
      );
    }
  }
  if (!assets.length)
    throw importFailure("生成已返回媒体结果，但所有媒体文件入库失败");
  return { assets, assetIds: assets.map((asset) => asset.id) };
}

function getMediaAssetRetry(
  response: LlmResponse
): MediaAssetRetry | undefined {
  const images = (response.images ?? []).flatMap(({ url, mimeType }) =>
    isRemoteMediaUrl(url) ? [{ url, mimeType }] : []
  );
  const videos = (response.videos ?? []).flatMap(({ url }) =>
    isRemoteMediaUrl(url) ? [{ url }] : []
  );
  const audios = (response.audios ?? []).flatMap(({ url, format }) =>
    isRemoteMediaUrl(url) ? [{ url, format }] : []
  );
  if (images.length + videos.length + audios.length === 0) return;
  return {
    images,
    videos,
    audios,
    seed: response.seed,
    revisedPrompt: response.revisedPrompt,
  };
}

function parseDataUrl(
  url: string
): { mimeType: string; base64: string } | null {
  const match = url.match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

/**
 * 根据 MIME 类型推导文件扩展名
 */
function mimeTypeToExtension(mime: string, fallback: string): string {
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    "video/mp4": "mp4",
    "video/mpeg": "mpeg",
    "video/quicktime": "mov",
    "video/webm": "webm",
    "video/x-msvideo": "avi",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/opus": "opus",
    "audio/aac": "aac",
  };
  return map[mime] || fallback;
}

function audioFormatToMimeType(format: string): string {
  const map: Record<string, string> = {
    mp3: "audio/mpeg",
    mpeg: "audio/mpeg",
    wav: "audio/wav",
    opus: "audio/opus",
    aac: "audio/aac",
    pcm16: "audio/wav",
    pcm: "audio/pcm",
  };
  return map[format] || "audio/mpeg";
}

function buildStandardAudioMetadata(options: {
  input: MediaAssetInput;
  response: LlmResponse;
  itemIndex: number;
  settings: NonNullable<MediaAssetInput["output"]["tags"]>;
}) {
  const { input, response, itemIndex, settings } = options;
  const title =
    String(input.params.title || "").trim() ||
    createPromptTitle(input.prompt) ||
    `AIO Hub 生成音频 ${itemIndex + 1}`;
  const commentParts: string[] = [];

  if (settings.includePromptComment && input.prompt.trim()) {
    commentParts.push(`Prompt: ${truncateText(input.prompt, 800)}`);
  }
  if (settings.includeModelInfo) {
    commentParts.push(`Model: ${input.modelId}`);
    commentParts.push(`Profile: ${input.profileId}`);
    commentParts.push(`Task: ${input.output.taskId}`);
    if (response.seed !== undefined) {
      commentParts.push(`Seed: ${String(response.seed)}`);
    }
    if (response.revisedPrompt) {
      commentParts.push(
        `Revised prompt: ${truncateText(response.revisedPrompt, 500)}`
      );
    }
  }

  return {
    title,
    artist: settings.author,
    album: "AIO Hub Media Generator",
    genre: input.output.type === "music" ? "AI Music" : "AI Speech",
    comment: commentParts.join("\n"),
    software: "AIO Hub",
    date: new Date().toISOString().slice(0, 10),
  };
}

function createPromptTitle(prompt: string): string {
  return truncateText(prompt.replace(/\s+/g, " ").trim(), 80);
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3)}...`;
}
