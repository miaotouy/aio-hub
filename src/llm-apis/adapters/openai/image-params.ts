// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isOpenRouterProfile } from "@aiohub/llm-core";
import type { LlmProfile } from "../../../types/llm-profiles";

/** The Images adapter also dispatches several distinct gateway protocols. */
export function supportsImageProviderParams(
  adapterId: string,
  profile: LlmProfile,
  modelId: string
) {
  return (
    adapterId === "openai-image-generation" &&
    profile.type !== "siliconflow" &&
    profile.channelType !== "siliconflow" &&
    !isOpenRouterProfile(profile) &&
    !modelId.toLowerCase().includes("agnes-image-")
  );
}
