// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveEffectiveImageMaxDimension } from "../../shared/chat/image-dimensions";
import { resolveNativeToolAdapter } from "../../shared/chat/native-tool-adapter";
import type { LlmProfile } from "../../types/llm-profiles";

// Some Gemini gateways accept the request but silently omit MP4/AAC audio.
// Responses accepts MP4 directly but rejects Matroska and other uncommon containers.
const transcodeFormats = new Set([
  "matroska",
  "x-matroska",
  "x-ms-asf",
  "x-ms-wma",
  "vnd.avi",
  "x-flv",
  "mp1s",
  "mp2p",
  "mp2t",
  "mp2",
  "3gpp",
  "3gpp2",
  "ac3",
  "eac3",
  "vnd.dts",
  "aiff",
  "x-aiff",
  "basic",
  "x-caf",
  "wavpack",
  "x-tta",
  "ape",
  "amr",
  "amr-wb",
]);

export function needsMp3(
  profile: LlmProfile | undefined,
  modelId: string,
  mime: string
) {
  if (!profile?.type || !profile.models) return false;
  const adapter = resolveNativeToolAdapter(profile, modelId);
  const subtype = mime
    .split(";", 1)[0]
    .trim()
    .toLowerCase()
    .replace(/^audio\//, "");
  if (adapter === "gemini-generate-content") {
    if (["mp4", "m4a", "x-m4a", "aac", "webm"].includes(subtype)) return true;
    if (
      profile.type === "new-api" &&
      ["ogg", "opus", "flac", "x-flac"].includes(subtype)
    )
      return true;
  }
  return (
    (adapter === "openai-responses" || adapter === "gemini-generate-content") &&
    transcodeFormats.has(subtype)
  );
}

export function usesClientVideo(
  profile: LlmProfile | undefined,
  modelId: string
) {
  return (
    !!profile?.type &&
    !!profile.models &&
    resolveNativeToolAdapter(profile, modelId) === "openai-responses"
  );
}

/** Count the initial input only. Requested frames and audio are billed in follow-ups. */
export function chatMediaTokenOptions(
  profile: LlmProfile | undefined,
  modelId: string,
  ...imageOptions: Parameters<typeof resolveEffectiveImageMaxDimension>
) {
  const maxImageDimension = resolveEffectiveImageMaxDimension(...imageOptions);
  if (usesClientVideo(profile, modelId))
    return { maxImageDimension, videoAsReference: true };
  return maxImageDimension === undefined ? undefined : { maxImageDimension };
}
