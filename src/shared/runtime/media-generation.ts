// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "../../types/asset-management";

export interface MediaAssetOutput {
  taskId: string;
  type: "image" | "video" | "speech" | "music";
  downloadTimeout?: number;
  tags?: {
    author?: string;
    includePromptComment: boolean;
    includeModelInfo: boolean;
  };
}

export interface MediaAssetResult {
  assets: Asset[];
  assetIds: string[];
}

export const DEFAULT_MEDIA_ASSET_DOWNLOAD_TIMEOUT = 120_000;
export const MIN_MEDIA_ASSET_DOWNLOAD_TIMEOUT = 10_000;
export const MAX_MEDIA_ASSET_DOWNLOAD_TIMEOUT = 1_200_000;

export function normalizeMediaAssetDownloadTimeout(value: unknown): number {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return DEFAULT_MEDIA_ASSET_DOWNLOAD_TIMEOUT;
  }
  return Math.min(
    MAX_MEDIA_ASSET_DOWNLOAD_TIMEOUT,
    Math.max(
      MIN_MEDIA_ASSET_DOWNLOAD_TIMEOUT,
      Math.round(numericValue / 1000) * 1000
    )
  );
}
