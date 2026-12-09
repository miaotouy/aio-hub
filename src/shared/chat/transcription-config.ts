// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { normalizeTranscriptionSettings } from "../transcription/settings";
import type { TranscriptionConfig } from "../transcription/types";

export interface ChatTranscriptionOverrides {
  modelId?: string;
  additionalPrompt?: string;
  enableRepetitionDetection?: boolean;
}

/** Project saved chat settings onto the current transcription command contract. */
export function createChatTranscriptionConfig(
  saved: TranscriptionConfig,
  options?: ChatTranscriptionOverrides
): TranscriptionConfig {
  const config = normalizeTranscriptionSettings(saved);
  const modelIdentifier = options?.modelId || config.modelIdentifier;
  return {
    ...config,
    modelIdentifier,
    ...(options?.additionalPrompt !== undefined
      ? { additionalPrompt: options.additionalPrompt }
      : {}),
    enableRepetitionDetection:
      options?.enableRepetitionDetection ?? config.enableRepetitionDetection,
    image: {
      ...config.image,
      modelIdentifier:
        options?.modelId || config.image.modelIdentifier || modelIdentifier,
    },
    audio: {
      ...config.audio,
      modelIdentifier:
        options?.modelId || config.audio.modelIdentifier || modelIdentifier,
    },
    video: {
      ...config.video,
      modelIdentifier:
        options?.modelId || config.video.modelIdentifier || modelIdentifier,
    },
    document: {
      ...config.document,
      modelIdentifier:
        options?.modelId || config.document.modelIdentifier || modelIdentifier,
    },
  };
}
