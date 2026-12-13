// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmProfile } from "@/types/llm-profiles";
import { matchesModelCapabilities } from "./useSelectableLlmModels";

export const chatCapabilities = {
  embedding: false,
  rerank: false,
  decision: false,
};
export function chatModels(profiles: LlmProfile[]) {
  return profiles.flatMap((profile) =>
    profile.models
      .filter((model) => matchesModelCapabilities(model, chatCapabilities))
      .map((model) => ({ profile, model }))
  );
}
