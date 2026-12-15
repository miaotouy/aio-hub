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

export const ODT_MIME = "application/vnd.oasis.opendocument.text";
export const OTT_MIME = "application/vnd.oasis.opendocument.text-template";
export const FODT_MIME = "application/vnd.oasis.opendocument.text-flat-xml";

export function isOpenDocumentTextMime(mime?: string | null): boolean {
  return mime === ODT_MIME || mime === OTT_MIME || mime === FODT_MIME;
}

export function inferOpenDocumentTextMime(hint?: string | null): string | null {
  const value = hint?.trim().toLowerCase();
  if (isOpenDocumentTextMime(value)) return value!;
  const extension = value?.split(/[\\/]/).pop()?.split(".").pop();
  switch (extension) {
    case "odt":
      return ODT_MIME;
    case "ott":
      return OTT_MIME;
    case "fodt":
      return FODT_MIME;
    default:
      return null;
  }
}

export function isOpenDocumentTextAssetLike(asset: {
  mimeType?: string;
  name?: string;
}): boolean {
  return (
    isOpenDocumentTextMime(asset.mimeType) ||
    !!inferOpenDocumentTextMime(asset.name)
  );
}
