// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.
import type { MediaGenerationOptions } from "../../types";

export const MINIMAX_MUSIC_PATHS = {
  lyricsGeneration: "/v1/lyrics_generation",
  musicGeneration: "/v1/music_generation",
  coverPreprocess: "/v1/music_cover_preprocess",
} as const;

export const MINIMAX_MUSIC_DEFAULTS = {
  timeout: 600_000,
  baseUrl: "https://api.minimaxi.com",
} as const;

export function buildMinimaxMusicUrl(baseUrl: string, path: string): string {
  const cleanBase = (baseUrl || MINIMAX_MUSIC_DEFAULTS.baseUrl).replace(
    /\/+$/,
    ""
  );
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  if (/\/v1$/i.test(cleanBase) && normalizedPath.startsWith("/v1/")) {
    return `${cleanBase}${normalizedPath.slice(3)}`;
  }

  return `${cleanBase}${normalizedPath}`;
}

export function ensureMinimaxSuccess(
  response: { base_resp?: { status_code?: number; status_msg?: string } },
  fallback: string
): void {
  const statusCode = response.base_resp?.status_code;
  if (statusCode !== undefined && statusCode !== 0) {
    throw new Error(
      `MiniMax Music API error ${statusCode}: ${
        response.base_resp?.status_msg || fallback
      }`
    );
  }
}

export function stripBase64DataUrl(input: string): string {
  const match = input.match(/^data:[^;]+;base64,(.+)$/s);
  return match ? match[1] : input;
}

export function validateCoverInput(
  options: Pick<MediaGenerationOptions, "params">
) {
  const params = options.params ?? {};
  const sources = [params.audio_url, params.audio_base64];
  if (
    sources.filter((value) => typeof value === "string" && value.trim())
      .length !== 1 ||
    sources.some(
      (value) =>
        value !== undefined && (typeof value !== "string" || !value.trim())
    )
  )
    throw Error("翻唱预处理需要一份参考音频 URL 或 Base64");
  return params.audio_url
    ? { audio_url: params.audio_url }
    : { audio_base64: stripBase64DataUrl(params.audio_base64) };
}
