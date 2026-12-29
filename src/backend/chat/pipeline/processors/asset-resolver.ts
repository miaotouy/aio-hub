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
  agentImageUnavailable,
  isAgentImageDelivery,
} from "../../image-references";
import { needsMp3, usesClientVideo } from "../../media-input";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import {
  AttachmentSizeError,
  ContextDependencyError,
} from "../../../../shared/chat/context-errors";
import {
  ContextAttachmentError,
  attachmentDiagnostics,
} from "../../context-attachment-error";
import {
  encodedMediaBytes,
  MAX_INLINE_MEDIA_PART_BYTES,
  MAX_INLINE_MEDIA_TOTAL_BYTES,
  exceedsInlineMediaBudget,
  toolMediaSizeNotice,
} from "../../../../shared/chat/request-budget";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../shared/chat/pipeline/types";
import type { LlmMessageContent } from "../../../../llm-apis/common";
import type { ContextResizeOptions as ResizeOptions } from "../service-ports";
import type { PipelineAttachment } from "../../../../shared/chat/pipeline-attachment";

import { runContextOperation } from "../runContextOperation";
import type { AssetResolverPorts } from "../service-ports";

type ReserveInlineMedia = (encodedBytes: number) => void;
type RunAttachmentStage = <T>(
  stage: string,
  operation: () => T | Promise<T>
) => Promise<T>;
type ImageDimensions = NonNullable<
  PipelineAttachment["imageAnalysis"]
>["original"];
interface ProcessedImage {
  content: LlmMessageContent;
  original: ImageDimensions;
  sent: ImageDimensions;
}

class InlineMediaSizeError extends AttachmentSizeError {}

