// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { parseDocx } from "@/utils/docxParser";
import { DocxTranscriptionEngineCore } from "../../../backend/transcription/engines/docx";
export class DocxTranscriptionEngine extends DocxTranscriptionEngineCore {
  constructor() {
    super({
      assets: assetManagerEngine,
      sendRequest: (request) => useLlmRequest().sendRequest(request),
      getProfileById: (id) => useLlmProfiles().getProfileById(id),
      parseDocx,
    });
  }
}
