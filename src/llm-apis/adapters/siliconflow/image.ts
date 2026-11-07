// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmProfile } from "../../../types/llm-profiles";
import type { MediaGenerationOptions } from "../../types";
import { desktopLlmTransport } from "../../transports/desktop";
import { resolveCustomHeaders } from "../../../views/Settings/llm-service/config/customHeadersPresets";
import { executeSiliconFlowImage } from "./image-executor";
export const callSiliconFlowImageApi = (
  profile: LlmProfile,
  options: MediaGenerationOptions
) =>
  executeSiliconFlowImage(profile, options, {
    transport: desktopLlmTransport,
    resolveCustomHeaders,
  });
