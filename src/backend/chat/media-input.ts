// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveEffectiveImageMaxDimension } from "../../shared/chat/image-dimensions";
import { resolveNativeToolAdapter } from "../../shared/chat/native-tool-adapter";
import type { LlmProfile } from "../../types/llm-profiles";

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
