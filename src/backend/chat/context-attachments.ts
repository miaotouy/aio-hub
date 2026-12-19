// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  createAttachmentResolution,
  type TranscriptionReadPorts,
} from "./context-utils/attachment-resolution";
import {
  AttachmentSizeError,
  ContextDependencyError,
} from "../../shared/chat/context-errors";
import { ContextAttachmentError } from "./context-attachment-error";
import { createDocxParser } from "../../utils/docx-core";
import { createZipDocumentSplitter } from "./context-utils/zip-document-split-runtime";
import { createTextDecoder } from "../../utils/encoding-core";
import { isTextFile } from "../../utils/fileTypeMetadata";
import { isDocxAssetLike } from "../../utils/document-types";
import {
  persistedTranscriptionStatus,
  willUseTranscription,
} from "../../shared/chat/transcription-policy";
import {
  isPptxAssetLike,
  isXlsxAssetLike,
  parsePptx,
  parseXlsx,
} from "../../utils/zipDocumentParser";
import { toPipelineAttachment } from "../../shared/chat/pipeline-attachment";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { ChatSettings } from "../../shared/chat/types/settings";
import type { LlmProfile } from "../../types/llm-profiles";
import type { Asset } from "../../types/asset-management";
import type { ContextLogger } from "../../shared/chat/pipeline/ports";
export const contextUnavailable = (name: string): never => {
  throw new ContextDependencyError(name + "尚待接入后台，请在该能力接入后重试");
};
type Scope = Pick<
  Awaited<ReturnType<BackgroundContextServices["createScope"]>>,
  | "getAssetById"
  | "getAttachmentBuffer"
  | "invalidateTranscriptions"
  | "getImageDimensions"
>;
/** Read-only context composition consumes persisted transcription results, without creating tasks. */
export function createContextAttachments(
  scope: Scope,
  settings: ChatSettings,
  profiles: LlmProfile[],
  logger: ContextLogger,
  attachmentLimits?: Map<string, string>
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
    const attachment = toPipelineAttachment(asset);
    try {
      return await scope.getAttachmentBuffer(attachment);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      if (attachmentLimits && error instanceof AttachmentSizeError) throw error;
      throw new ContextAttachmentError(attachment, "读取", error);
    }
  };
  const transcription: TranscriptionReadPorts = {
    getTranscriptionStatus: persistedTranscriptionStatus,
    computeWillUseTranscription(asset, modelId, profileId, depth) {
      const model = profiles
        .find((profile) => profile.id === profileId)
        ?.models.find((model) => model.id === modelId);
      return willUseTranscription(asset, settings.transcription, model, depth);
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
        if (attachmentLimits && error instanceof AttachmentSizeError)
          throw error;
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
    attachmentLimits,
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
    async invalidateAssets(ids: Iterable<string>) {
      for (const id of ids) metadata.delete(id);
      await scope.invalidateTranscriptions();
    },
    transcription,
    read,
  };
}
