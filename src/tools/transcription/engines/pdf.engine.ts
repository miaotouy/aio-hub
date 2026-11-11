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
import { convertPdfToImages } from "@/utils/pdfUtils";
import { PdfTranscriptionEngineCore } from "../../../backend/transcription/engines/pdf";
export class PdfTranscriptionEngine extends PdfTranscriptionEngineCore {
  constructor() {
    super({
      assets: assetManagerEngine,
      sendRequest: (request) => useLlmRequest().sendRequest(request),
      getProfileById: (id) => useLlmProfiles().getProfileById(id),
      getNetworkStrategy: (id) => useLlmRequest().getNetworkStrategy(id),
      loadSmartOcrConfig,
      getCurrentEngineConfig,
      createOcrRegistry: () => new SmartOcrRegistry(),
      convertPdfToImages,
      logger: createModuleLogger("transcription/engines/pdf"),
    });
  }
}
