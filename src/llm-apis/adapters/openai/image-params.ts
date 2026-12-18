// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isOpenRouterProfile } from "@aiohub/llm-core";
import type { LlmProfile } from "../../../types/llm-profiles";

/** The Images adapter also dispatches several distinct gateway protocols. */
export function imageParamProtocol(
  adapterId: string,
  profile: LlmProfile,
  modelId: string
) {
  if (adapterId === "openai-responses") return "openai-responses";
  if (
    adapterId === "openai-image-generation" &&
    profile.type !== "siliconflow" &&
    profile.channelType !== "siliconflow" &&
    !isOpenRouterProfile(profile) &&
    !modelId.toLowerCase().includes("agnes-image-")
  )
    return "openai-images";
}
