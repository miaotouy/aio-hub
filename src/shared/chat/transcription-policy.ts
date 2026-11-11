// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDocxAssetLike } from "../../utils/document-types";
import type { Asset } from "../../types/asset-management";
import type { LlmModelInfo } from "../../types/llm-profiles";
import type { ChatSettings, ChatTranscriptionConfig } from "../../tools/llm-chat/types/settings";
export function supportsTranscription(asset: Asset): boolean {
  return (
    ["image", "audio", "video"].includes(asset.type) ||
    (asset.type === "document" &&
      (asset.mimeType === "application/pdf" || isDocxAssetLike(asset)))
  );
}
export function persistedTranscriptionStatus(asset: Asset) {
  const result = asset.metadata?.derived?.transcription;
  return result?.error
    ? "error"
    : result?.warning
      ? "warning"
      : result?.path
        ? "success"
        : "none";
}
export function needsTranscription(
  asset: Asset,
  config: ChatTranscriptionConfig,
  model?: LlmModelInfo
): boolean {
  if (!config.enabled || !supportsTranscription(asset)) return false;
  if (config.strategy === "always" || !model) return true;
  const cap = model.capabilities ?? {};
  return asset.type === "image" || isDocxAssetLike(asset)
    ? !cap.vision
    : asset.type === "audio"
      ? !cap.audio
      : asset.type === "video"
        ? !cap.video
        : !cap.document;
}
export function willUseTranscription(
  asset: Asset,
  config: ChatTranscriptionConfig,
  model?: LlmModelInfo,
  depth?: number,
  status:
    | "none"
    | "pending"
    | "processing"
    | "success"
    | "warning"
    | "error" = persistedTranscriptionStatus(asset)
): boolean {
  if (!config.enabled) return false;
  if (
    status === "success" &&
    (config.smartPrioritizeTranscription || config.strategy === "always")
  )
    return true;
  if (!supportsTranscription(asset)) return false;
  if (
    config.strategy === "smart" &&
    depth !== undefined &&
    config.forceTranscriptionAfter > 0 &&
    depth >= config.forceTranscriptionAfter
  )
    return true;
  return needsTranscription(asset, config, model);
}
export function transcriptionModelIdentifier(
  asset: Asset,
  settings: ChatSettings,
  current?: { profileId: string; modelId: string } | null
): string {
  const config = settings.transcription;
  const typed =
    asset.type === "image"
      ? config.image
      : asset.type === "audio"
        ? config.audio
        : asset.type === "video"
          ? config.video
          : asset.type === "document"
            ? config.document
            : undefined;
  return (
    typed?.modelIdentifier ||
    config.modelIdentifier ||
    settings.modelPreferences.defaultModel ||
    (current ? `${current.profileId}:${current.modelId}` : "")
  );
}
