// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { LlmStreamEvent } from "@aiohub/llm-core";
import type { LlmRequestOptions } from "../types";

/** Use with part-aware decoders, which emit both ordered events and projections. */
export function dispatchMessageContentEvent(
  options: LlmRequestOptions,
  event: LlmStreamEvent
): void {
  if (event.type === "tool-call-delta")
    options.onResponseChunk?.({ toolCallDeltas: [event.delta] });
  if (options.onMessagePart) {
    if (
      event.type === "part-start" ||
      event.type === "part-delta" ||
      event.type === "part-end"
    ) {
      options.onMessagePart(event);
    }
    return;
  }
  if (event.type === "text-delta") options.onStream?.(event.delta);
  if (event.type === "reasoning-delta")
    options.onReasoningStream?.(event.delta);
}
