// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { desktopLlmTransport } from "../../transports/desktop";
import { resolveCustomHeaders } from "../../../views/Settings/llm-service/config/customHeadersPresets";
import { executeOpenAiTranscription } from "./transcription-executor";
import type { LlmProfile } from "../../../types/llm-profiles";
import type { TranscriptionRequestOptions } from "../../transcription-types";

export function callOpenAiTranscriptionApi(
  profile: LlmProfile,
  options: TranscriptionRequestOptions
) {
  return executeOpenAiTranscription(profile, options, {
    transport: desktopLlmTransport,
    resolveCustomHeaders,
  });
}
