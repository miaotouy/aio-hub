// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MediaTaskType, MediaTypeConfig } from "../types";

export const createDefaultMediaTypeConfig = (
  type: MediaTaskType = "image"
): MediaTypeConfig => ({
  modelCombo: "",
  includeContext: false,
  params: {
    size: "1024x1024",
    quality: "standard",
    style: "vivid",
    negativePrompt: "",
    seed: -1,
    steps: 20,
    cfgScale: 7.0,
    background: "opaque",
    inputFidelity: "low",
    duration: 5,
    durationSeconds: 5,
    aspectRatio: "16:9",
    resolution: "720p",
    promptEnhancement: false,
    generateAudio: false,
    watermark: false,
    cameraFixed: false,
    movementAmplitude: "auto",
    // Suno (NewAPI) 专属
    suno_mode: "simple",
    mv: "chirp-v4",
    tags: "",
    title: "",
    make_instrumental: false,
    audioConfig: {
      responseFormat: "mp3",
      speed: 1,
    },
    instructions: "",
    ...(type === "music"
      ? {
          quality: "standard",
          // MiniMax Music 专属
          minimax_music_mode: "song",
          lyrics_source: "optimizer",
          lyrics: "",
          lyrics_generation_enabled: false,
          lyrics_generation_prompt: "",
          lyrics_optimizer: true,
          is_instrumental: false,
          output_format: "url",
          audio_url: "",
          cover_workflow: "one_step",
          cover_reference_mode: "audio",
          cover_feature_id: "",
          cover_preprocess_result: null,
          audio_setting: {
            sample_rate: 44100,
            bitrate: 256000,
            format: "mp3",
          },
        }
      : {}),
    ...(type === "speech"
      ? {
          quality: "standard",
        }
      : {}),
  },
});
