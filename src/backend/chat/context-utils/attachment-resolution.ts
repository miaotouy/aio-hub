// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  agentImageUnavailable,
  isAgentImageDelivery,
} from "../image-references";
import { formatVirtualTextAttachment } from "../../../shared/chat/virtual-attachments";
import { shouldUseFailedTranscriptionFallback } from "../../../shared/chat/transcription-retry-policy";
import {
  isPipelineAttachment,
  toPipelineAttachment,
  type AttachmentLike,
} from "../../../shared/chat/pipeline-attachment";
import type { Asset } from "../../../types/asset-management";
import type { ContextLogger } from "../../../shared/chat/pipeline/ports";
import {
  AttachmentSizeError,
  ContextDependencyError,
} from "../../../shared/chat/context-errors";
export interface ResolvedAttachment<TAttachment extends AttachmentLike> {
  type: "text" | "media";
  /** 格式化后的文本内容 (包含 [文件: xxx] 或 [转写: xxx] 包装) */
  content?: string;
  /** 纯文本内容 (不包含包装) */
  rawText?: string;
  asset: TAttachment;
  source?: "file" | "transcription";
}

/** Snapshot-backed transcription queries; task creation belongs to the send owner. */
export interface TranscriptionReadPorts {
  computeWillUseTranscription(
    asset: Asset,
    modelId: string,
    profileId: string,
    messageDepth?: number
  ): boolean;
  getTranscriptionStatus(
    asset: Asset
  ): "none" | "pending" | "processing" | "success" | "warning" | "error";
  getTranscriptionText(asset: Asset): Promise<string | null>;
}
export interface AttachmentResolutionPorts {
  attachmentLimits?: Map<string, string>;
  logger: ContextLogger;
  getAssetById(id: string): Promise<Asset | null>;
  getAttachmentBuffer(attachment: AttachmentLike): Promise<ArrayBuffer>;
  getTranscriptionManager(): TranscriptionReadPorts;
  isTextFile(fileName: string, mimeType: string): boolean;
  smartDecode(buffer: ArrayBuffer | Uint8Array): string;
  isDocxAssetLike(asset: {
    type?: string;
    mimeType?: string;
    name?: string;
  }): boolean;
  isPptxAssetLike(asset: { mimeType?: string; name?: string }): boolean;
  isXlsxAssetLike(asset: { mimeType?: string; name?: string }): boolean;
  parseDocx(buffer: ArrayBuffer): Promise<{ text: string }>;
  parsePptx(buffer: ArrayBuffer): Promise<{ text: string }>;
  parseXlsx(buffer: ArrayBuffer): Promise<{ text: string }>;
}
export function createAttachmentResolution(ports: AttachmentResolutionPorts) {
  const {
    logger,
    getAttachmentBuffer,
    isTextFile,
    smartDecode,
    isDocxAssetLike,
    isPptxAssetLike,
    isXlsxAssetLike,
    parseDocx,
    parsePptx,
    parseXlsx,
  } = ports;

  async function getTranscriptionAsset(
    attachment: AttachmentLike
  ): Promise<Asset> {
    if (!isPipelineAttachment(attachment)) {
      return attachment;
    }

    if (attachment.source.kind === "asset-library") {
      const latestAsset = await ports.getAssetById(attachment.id);
      if (latestAsset) return latestAsset;
    }

    return {
      id: attachment.id,
      type: attachment.type,
      name: attachment.name,
      mimeType: attachment.mimeType,
      path:
        attachment.source.kind === "asset-library"
          ? attachment.source.path
          : "",
      size: attachment.size ?? 0,
      sourceModule: "llm-chat-pipeline",
      createdAt: "",
      origins: [],
      importStatus: "complete",
      metadata: attachment.metadata,
      inlineData:
        attachment.source.kind === "inline"
          ? {
              base64: attachment.source.base64,
              mimeType: attachment.source.mimeType,
            }
          : undefined,
    };
  }

  /**
   * 解析附件内容
   * 尝试将附件解析为文本（读取文本文件或获取转写内容），如果无法解析为文本则返回媒体类型
   *
   * @param asset 资产对象
   * @param modelId 当前模型 ID
   * @param profileId 当前配置 ID
   * @param options 选项
   * @param options.force 强制使用转写
   * @param options.silent 静默模式，不输出警告日志（用于 Token 计算等频繁触发场景）
   * @param options.messageDepth 消息深度（用于判断是否触发强制转写）
   */
  async function resolveAttachmentContent<TAttachment extends AttachmentLike>(
    asset: TAttachment,
    modelId: string,
    profileId: string,
    options: { force?: boolean; silent?: boolean; messageDepth?: number } = {}
  ): Promise<ResolvedAttachment<TAttachment>> {
    const attachment = toPipelineAttachment(asset);
    if (attachment.source.kind === "message-text") {
      return {
        type: "text",
        rawText: attachment.source.text,
        content: formatVirtualTextAttachment({
          title: attachment.name,
          text: attachment.source.text,
        }),
        asset,
        source: "file",
      };
    }
    const transcriptionManager = ports.getTranscriptionManager();
    const transcriptionAsset = await getTranscriptionAsset(asset);

    let needsGeneratedImageText = false;
    const unavailableImage = (): ResolvedAttachment<TAttachment> => ({
      type: "text",
      content: agentImageUnavailable(attachment.name),
      rawText: "",
      asset,
      source: "transcription",
    });
    try {
      // 优先处理纯文本文件
      if (
        attachment.type === "document" &&
        isTextFile(attachment.name, attachment.mimeType)
      ) {
        try {
          const buffer = await getAttachmentBuffer(attachment);
          const textContent = smartDecode(buffer);

          // 记录日志：读取成功
          // logger.debug("读取文本附件内容", { assetId: asset.id, assetName: asset.name });

          return {
            type: "text",
            content: `\n[文件: ${attachment.name}]\n\`\`\`\n${textContent}\n\`\`\`\n`,
            rawText: textContent,
            asset,
            source: "file",
          };
        } catch (err) {
          if (err instanceof ContextDependencyError) throw err;
          logger.warn("读取文本附件失败，将尝试作为媒体附件处理", {
            assetId: attachment.id,
            error: err,
          });
          // 读取失败，继续走下面的流程（虽然下面可能也处理不了，最终会留给 asset-resolver 报错或作为媒体处理）
        }
      }
      // 处理 DOCX 文件
      if (isDocxAssetLike(attachment)) {
        try {
          const buffer = await getAttachmentBuffer(attachment);
          const parseResult = await parseDocx(buffer);
          return {
            type: "text",
            content: `\n[文件: ${attachment.name}]\n${parseResult.text}\n`,
            rawText: parseResult.text,
            asset,
            source: "file",
          };
        } catch (err) {
          if (err instanceof ContextDependencyError) throw err;
          logger.warn("解析 DOCX 附件失败，将尝试作为媒体附件处理", {
            assetId: attachment.id,
            error: err,
          });
        }
      }

      // 处理 PPTX 文件
      if (isPptxAssetLike(attachment)) {
        try {
          const buffer = await getAttachmentBuffer(attachment);
          const parseResult = await parsePptx(buffer);
          return {
            type: "text",
            content: `\n[文件: ${attachment.name}]\n${parseResult.text}\n`,
            rawText: parseResult.text,
            asset,
            source: "file",
          };
        } catch (err) {
          if (err instanceof ContextDependencyError) throw err;
          logger.warn("解析 PPTX 附件失败，将尝试作为媒体附件处理", {
            assetId: attachment.id,
            error: err,
          });
        }
      }

      // 处理 XLSX 文件
      if (isXlsxAssetLike(attachment)) {
        try {
          const buffer = await getAttachmentBuffer(attachment);
          const parseResult = await parseXlsx(buffer);
          return {
            type: "text",
            content: `\n[文件: ${attachment.name}]\n${parseResult.text}\n`,
            rawText: parseResult.text,
            asset,
            source: "file",
          };
        } catch (err) {
          if (err instanceof ContextDependencyError) throw err;
          logger.warn("解析 XLSX 附件失败，将尝试作为媒体附件处理", {
            assetId: attachment.id,
            error: err,
          });
        }
      }

      // 检查是否需要转写 (针对 Image/Audio/Video)
      // 使用 computeWillUseTranscription，它同时考虑模型能力和消息深度
      let shouldTranscribe = transcriptionManager.computeWillUseTranscription(
        transcriptionAsset,
        modelId,
        profileId,
        options.messageDepth
      );

      // 如果外部强制要求，则覆盖判断
      if (options.force) {
        shouldTranscribe = true;
      }

      needsGeneratedImageText =
        isAgentImageDelivery(attachment) && shouldTranscribe;
      if (isAgentImageDelivery(attachment) && !shouldTranscribe)
        return { type: "media", asset };

      // 尝试获取转写内容
      const transcriptionText =
        await transcriptionManager.getTranscriptionText(transcriptionAsset);

      // 决策逻辑：
      // 只有在有转写内容且确实需要转写时，才使用转写内容
      // 如果模型支持该媒体（shouldTranscribe = false），则忽略已存在的转写，优先使用原始媒体。
      if (transcriptionText && shouldTranscribe) {
        // logger.debug("应用转写内容 (模型需要或策略强制)", { assetId: asset.id, assetName: asset.name });

        return {
          type: "text",
          content: `\n[转写: ${attachment.name}]\n${transcriptionText}\n`,
          rawText: transcriptionText,
          asset,
          source: "transcription",
        };
      }

      if (needsGeneratedImageText) return unavailableImage();

      const transcriptionStatus =
        transcriptionManager.getTranscriptionStatus(transcriptionAsset);
      if (
        shouldUseFailedTranscriptionFallback(
          transcriptionStatus,
          shouldTranscribe
        )
      ) {
        logger.warn("附件转写失败且当前模型不支持原始媒体，跳过原始附件", {
          assetId: attachment.id,
          assetName: attachment.name,
        });
        return {
          type: "text",
          content: `\n[附件未发送给模型：${attachment.name}（转写失败）]\n`,
          rawText: "",
          asset,
          source: "transcription",
        };
      }

      if (shouldTranscribe && !options.silent) {
        logger.warn("需要转写但未找到转写结果 (可能失败或超时)，保留原始附件", {
          assetId: attachment.id,
          assetName: attachment.name,
        });
      }

      // 既不是文本文件，也没有转写内容（或者不需要转写） -> 视为媒体附件
      return {
        type: "media",
        asset,
      };
    } catch (error) {
      if (ports.attachmentLimits && error instanceof AttachmentSizeError) {
        ports.attachmentLimits.set(asset.id, error.message);
        return { type: "media", asset };
      }
      if (needsGeneratedImageText) return unavailableImage();
      if (error instanceof ContextDependencyError) throw error;
      logger.error("解析附件内容出错", error, { assetId: attachment.id });
      // 出错时降级为媒体附件，避免阻断流程
      return {
        type: "media",
        asset,
      };
    }
  }

  /**
   * 批量解析附件内容
   * 自动合并警告消息，避免重复输出
   */
  async function resolveAttachmentsBatch<TAttachment extends AttachmentLike>(
    assets: TAttachment[],
    modelId: string,
    profileId: string,
    options: { force?: boolean; silent?: boolean; messageDepth?: number } = {}
  ): Promise<ResolvedAttachment<TAttachment>[]> {
    const results: ResolvedAttachment<TAttachment>[] = [];
    const missingTranscriptions: TAttachment[] = [];

    for (const asset of assets) {
      const attachment = toPipelineAttachment(asset);
      // 调用单个解析函数时开启静默，由批量函数统一处理警告
      const result = await resolveAttachmentContent(asset, modelId, profileId, {
        ...options,
        silent: true,
      });
      results.push(result);

      // 检查是否发生了“需要转写但未找到”的情况
      // 这通过检查 resolveAttachmentContent 的内部逻辑：
      // 如果 shouldTranscribe 为 true 且返回的是 media 类型，说明没找到转写
      if (result.type === "media") {
        const transcriptionAsset = await getTranscriptionAsset(asset);
        const transcriptionManager = ports.getTranscriptionManager();
        const shouldTranscribe =
          options.force ||
          transcriptionManager.computeWillUseTranscription(
            transcriptionAsset,
            modelId,
            profileId,
            options.messageDepth
          );

        // 文本文档读取失败不重复警告；DOCX 这类二进制文档需要转写提示。
        if (
          shouldTranscribe &&
          (attachment.type !== "document" || isDocxAssetLike(attachment))
        ) {
          missingTranscriptions.push(asset);
        }
      }
    }

    // 统一输出警告
    if (missingTranscriptions.length > 0 && !options.silent) {
      logger.warn(
        `有 ${missingTranscriptions.length} 个附件需要转写但未找到结果，将保留原始附件`,
        {
          assets: missingTranscriptions.map((a) => ({
            id: a.id,
            name: a.name,
          })),
        }
      );
    }

    return results;
  }

  return {
    getTranscriptionAsset,
    resolveAttachmentContent,
    resolveAttachmentsBatch,
  };
}
