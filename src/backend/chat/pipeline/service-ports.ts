// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ContextLogger,
  ContextServicePorts,
} from "../../../shared/chat/pipeline/ports";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import type {
  AttachmentLike,
  PipelineAttachment,
} from "../../../shared/chat/pipeline-attachment";
import type {
  TranscriptionReadPorts,
  createAttachmentResolution,
} from "../context-utils/attachment-resolution";
import type {
  RecallRetrievalRequest,
  RecallRetrievalResponse,
} from "../../../shared/recall/types/retrieval";
import type { AsyncTaskMetadata } from "../../../shared/runtime/async-task";
import type { createMacroProcessorClass } from "../macro-engine/runtime/processor";
import type { createMacroProcessingFunctions } from "../macro-engine/runtime/processing";
export interface AsyncTaskProcessorPorts {
  logger: ContextLogger;
  resolveAsset?(id: string): Promise<PipelineAttachment | null>;
  getTasks():
    | {
        getTask(
          taskId: string
        ):
          | AsyncTaskMetadata
          | undefined
          | Promise<AsyncTaskMetadata | undefined>;
      }
    | undefined;
}
export type RecallTurn = ReadonlyMap<string, RecallRetrievalResponse>;
export interface RecallProcessorPorts {
  contextCache?: import("../context-utils/memory-turn-cache").MemoryTurnCache<RecallTurn>;
  resolvePlaceholderRetrieval(
    request: RecallRetrievalRequest
  ): Promise<RecallRetrievalResponse>;
}
export interface InjectionAssemblerPorts extends Pick<
  ReturnType<typeof createMacroProcessingFunctions>,
  "buildMacroContext" | "processMacros"
> {
  getKnownToolMethods?(): Array<{ toolId: string; method: string }>;
  sources?: import("../module-contributions").ChatModuleContribution["sources"];
  logger: ContextLogger;
  createMacroProcessor(): InstanceType<
    ReturnType<typeof createMacroProcessorClass>
  >;
  freezeDatetimeDisplay: (typeof import("../macro-engine/macros/datetime"))["freezeDatetimeDisplay"];
  resolvePresetAttachments: ReturnType<
    typeof import("../../../shared/chat/pipeline/preset-attachments").createPresetAttachmentResolver
  >;
}
type Resolution = ReturnType<typeof createAttachmentResolution>;
export interface TranscriptionProcessorPorts extends ContextServicePorts {
  getTranscriptionAsset: Resolution["getTranscriptionAsset"];
  resolveAttachmentsBatch: Resolution["resolveAttachmentsBatch"];
  splitZipDocumentIntoImageAssets(asset: AttachmentLike): Promise<{
    text: string;
    imageAssets: PipelineAttachment[];
    success: boolean;
  }>;
  isDocxAssetLike(asset: { name?: string; mimeType?: string }): boolean;
  isPptxAssetLike(asset: { name?: string; mimeType?: string }): boolean;
  isXlsxAssetLike(asset: { name?: string; mimeType?: string }): boolean;
  getTranscriptionManager(): Pick<
    TranscriptionReadPorts,
    "computeWillUseTranscription"
  > | null;
}
export interface ContextResizeOptions {
  maxWidth: number;
  maxHeight: number;
  quality?: number;
  format?: "png" | "jpeg" | "webp";
}
export interface AssetResolverPorts extends ContextServicePorts {
  attachmentLimits?: Map<string, string>;
  convertAudioToMp3?(buffer: ArrayBuffer): Promise<Uint8Array>;
  convertArrayBufferToBase64(data: ArrayBuffer | Uint8Array): Promise<string>;
  convertPdfToImages(
    buffer: ArrayBuffer | Uint8Array,
    scale?: number,
    maxPages?: number
  ): Promise<{ base64: string }[]>;
  getImageDimensions(
    buffer: ArrayBuffer
  ): Promise<{ width: number; height: number }>;
  resizeImage(
    buffer: ArrayBuffer,
    options: ContextResizeOptions
  ): Promise<ArrayBuffer>;
  getAttachmentBuffer(attachment: AttachmentLike): Promise<ArrayBuffer>;
  processImageSlices<T>(
    asset: PipelineAttachment,
    buffer: ArrayBuffer,
    context: PipelineContext,
    process: (buffer: ArrayBuffer) => Promise<T[]>
  ): Promise<T[]>;
}
