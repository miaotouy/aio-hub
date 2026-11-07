// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  createAttachmentResolution,
  type TranscriptionReadPorts,
} from "../../tools/llm-chat/core/context-utils/attachment-resolution";
import { ContextDependencyError } from "../../tools/llm-chat/core/pipeline/errors";
import { createDocxParser } from "../../utils/docx-core";
import { createZipDocumentSplitter } from "../../tools/llm-chat/core/context-utils/zip-document-split-runtime";
import { createTextDecoder } from "../../utils/encoding-core";
import { isTextFile } from "../../utils/fileTypeMetadata";
import { isDocxAssetLike } from "../../utils/document-types";
import {
  isPptxAssetLike,
  isXlsxAssetLike,
  parsePptx,
  parseXlsx,
} from "../../utils/zipDocumentParser";
import { toPipelineAttachment } from "../../tools/llm-chat/types/pipeline-attachment";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { ChatSettings } from "../../tools/llm-chat/types/settings";
import type { LlmProfile } from "../../types/llm-profiles";
import type { Asset } from "../../types/asset-management";
import type { ContextLogger } from "../../tools/llm-chat/core/pipeline/ports";
export const contextUnavailable = (name: string): never => {
  throw new ContextDependencyError(name + "尚待接入后台，请在该能力接入后重试");
};
type Scope = Awaited<ReturnType<BackgroundContextServices["createScope"]>>;
/** Read-only context composition consumes persisted transcription results, without creating tasks. */
export function createContextAttachments(
  scope: Scope,
  settings: ChatSettings,
  profiles: LlmProfile[],
  logger: ContextLogger
) {
  const smartDecode = createTextDecoder(logger).smartDecode;
  const metadata = new Map<string, Promise<Asset | null>>();
  const getAssetById = (id: string) => {
    let value = metadata.get(id);
    if (!value) {
      value = scope.getAssetById(id).catch((error) => {
        throw new ContextDependencyError(
          "资产信息读取失败，请检查资产库后重试",
          { cause: error }
        );
      });
      metadata.set(id, value);
    }
    return value;
  };
  const read = async (asset: Parameters<typeof toPipelineAttachment>[0]) => {
    try {
      return await scope.getAttachmentBuffer(toPipelineAttachment(asset));
    } catch (error) {
      throw new ContextDependencyError(
        "附件无法读取，请检查资产库或文件访问权限",
        { cause: error }
      );
    }
  };
  const getTranscriptionStatus: TranscriptionReadPorts["getTranscriptionStatus"] =
    (asset) => {
      const result = asset.metadata?.derived?.transcription;
      return result?.error
        ? "error"
        : result?.warning
          ? "warning"
          : result?.path
            ? "success"
            : "none";
    };
  const transcription: TranscriptionReadPorts = {
    getTranscriptionStatus,
    computeWillUseTranscription(asset, modelId, profileId, depth) {
      const config = settings.transcription;
      if (!config.enabled) return false;
      if (
        getTranscriptionStatus(asset) === "success" &&
        (config.smartPrioritizeTranscription || config.strategy === "always")
      )
        return true;
      if (
        !["image", "audio", "video"].includes(asset.type) &&
        !(
          asset.type === "document" &&
          (asset.mimeType === "application/pdf" || isDocxAssetLike(asset))
        )
      )
        return false;
      if (
        config.strategy === "always" ||
        (config.strategy === "smart" &&
          depth !== undefined &&
          config.forceTranscriptionAfter > 0 &&
          depth >= config.forceTranscriptionAfter)
      )
        return true;
      const model = profiles
        .find((profile) => profile.id === profileId)
        ?.models.find((model) => model.id === modelId);
      if (!model) return true;
      const cap = model.capabilities ?? {};
      return asset.type === "image" || isDocxAssetLike(asset)
        ? !cap.vision
        : asset.type === "audio"
          ? !cap.audio
          : asset.type === "video"
            ? !cap.video
            : !cap.document;
    },
    async getTranscriptionText(asset) {
      const path = asset.metadata?.derived?.transcription?.path;
      if (!path) return null;
      try {
        return smartDecode(
          await scope.getAttachmentBuffer({
            id: "transcription:" + asset.id,
            name: asset.name + ".txt",
            type: "document",
            mimeType: "text/plain",
            source: { kind: "asset-library", path },
          })
        );
      } catch (error) {
        throw new ContextDependencyError(
          "已保存的附件转写无法读取，请在资产库检查转写结果",
          { cause: error }
        );
      }
    },
  };
  const office = {
    isDocxAssetLike,
    isPptxAssetLike,
    isXlsxAssetLike,
    parsePptx,
    parseXlsx,
    parseDocx: createDocxParser({
      input: (buffer) => ({ buffer: Buffer.from(buffer) }),
      sanitizeHtml: () => "",
    }),
  };
  const resolver = createAttachmentResolution({
    logger,
    getAssetById,
    getAttachmentBuffer: read,
    smartDecode,
    isTextFile,
    getTranscriptionManager: () => transcription,
    ...office,
  });
  const split = createZipDocumentSplitter({
    logger,
    errorHandler: {
      handle(error) {
        logger.warn("Office 插图拆分失败", error);
      },
    },
    getAttachmentBuffer: read,
    getImageDimensions: scope.getImageDimensions,
    parseDocx: office.parseDocx,
  });
  return {
    ...resolver,
    ...office,
    ...split,
    getAssetById,
    transcription,
    read,
  };
}