/** Original processor with execution-owned host services. */
export function createAssetResolver({
  attachmentLimits,
  logger,
  errorHandler,
  convertArrayBufferToBase64,
  convertPdfToImages,
  getImageDimensions,
  resizeImage,
  getAttachmentBuffer,
  convertAudioToMp3,
  processImageSlices,
}: AssetResolverPorts) {
  const mediaPlaceholders = new Map<LlmMessageContent["type"], string>([
    ["image", "[图片]"],
    ["audio", "[音频]"],
    ["video", "[视频]"],
    ["document", "[文档]"],
  ]);

  const recordWarning = (
    context: PipelineContext,
    asset: PipelineAttachment,
    stage: string,
    message: string,
    error: unknown,
    readBytes?: number
  ) =>
    context.logs.push({
      processorId: "asset-resolver",
      level: "warn",
      message,
      details: {
        ...attachmentDiagnostics(asset),
        stage,
        readBytes,
        reason: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      },
    });

  /**
   * 处理图片附件：包括模型安全缩放、用户压缩策略及 Base64 转换
   */
  async function processImageAsset(
    asset: PipelineAttachment,
    buffer: ArrayBuffer,
    context: PipelineContext,
    reserve: ReserveInlineMedia,
    run: RunAttachmentStage
  ): Promise<ProcessedImage[]> {
    let imageBuffer: ArrayBuffer = buffer;
    const originalSize = buffer.byteLength;

    // 验证图片是否有效（防止损坏的图片或不支持的格式如 wmf/emf 穿透到上游 API 导致 400 报错）
    const dims = await run("图片解码", () => getImageDimensions(imageBuffer));
    if (dims.width === 0 || dims.height === 0) {
      throw new Error("图片尺寸为 0，可能格式不支持（如 wmf/emf）或已损坏");
    }

    // 1. 模型安全约束缩放
    const maxDim = context.capabilities?.maxImageDimension;
    const imgConfig = context.agentConfig?.parameters?.imageCompression;
    // WebP 直接从原件按两者中更小的上限编码，避免中间 PNG 丢失动画。
    const combineWebp = imgConfig?.enabled && imgConfig.format === "webp";
    async function applyModelLimit() {
      if (!maxDim || maxDim <= 0) return;
      try {
        if (dims.width > maxDim || dims.height > maxDim) {
          imageBuffer = await run("图片缩放", () =>
            resizeImage(imageBuffer, {
              maxWidth: maxDim,
              maxHeight: maxDim,
            })
          );
          logger.debug("模型安全约束：图片已自动缩放", {
            assetId: asset.id,
            original: `${dims.width}×${dims.height}`,
            maxDim,
          });
        }
      } catch (e) {
        if (e instanceof ContextDependencyError) throw e;
        context.signal?.throwIfAborted();
        logger.warn("模型安全约束缩放失败，保持原始图片", {
          assetId: asset.id,
          error: e,
        });
        recordWarning(
          context,
          asset,
          "图片缩放",
          "模型安全约束缩放失败，保持原始图片",
          e,
          buffer.byteLength
        );
      }
    }

    if (!combineWebp) await applyModelLimit();

    // 2. 用户压缩策略
    if (imgConfig?.enabled) {
      try {
        const limit = Math.min(
          imgConfig.maxDimension || 4096,
          combineWebp && maxDim && maxDim > 0 ? maxDim : Infinity
        );
        const resizeOpts: ResizeOptions = {
          maxWidth: limit,
          maxHeight: limit,
        };
        if (imgConfig.format && imgConfig.format !== "original") {
          resizeOpts.format = imgConfig.format;
          resizeOpts.quality = imgConfig.quality ?? 0.85;
        }
        imageBuffer = await run("图片压缩", () =>
          resizeImage(imageBuffer, resizeOpts)
        );
        logger.debug("用户压缩策略已应用", { assetId: asset.id, ...imgConfig });
      } catch (e) {
        if (e instanceof ContextDependencyError) throw e;
        context.signal?.throwIfAborted();
        logger.warn("用户压缩策略失败，保持当前图片", {
          assetId: asset.id,
          error: e,
        });
        recordWarning(
          context,
          asset,
          "图片压缩",
          "用户压缩策略失败，保持当前图片",
          e,
          buffer.byteLength
        );
        if (combineWebp) await applyModelLimit();
      }
    }

    const sentSize = imageBuffer.byteLength;
    const sentDimensions =
      imageBuffer === buffer
        ? dims
        : await run("图片尺寸读取", () => getImageDimensions(imageBuffer));
    reserve(encodedMediaBytes(sentSize));
    const finalBase64 = await run("Base64 编码", () =>
      convertArrayBufferToBase64(imageBuffer)
    );
    return [
      {
        content: { type: "image", imageBase64: finalBase64 },
        original: {
          width: dims.width,
          height: dims.height,
          size: originalSize,
        },
        sent: {
          width: sentDimensions.width,
          height: sentDimensions.height,
          size: sentSize,
        },
      },
    ];
  }

  /**
   * 处理文档附件：支持 PDF 转图片序列或直接 Base64
   */
  async function processDocumentAsset(
    asset: PipelineAttachment,
    buffer: ArrayBuffer,
    context: PipelineContext,
    reserve: ReserveInlineMedia,
    run: RunAttachmentStage
  ): Promise<LlmMessageContent[]> {
    const capabilities = context.capabilities;

    // 核心改进：如果模型【完全不支持】原生文档，但支持视觉，且是 PDF，则现场转图片序列
    if (
      asset.mimeType === "application/pdf" &&
      !capabilities?.document &&
      capabilities?.vision
    ) {
      logger.info(
        "模型不支持原生 PDF 但支持视觉，正在现场将 PDF 转换为图片序列...",
        { assetName: asset.name }
      );
      try {
        const pdfImages = await run("PDF 渲染", () =>
          convertPdfToImages(buffer)
        );
        if (pdfImages.length > 0) {
          for (const image of pdfImages) reserve(image.base64.length);
          return pdfImages.map((img) => ({
            type: "image",
            imageBase64: img.base64,
          }));
        }
      } catch (pdfError) {
        if (pdfError instanceof ContextDependencyError) throw pdfError;
        context.signal?.throwIfAborted();
        logger.error(
          "现场 PDF 转图片失败，回退到原始文档模式",
          pdfError as Error
        );
        recordWarning(
          context,
          asset,
          "PDF 渲染",
          "PDF 转图片失败，沿用原始文档",
          pdfError,
          buffer.byteLength
        );
      }
    }

    reserve(encodedMediaBytes(buffer.byteLength));
    const docBase64 = await run("Base64 编码", () =>
      convertArrayBufferToBase64(buffer)
    );
    const documentFormat = capabilities?.documentFormat || "base64";
    if (documentFormat === "openai_file") {
      logger.warn(
        "documentFormat: openai_file 尚未完全支持，暂时回退到 base64"
      );
    }

    return [
      {
        type: "document",
        source: {
          type: "base64",
          media_type: asset.mimeType,
          data: docBase64,
        },
      },
    ];
  }

  /**
   * 处理音视频附件
   */
  async function processMediaAsset(
    mimeType: string,
    buffer: ArrayBuffer | Uint8Array,
    type: "audio" | "video",
    reserve: ReserveInlineMedia,
    run: RunAttachmentStage
  ): Promise<LlmMessageContent[]> {
    reserve(encodedMediaBytes(buffer.byteLength));
    const base64 = await run("Base64 编码", () =>
      convertArrayBufferToBase64(buffer)
    );
    return [
      {
        type,
        source: {
          type: "base64",
          media_type: mimeType,
          data: base64,
        },
      } as LlmMessageContent,
    ];
  }

  const assetResolver: ContextProcessor = {
    ...BUILTIN_CONTEXT_PROCESSORS.assetResolver,
    execute: async (context: PipelineContext) => {
      let processedCount = 0;
      let errorCount = 0;
      let encodedMediaTotal = 0;
      let toolMediaBytes = 0;
      let readBytesTotal = 0;
      let mediaPartCount = 0;
      const previewParts = new Map<
        PipelineContext["messages"][number],
        Array<{ asset: PipelineAttachment; parts: LlmMessageContent[] }>
      >();
      const capturePreview =
        context.sharedData.get("isPreviewMode") === true &&
        context.previewPurpose !== "statistics";
      const deferredMedia = new Map<
        PipelineContext["messages"][number],
        LlmMessageContent["type"][]
      >();

      // Read explicit attachments before optional tool assets use the snapshot cache.
      const attachmentGroups = [false, true].flatMap((toolMedia) =>
        context.messages.flatMap((msg) => {
          const attachments = msg._attachments?.filter(
            (asset) => Boolean(asset.toolAssetMedia) === toolMedia
          );
          return attachments?.length ? [{ msg, attachments }] : [];
        })
      );
      for (const { msg, attachments } of attachmentGroups) {
        const newContentParts: LlmMessageContent[] = [];

        // 1. 保留原有内容
        if (typeof msg.content === "string") {
          if (msg.content.trim())
            newContentParts.push({ type: "text", text: msg.content });
        } else if (Array.isArray(msg.content)) {
          newContentParts.push(...msg.content);
        }

        // 2. 处理附件
        for (const asset of attachments) {
          // Keep a receipt when the receiver needs image text and the pipeline did not supply it.
          const transcription = context.settings.transcription;
          if (
            isAgentImageDelivery(asset) &&
            (!context.capabilities?.vision ||
              (asset.agentImageResult === "auto" &&
                transcription.enabled &&
                transcription.strategy === "always"))
          ) {
            newContentParts.push({
              type: "text",
              text: agentImageUnavailable(asset.name),
            });
            continue;
          }
          const type = asset.type;
          if (type === "other") {
            logger.warn("跳过不支持的附件类型", {
              assetType: type,
              assetName: asset.name,
            });
            continue;
          }
          // Only tool results are subject to the inline delivery budget.
          const toolMedia =
            asset.toolAssetMedia || asset.source.kind === "local-file";
          let assetBytes = 0;
          const ensureFits = (encodedBytes: number) => {
            if (
              toolMedia &&
              exceedsInlineMediaBudget(
                encodedBytes,
                toolMediaBytes + assetBytes
              )
            ) {
              stage = "大小检查";
              const limit =
                encodedBytes > MAX_INLINE_MEDIA_PART_BYTES
                  ? `单项 ${MAX_INLINE_MEDIA_PART_BYTES / 1024 ** 2} MiB`
                  : `合计 ${MAX_INLINE_MEDIA_TOTAL_BYTES / 1024 ** 2} MiB`;
              throw new InlineMediaSizeError(
                `附件「${asset.name}」超出内联媒体大小限制（编码后${limit}）。请压缩或减少附件。`
              );
            }
          };
          const reserve: ReserveInlineMedia = (encodedBytes) => {
            ensureFits(encodedBytes);
            assetBytes += encodedBytes;
          };
          const deferMedia = () => {
            // 统计按元数据估算媒体 Token，保留附件供计算器使用。
            // PDF 在视觉模型下会转为图片，空消息占位文字沿用最终媒体类型。
            const deferredType =
              type === "document" &&
              asset.mimeType === "application/pdf" &&
              !context.capabilities?.document &&
              context.capabilities?.vision
                ? "image"
                : type;
            const types = deferredMedia.get(msg) || [];
            types.push(deferredType);
            deferredMedia.set(msg, types);
            context.sharedData.set("hasDeferredMedia", true);
          };
          let stage = "准备";
          let readBytes: number | undefined;
          const run: RunAttachmentStage = (name, operation) => {
            stage = name;
            return runContextOperation(context, operation);
          };
          const appendMedia = (parts: LlmMessageContent[]) => {
            encodedMediaTotal += assetBytes;
            if (toolMedia) toolMediaBytes += assetBytes;
            newContentParts.push(...parts);
            // VCP also needs the resolved positions to separate history media
            // from preset attachments in a merged message during generation.
            if (capturePreview || msg._mergedSources?.length) {
              const entries = previewParts.get(msg) ?? [];
              entries.push({ asset, parts });
              previewParts.set(msg, entries);
            }
            mediaPartCount += parts.length;
            processedCount++;
          };
          try {
            if (
              context.previewPurpose === "statistics" ||
              attachmentLimits?.has(asset.id)
            ) {
              deferMedia();
              continue;
            }

            // The Responses client reads the original from the library on demand.
            const profile = context.sharedData.get("profile");
            if (
              asset.type === "video" &&
              asset.source.kind === "asset-library" &&
              usesClientVideo(profile, context.agentConfig.modelId)
            ) {
              appendMedia([
                {
                  type: "video",
                  source: {
                    type: "video_asset",
                    assetId: asset.id,
                    mimeType: asset.mimeType,
                  },
                },
              ]);
              continue;
            }

            const rendersPdf =
              asset.mimeType === "application/pdf" &&
              !context.capabilities?.document &&
              context.capabilities?.vision;
            if (
              asset.type !== "image" &&
              !rendersPdf &&
              typeof asset.size === "number"
            )
              ensureFits(encodedMediaBytes(asset.size));

            const buffer = await run("读取", () => getAttachmentBuffer(asset));
            readBytes = buffer.byteLength;
            readBytesTotal += readBytes;

            let parts: LlmMessageContent[] = [];

            switch (asset.type) {
              case "image": {
                const images = await run("图片切片", () =>
                  processImageSlices(asset, buffer, context, (slice) =>
                    processImageAsset(asset, slice, context, reserve, run)
                  )
                );
                if (images.length) {
                  const original =
                    images.length === 1
                      ? images[0].original
                      : {
                          ...(await run("原图尺寸读取", () =>
                            getImageDimensions(buffer)
                          )),
                          size: buffer.byteLength,
                        };
                  // 替换管道副本，避免修改消息或资产库持有的附件对象。
                  msg._attachments = msg._attachments?.map((item) =>
                    item === asset
                      ? {
                          ...asset,
                          imageAnalysis: {
                            original: {
                              width: original.width,
                              height: original.height,
                              size: original.size,
                            },
                            sent: images.map((image) => image.sent),
                          },
                        }
                      : item
                  );
                }
                parts = images.map((image) => image.content);
                break;
              }
              case "document":
                parts = await run("文档处理", () =>
                  processDocumentAsset(asset, buffer, context, reserve, run)
                );
                break;
              case "audio":
              case "video": {
                const mediaType = asset.type;
                let data: ArrayBuffer | Uint8Array = buffer;
                let mime = asset.mimeType;
                if (
                  mediaType === "audio" &&
                  convertAudioToMp3 &&
                  needsMp3(profile, context.agentConfig.modelId, mime)
                ) {
                  data = await run("FFmpeg 音频转换", () =>
                    convertAudioToMp3(buffer)
                  );
                  mime = "audio/mpeg";
                }
                if (!data.byteLength) throw new Error("媒体内容为空");
                parts = await processMediaAsset(
                  mime,
                  data,
                  mediaType,
                  reserve,
                  run
                );
                break;
              }
            }

            if (!parts.length)
              throw new Error("附件处理未产生可发送的媒体内容");
            appendMedia(parts);
          } catch (error) {
            if (error instanceof InlineMediaSizeError && asset.toolAssetMedia) {
              errorCount++;
              newContentParts.push({
                type: "text",
                text: toolMediaSizeNotice(asset.name),
              });
              recordWarning(
                context,
                asset,
                "大小检查",
                `附件「${asset.name}」超出媒体大小限制，已保留工具回执。`,
                error,
                readBytes
              );
              continue;
            }
            context.signal?.throwIfAborted();
            if (error instanceof Error && error.name === "AbortError")
              throw error;
            if (attachmentLimits && error instanceof AttachmentSizeError) {
              attachmentLimits.set(asset.id, error.message);
              deferMedia();
              continue;
            }
            if (
              error instanceof ContextDependencyError &&
              !(asset.toolAssetMedia && error instanceof ContextAttachmentError)
            )
              throw error;
            if (
              !isAgentImageDelivery(asset) &&
              !asset.toolAssetMedia &&
              asset.source.kind !== "local-file"
            ) {
              throw new ContextAttachmentError(asset, stage, error, readBytes);
            }
            if (isAgentImageDelivery(asset)) {
              context.signal?.throwIfAborted();
              newContentParts.push({
                type: "text",
                text: agentImageUnavailable(asset.name),
              });
            }
            context.signal?.throwIfAborted();
            errorCount++;
            if (asset.toolAssetMedia && !isAgentImageDelivery(asset)) {
              newContentParts.push({
                type: "text",
                text:
                  "[工具附件「" +
                  asset.name +
                  "」" +
                  stage +
                  "失败，本轮未收到媒体内容。请检查原文件后重试。]",
              });
            }
            if (asset.source.kind === "local-file") {
              const reason =
                error instanceof Error ? error.message : String(error);
              newContentParts.push({
                type: "text",
                text: `本地媒体 [${asset.name}] 读取失败：${reason.slice(0, 500)}。请检查原文件路径和访问权限。`,
              });
            }
            errorHandler.handle(error as Error, {
              userMessage: `附件 [${asset.name}] 解析失败`,
              context: { ...attachmentDiagnostics(asset), stage, readBytes },
              showToUser: false,
            });
            recordWarning(
              context,
              asset,
              stage,
              `附件「${asset.name}」${stage}失败，保留已有文字和媒体回执。`,
              error,
              readBytes
            );
          }
        }

        msg.content = newContentParts;
      }

      // 在附件解析后按最终媒体类型补充占位文本，兼容已结构化内容及 PDF 转图片。
      // 沿用原配置键，保留已有用户的开关选择。
      if (context.settings.requestSettings.imageOnlyMessagePlaceholder) {
        for (const msg of context.messages) {
          if (
            msg.role === "user" &&
            Array.isArray(msg.content) &&
            (msg.content.some((part) => mediaPlaceholders.has(part.type)) ||
              deferredMedia.has(msg)) &&
            msg.content.every(
              (part) =>
                mediaPlaceholders.has(part.type) ||
                (part.type === "text" && !part.text.trim())
            )
          ) {
            const mediaParts = msg.content.filter(
              (part) => part.type !== "text"
            );
            const placeholders = new Set(
              [
                ...mediaParts.map((part) => part.type),
                ...(deferredMedia.get(msg) || []),
              ].map((type) => mediaPlaceholders.get(type))
            );
            msg.content = [
              { type: "text", text: [...placeholders].join(" ") },
              ...mediaParts,
            ];
          }
        }
      }

      // Resolve positions after the media-only placeholder and both attachment groups.
      for (const [msg, entries] of previewParts) {
        const content = msg.content;
        if (!Array.isArray(content)) continue;
        msg._attachmentPreviews = entries.map(({ asset, parts }) => ({
          id: asset.id,
          name: asset.name,
          contentIndices: parts
            .map((part) => content.indexOf(part))
            .filter((index) => index >= 0),
        }));
      }

      if (processedCount > 0 || errorCount > 0) {
        const details = {
          processedCount,
          errorCount,
          mediaPartCount,
          readBytes: readBytesTotal,
          encodedBytes: encodedMediaTotal,
        };
        logger.info("资产解析完成", details);
        context.logs.push({
          processorId: "asset-resolver",
          level: errorCount > 0 ? "warn" : "info",
          message: `解析了 ${processedCount} 个附件，失败 ${errorCount} 个。`,
          details,
        });
      }
    },
  };
  return assetResolver;
}
