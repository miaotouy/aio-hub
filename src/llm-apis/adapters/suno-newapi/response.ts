// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.

import type { LlmResponse } from "../../types";
import type { SunoClipInfo } from "./types";

export function clipsToLlmResponse(
  clips: SunoClipInfo[],
  _taskId?: string
): LlmResponse {
  const titles = clips.map((c) => c.title).filter(Boolean);
  const summary =
    titles.length > 0
      ? `🎵 ${titles.join(" / ")}`
      : "Music generated successfully.";

  return {
    content: summary,
    audios: clips.map((clip) => ({
      url: clip.audio_url,
      format: "mp3",
      duration: clip.metadata?.duration,
    })),
    videos: clips
      .filter((clip) => clip.video_url)
      .map((clip) => ({
        url: clip.video_url,
        id: clip.id,
        status: "completed" as const,
        thumbnailUrl: clip.image_url,
      })),
    images: clips
      .filter((clip) => clip.image_large_url || clip.image_url)
      .map((clip) => ({
        url: clip.image_large_url || clip.image_url,
      })),
    progress: 100,
  };
}
