// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.

import type { LlmResponse, MediaGenerationOptions } from "../../types";
import type { LlmProfile } from "../../../types/llm-profiles";
import { desktopLlmTransport } from "../../transports/desktop";
import { resolveCustomHeaders } from "../../../views/Settings/llm-service/config/customHeadersPresets";
import { executeOpenAiVideo } from "./video-executor";

export function callOpenAiVideoApi(
  profile: LlmProfile,
  options: MediaGenerationOptions
): Promise<LlmResponse> {
  return executeOpenAiVideo(profile, options, {
    transport: desktopLlmTransport,
    resolveCustomHeaders,
  });
}
