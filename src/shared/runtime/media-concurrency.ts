// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const MEDIA_SETTINGS_MODULE = "media-generator";
export const MEDIA_SETTINGS_FILE = "settings.json";
export const DEFAULT_MEDIA_CONCURRENCY = 6;
export const MAX_MEDIA_CONCURRENCY = 10;

export function normalizeMediaConcurrency(
  value: unknown,
  fallback = DEFAULT_MEDIA_CONCURRENCY
): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_MEDIA_CONCURRENCY, Math.floor(value)))
    : fallback;
}
