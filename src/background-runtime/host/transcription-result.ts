// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "../../types/asset-management";
export interface TranscriptionResultReference {
  assetId: string;
  path: string;
  provider: string;
  updatedAt: string;
  warning?: string;
}
export function transcriptionResultPath(
  asset: Pick<Asset, "id" | "path">
): string {
  const parts = asset.path.replace(/\\/g, "/").split("/");
  if (
    parts.length < 3 ||
    ![parts[0], parts[1], asset.id].every((value) =>
      /^[a-zA-Z0-9_-]{1,256}$/.test(value)
    )
  )
    throw new Error("资产转写路径无效");
  return `derived/${parts[0]}/${parts[1]}/${asset.id}/transcription.md`;
}
/** Narrow Worker-only publication. The host compares this reference with the current asset. */
export function transcriptionResultReference(
  value: unknown
): TranscriptionResultReference {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("转写结果引用无效");
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) =>
        !["assetId", "path", "provider", "updatedAt", "warning"].includes(key)
    ) ||
    typeof input.assetId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,256}$/.test(input.assetId) ||
    typeof input.path !== "string" ||
    !/^derived\/[a-zA-Z0-9_-]{1,256}\/[a-zA-Z0-9_-]{1,256}\/[a-zA-Z0-9_-]{1,256}\/transcription\.md$/.test(
      input.path
    ) ||
    input.path.split("/")[3] !== input.assetId ||
    typeof input.provider !== "string" ||
    !input.provider ||
    new TextEncoder().encode(input.provider).byteLength > 1024 ||
    input.provider.includes("\0") ||
    typeof input.updatedAt !== "string" ||
    input.updatedAt.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      input.updatedAt
    ) ||
    !Number.isFinite(Date.parse(input.updatedAt)) ||
    (input.warning !== undefined &&
      (typeof input.warning !== "string" ||
        new TextEncoder().encode(input.warning).byteLength > 4096 ||
        input.warning.includes("\0")))
  )
    throw new TypeError("转写结果引用无效");
  return {
    assetId: input.assetId,
    path: input.path,
    provider: input.provider,
    updatedAt: input.updatedAt,
    ...(input.warning === undefined
      ? {}
      : { warning: input.warning as string }),
  };
}

export interface TranscriptionFailureReference {
  assetId: string;
  updatedAt: string;
  error: string;
}
export type TranscriptionPublication =
  TranscriptionResultReference | TranscriptionFailureReference;
/** Terminal failure shares the fixed asset key, with no caller-selected result path. */
export function transcriptionPublication(
  value: unknown
): TranscriptionPublication {
  if (!value || typeof value !== "object" || !("error" in value))
    return transcriptionResultReference(value);
  const input = value as Record<string, unknown>;
  if (
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !["assetId", "updatedAt", "error"].includes(key)
    ) ||
    typeof input.assetId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,256}$/.test(input.assetId) ||
    typeof input.error !== "string" ||
    !input.error.trim() ||
    new TextEncoder().encode(input.error).byteLength > 4096 ||
    input.error.includes("\0") ||
    typeof input.updatedAt !== "string" ||
    input.updatedAt.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      input.updatedAt
    ) ||
    !Number.isFinite(Date.parse(input.updatedAt))
  )
    throw new TypeError("转写失败引用无效");
  return {
    assetId: input.assetId,
    error: input.error,
    updatedAt: input.updatedAt,
  };
}
