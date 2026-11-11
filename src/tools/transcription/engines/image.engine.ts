// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmRequest } from "@/composables/useLlmRequest";
import {
  getCurrentEngineConfig,
  loadSmartOcrConfig,
} from "@/tools/smart-ocr/config/config";
import SmartOcrRegistry from "@/tools/smart-ocr/smart-ocr.registry";
import { createModuleLogger } from "@/utils/logger";
import { getImageDimensions, resizeImage } from "@/utils/imageProcessor";
import { ImageTranscriptionEngineCore } from "../../../backend/transcription/engines/image";
import type { TranscriptionTask } from "../../../shared/transcription/types";
async function loadImage(task: TranscriptionTask) {
  const buffer = await assetManagerEngine.getAssetBinary(task.path);
  const objectUrl = URL.createObjectURL(
    new Blob([buffer], { type: task.mimeType })
  );
  const img = new Image();
  const dispose = () => URL.revokeObjectURL(objectUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("图片加载失败"));
      img.src = objectUrl;
    });
    return { img, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
export class ImageTranscriptionEngine extends ImageTranscriptionEngineCore<HTMLImageElement> {
  constructor() {
    super({
      assets: assetManagerEngine,
      sendRequest: (request) => useLlmRequest().sendRequest(request),
      getProfileById: (id) => useLlmProfiles().getProfileById(id),
      loadSmartOcrConfig,
      getCurrentEngineConfig,
      createOcrRegistry: () => new SmartOcrRegistry(),
      getImageDimensions,
      resizeImage,
      loadImage,
      logger: createModuleLogger("transcription/engines/image"),
    });
  }
}
