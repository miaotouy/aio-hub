// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assetManagerEngine } from "@/composables/useAssetManager";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { createModuleLogger } from "@/utils/logger";
import { AudioTranscriptionEngineCore } from "../../../backend/transcription/engines/audio";
import { rendererMediaPorts } from "./media-ports";
export class AudioTranscriptionEngine extends AudioTranscriptionEngineCore {
  constructor() {
    super({
      ...rendererMediaPorts,
      assets: assetManagerEngine,
      sendRequest: (request) => useLlmRequest().sendRequest(request),
      getProfileById: (id) => useLlmProfiles().getProfileById(id),
      getNetworkStrategy: (id) => useLlmRequest().getNetworkStrategy(id),
      logger: createModuleLogger("transcription/engines/audio"),
    });
  }
}
