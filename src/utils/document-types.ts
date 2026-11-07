// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isWpsAssetLike } from "./wps";
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const DOC_MIME = "application/msword";

export function isDocxMime(mimeType?: string | null): boolean {
  return mimeType === DOCX_MIME;
}

export function isDocMime(mimeType?: string | null): boolean {
  return mimeType === DOC_MIME;
}

export function isDocxAssetLike(asset: {
  type?: string;
  mimeType?: string;
  name?: string;
}): boolean {
  return (
    isDocxMime(asset.mimeType) ||
    asset.name?.toLowerCase().endsWith(".docx") === true
  );
}

export function isWordDocumentAssetLike(asset: {
  type?: string;
  mimeType?: string;
  name?: string;
}): boolean {
  const lowerName = asset.name?.toLowerCase();
  return (
    isDocxAssetLike(asset) ||
    isWpsAssetLike(asset) ||
    isDocMime(asset.mimeType) ||
    lowerName?.endsWith(".doc") === true
  );
}
