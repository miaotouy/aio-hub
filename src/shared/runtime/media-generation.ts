// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SheetRecord } from "../sticker-sheet-plan";
import type { Asset } from "../../types/asset-management";

export const MEDIA_AGENT_IMAGE_RETURN_SETTING = "autoReturnImages";
export const INSPECT_ASSET_MEDIA = "inspect_media";
export const GET_ASSET_MEDIA_PATH = "get_media_path";
export function isAssetInspection(toolId: string, method: string) {
  return toolId === "aio-file-operator" && method === INSPECT_ASSET_MEDIA;
}
export function isChatMediaMethod(toolId: string, method: string) {
  return (
    isAssetInspection(toolId, method) ||
    (toolId === "aio-file-operator" && method === GET_ASSET_MEDIA_PATH)
  );
}
export function isMediaGeneration(toolId: string, method: string) {
  return (
    toolId === MEDIA_AGENT_TOOL_ID && MEDIA_GENERATION_METHODS.includes(method)
  );
}
export const MEDIA_AGENT_TOOL_ID = "media-generator:agent";
export const LEGACY_MEDIA_AGENT_TOOL_ID = "media-generator";
export const MEDIA_AGENT_KINDS = ["image", "video", "speech", "music"] as const;
export const MEDIA_GENERATE = "generate";
export const MEDIA_TASK_STATUS = "get_task_status";
export const MEDIA_CANCEL = "cancel_task";
/** Chat can receive a generated attachment on collection as well as generation. */
export function isMediaDelivery(toolId: string, method: string) {
  return (
    isMediaGeneration(toolId, method) ||
    (toolId === MEDIA_AGENT_TOOL_ID && method === MEDIA_TASK_STATUS)
  );
}
export const LEGACY_GENERATION_METHODS = MEDIA_AGENT_KINDS.map(
  (kind) => `generate_${kind}`
);
export const MEDIA_GENERATION_METHODS = [
  MEDIA_GENERATE,
  ...LEGACY_GENERATION_METHODS,
];
export function mediaTaskKind(
  method: string,
  summary?: Record<string, unknown> | null
) {
  return MEDIA_AGENT_KINDS.find((kind) =>
    method === MEDIA_GENERATE
      ? summary?.媒体类型 === MEDIA_AGENT_MODELS[kind].label
      : method === `generate_${kind}`
  );
}
export type MediaAgentKind = (typeof MEDIA_AGENT_KINDS)[number];
/** Older installations stored one binding as a string. */
export function mediaAgentModelBindings(value: unknown): string[] {
  return [
    ...new Set(
      (Array.isArray(value) ? value : [value]).filter(
        (item): item is string => typeof item === "string" && item.length > 0
      )
    ),
  ];
}
export const MEDIA_AGENT_MODELS = {
  image: { label: "图片", capability: "imageGeneration", operation: "image" },
  video: { label: "视频", capability: "videoGeneration", operation: "video" },
  speech: { label: "语音", capability: "audioGeneration", operation: "audio" },
  music: { label: "音乐", capability: "musicGeneration", operation: "music" },
} as const;
export type MediaOperation =
  (typeof MEDIA_AGENT_MODELS)[MediaAgentKind]["operation"];

export function requiresExplicitMediaMethod(toolId: string, method: string) {
  return (
    toolId === "comfyui" ||
    isChatMediaMethod(toolId, method) ||
    isMediaGeneration(toolId, method) ||
    (toolId === MEDIA_AGENT_TOOL_ID && method === MEDIA_CANCEL)
  );
}

export interface MediaAssetOutput extends SheetRecord {
  taskId: string;
  type: MediaAgentKind;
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
  /** FIFO wait, then channel dispatch through asset import. */
  timing?: { queueMs: number; executionMs: number };
}

/** URL-backed results that can be downloaded again without calling the model. */
export interface MediaAssetRetry {
  images: { url: string; mimeType?: string }[];
  videos: { url: string }[];
  audios: { url: string; format?: string }[];
  seed?: number;
  revisedPrompt?: string;
}

export class MediaAssetImportError extends Error {
  readonly code = "MEDIA_IMPORT_FAILED";

  constructor(
    message: string,
    readonly mediaAssetRetry?: MediaAssetRetry
  ) {
    super(message);
  }
}

export function isRemoteMediaUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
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
