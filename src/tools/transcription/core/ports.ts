// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "../../../types/asset-management";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { LlmRequestOptions, LlmResponse } from "../../../llm-apis/common";
import type { TranscriptionTask } from "../types";
import type {
  SmartOcrConfig,
  OcrEngineConfig,
  ImageBlock,
  OcrResult,
  SlicerConfig,
} from "../../smart-ocr/types";
import type {
  OcrRunOptions,
  OcrExtension,
} from "../../smart-ocr/platform/types";
import type { DocxParseResult } from "../../../utils/docx-core";
import type { FFmpegExecutionPlan } from "../../ffmpeg-tools/utils/executionPlan";
import type { PdfPageImage } from "../../../shared/pdf/rendering";

export interface TranscriptionAssets {
  getAssetBinary(path: string): Promise<ArrayBuffer>;
  getAssetBase64(path: string): Promise<string>;
  getAssetBasePath(): Promise<string>;
  getAssetById(id: string): Promise<Asset | null>;
}
export interface TranscriptionRequestPorts {
  assets: TranscriptionAssets;
  sendRequest(options: LlmRequestOptions): Promise<LlmResponse>;
  getProfileById(id: string): LlmProfile | undefined;
  getNetworkStrategy(id: string): string;
  logger: Pick<Console, "debug" | "info" | "warn" | "error">;
}
export interface TranscriptionMediaPorts extends TranscriptionRequestPorts {
  getFfmpegPath(configPath?: string): string;
  stat(path: string): Promise<{ size: number }>;
  checkFfmpeg(path: string): Promise<boolean>;
  probeMedia(
    ffmpegPath: string,
    inputPath: string
  ): Promise<{ duration?: number; hasAudio: boolean }>;
  runFfmpegPlan(
    task: TranscriptionTask,
    plan: FFmpegExecutionPlan
  ): Promise<void>;
  supportsFileUpload(): boolean;
}
export interface TranscriptionOcrPorts {
  loadSmartOcrConfig(): Promise<SmartOcrConfig>;
  getCurrentEngineConfig(config: SmartOcrConfig): OcrEngineConfig;
  createOcrRegistry(): {
    runOcr(
      blocks: ImageBlock[],
      config: OcrEngineConfig,
      options?: OcrRunOptions
    ): Promise<OcrResult[]>;
    listOcrExtensions(): OcrExtension[];
  };
}
/** Image resources are supplied by the host; the production algorithm never constructs DOM objects. */
export interface ImageTranscriptionPorts<Image>
  extends
    Omit<TranscriptionRequestPorts, "getNetworkStrategy">,
    TranscriptionOcrPorts {
  loadImage(task: TranscriptionTask): Promise<{ img: Image; dispose(): void }>;
  createOcrRegistry(): ReturnType<
    TranscriptionOcrPorts["createOcrRegistry"]
  > & {
    sliceImage(
      image: Image,
      config?: Partial<SlicerConfig>,
      imageId?: string
    ): Promise<{ blocks: ImageBlock[]; lines: unknown[] }>;
  };
  getImageDimensions(
    buffer: ArrayBuffer
  ): Promise<{ width: number; height: number; byteLength: number }>;
  resizeImage(
    buffer: ArrayBuffer,
    options: {
      maxWidth: number;
      maxHeight: number;
      format?: "jpeg" | "webp" | "png";
      quality?: number;
    }
  ): Promise<ArrayBuffer>;
}
export interface PdfTranscriptionPorts
  extends TranscriptionRequestPorts, TranscriptionOcrPorts {
  convertPdfToImages(buffer: ArrayBuffer): Promise<PdfPageImage[]>;
}
export interface DocxTranscriptionPorts extends Pick<
  TranscriptionRequestPorts,
  "assets" | "sendRequest" | "getProfileById"
> {
  parseDocx(buffer: ArrayBuffer | Uint8Array): Promise<DocxParseResult>;
}
