// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import { createPluginOcrClient } from "@/shared/runtime/plugin-ocr-client";
import type { ImageBlock } from "../types";
import type { OcrImageInput } from "../../../shared/ocr/platform";
import type {
  PluginOcrEngineConfig,
  OcrResult,
} from "../../../shared/ocr/types";
import { imageBlockToOcrImage } from "../../../shared/ocr/image-input";
const client = createPluginOcrClient(backendToolsClient);
/** The window supplies inputs and observes the shared task; Bun owns execution and cleanup. */
export function usePluginOcrEngine() {
  const recognizeImages = (
    images: OcrImageInput[],
    config: PluginOcrEngineConfig,
    onProgress?: (results: OcrResult[]) => void,
    signal?: AbortSignal
  ) => client.recognize(images, config, { onProgress, signal });
  return {
    ensureReady: async (config: PluginOcrEngineConfig) => {
      await client.check(config);
    },
    recognizeImages,
    recognizeBatch: (
      blocks: ImageBlock[],
      config: PluginOcrEngineConfig,
      onProgress?: (results: OcrResult[]) => void,
      signal?: AbortSignal
    ) =>
      recognizeImages(
        blocks.map(imageBlockToOcrImage),
        config,
        onProgress,
        signal
      ),
  };
}
