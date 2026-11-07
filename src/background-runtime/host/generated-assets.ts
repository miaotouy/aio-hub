// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AssetImportOptions } from "../../types/asset-management";
export const GENERATED_ASSET_MAX_BYTES = 32 * 1024 * 1024;
export interface GeneratedAssetRequest {
  base64: string;
  originalName: string;
  source: string;
}
/** Worker-only bounded byte import. Destination and provenance are fixed by the host. */
export function generatedAssetRequest(value: unknown): GeneratedAssetRequest {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("生成资产请求无效");
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => !["base64", "originalName", "source"].includes(key)
    ) ||
    typeof input.originalName !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,179}$/.test(input.originalName) ||
    input.originalName.includes("..") ||
    typeof input.source !== "string" ||
    new TextEncoder().encode(input.source).byteLength > 16384 ||
    input.source.includes("\0") ||
    typeof input.base64 !== "string" ||
    input.base64.length === 0 ||
    input.base64.length > Math.ceil(GENERATED_ASSET_MAX_BYTES / 3) * 4 ||
    input.base64.length % 4 !== 0 ||
    /[^A-Za-z0-9+/]/.test(input.base64.replace(/={1,2}$/, ""))
  )
    throw new TypeError("生成资产请求无效或数据过大");
  const padding = input.base64.endsWith("==")
    ? 2
    : input.base64.endsWith("=")
      ? 1
      : 0;
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  if (
    padding &&
    alphabet.indexOf(input.base64[input.base64.length - padding - 1]) &
      (padding === 2 ? 15 : 3)
  )
    throw new TypeError("生成资产编码无效");
  if ((input.base64.length / 4) * 3 - padding > GENERATED_ASSET_MAX_BYTES)
    throw new TypeError("生成资产数据过大");
  return {
    base64: input.base64,
    originalName: input.originalName,
    source: input.source,
  };
}
export function generatedAssetOptions(source: string): AssetImportOptions {
  return {
    generateThumbnail: true,
    enableDeduplication: true,
    sourceModule: "llm-chat",
    origin: { type: "generated", source, sourceModule: "llm-chat" },
  };
}
