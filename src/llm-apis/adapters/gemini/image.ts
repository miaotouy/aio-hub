// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmProfile } from "../../../types/llm-profiles";
import type { MediaGenerationOptions } from "../../types";
import { desktopLlmTransport } from "../../transports/desktop";
import { resolveCustomHeaders } from "../../../views/Settings/llm-service/config/customHeadersPresets";
import { executeGeminiImage } from "./image-executor";
export const callGeminiImageApi = (
  profile: LlmProfile,
  options: MediaGenerationOptions
) =>
  executeGeminiImage(profile, options, {
    transport: desktopLlmTransport,
    resolveCustomHeaders,
  });
