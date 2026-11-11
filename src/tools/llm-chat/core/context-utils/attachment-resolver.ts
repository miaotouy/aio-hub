// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createAttachmentResolution } from "../../../../backend/chat/context-utils/attachment-resolution";
import { assetManagerEngine } from "../../../../composables/useAssetManager";
import { useTranscriptionManager } from "../../composables/features/useTranscriptionManager";
import { createModuleLogger } from "../../../../utils/logger";
import { isTextFile } from "../../../../utils/fileTypeDetector";
import { smartDecode } from "../../../../utils/encoding";
import { isDocxAssetLike, parseDocx } from "../../../../utils/docxParser";
import {
  isPptxAssetLike,
  isXlsxAssetLike,
  parsePptx,
  parseXlsx,
} from "../../../../utils/zipDocumentParser";
import { getAttachmentBuffer } from "./attachment-binary";
export type { ResolvedAttachment } from "../../../../backend/chat/context-utils/attachment-resolution";
export const {
  getTranscriptionAsset,
  resolveAttachmentContent,
  resolveAttachmentsBatch,
} = createAttachmentResolution({
  logger: createModuleLogger("llm-chat/attachment-resolver"),
  getAssetById: (id) => assetManagerEngine.getAssetById(id),
  getTranscriptionManager: useTranscriptionManager,
  isTextFile,
  smartDecode,
  isDocxAssetLike,
  isPptxAssetLike,
  isXlsxAssetLike,
  parseDocx,
  parsePptx,
  parseXlsx,
  getAttachmentBuffer,
});
