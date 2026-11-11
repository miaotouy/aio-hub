// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "../../../types/asset-management";
import {
  fromAsset,
  type PipelineAttachment,
} from "../../../shared/chat/pipeline-attachment";
import type { VirtualTextAttachment } from "../../../tools/llm-chat/types/virtual-attachment";
import { formatVirtualAttachments } from "../../../shared/chat/virtual-attachments";
import { isDocxAssetLike } from "../../../utils/document-types";
import {
  isPptxAssetLike,
  isXlsxAssetLike,
} from "../../../utils/zipDocumentParser";
import type {
  createAttachmentResolution,
  TranscriptionReadPorts,
} from "./attachment-resolution";
import type { createZipDocumentSplitter } from "./zip-document-split-runtime";
export interface TokenInputPreparationPorts {
  resolveAttachmentsBatch: ReturnType<
    typeof createAttachmentResolution
  >["resolveAttachmentsBatch"];
  splitZipDocumentIntoImageAssets: ReturnType<
    typeof createZipDocumentSplitter
  >["splitZipDocumentIntoImageAssets"];
  transcription: Pick<TranscriptionReadPorts, "computeWillUseTranscription">;
}
/** The send-aligned text/Office/transcription policy shared by measurement consumers. */
export async function prepareTokenInput(
  input: {
    text: string;
    assets: Asset[];
    modelId: string;
    profileId: string;
    hasVision: boolean;
    virtualAttachments?: readonly VirtualTextAttachment[];
  },
  ports: TokenInputPreparationPorts
): Promise<{ combinedText: string; mediaAttachments: PipelineAttachment[] }> {
  let combinedText = input.text;
  const mediaAttachments: PipelineAttachment[] = [],
    remaining: Asset[] = [];
  for (const asset of input.assets) {
    if (
      input.hasVision &&
      (isDocxAssetLike(asset) ||
        isPptxAssetLike(asset) ||
        isXlsxAssetLike(asset)) &&
      !ports.transcription.computeWillUseTranscription(
        asset,
        input.modelId,
        input.profileId
      )
    ) {
      const split = await ports.splitZipDocumentIntoImageAssets(asset);
      if (split.success || split.text) {
        combinedText += `\n[文件: ${asset.name}]\n${split.text}\n`;
        mediaAttachments.push(...split.imageAssets);
        continue;
      }
    }
    remaining.push(asset);
  }
  const resolved = await ports.resolveAttachmentsBatch(
    remaining,
    input.modelId,
    input.profileId,
    { silent: true }
  );
  for (const item of resolved) {
    if (item.type === "text" && item.content) combinedText += item.content;
    else mediaAttachments.push(fromAsset(item.asset));
  }
  combinedText += formatVirtualAttachments(input.virtualAttachments);
  return { combinedText, mediaAttachments };
}
