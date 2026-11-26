// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmResponseChunk } from "@aiohub/llm-core";
export interface ChannelResponseFrame {
  firstSequence: number;
  lastSequence: number;
  chunk: LlmResponseChunk;
}
/** Compact provider response boundaries for reconnect; incremental strings avoid retaining every token event. */
export function appendResponseFrame(
  frames: readonly ChannelResponseFrame[],
  chunk: LlmResponseChunk,
  sequence: number
): ChannelResponseFrame[] {
  const incoming = Object.fromEntries(
    Object.entries(chunk).filter(([, value]) => value !== undefined)
  );
  const previous = frames[frames.length - 1];
  const same =
    previous &&
    !previous.chunk.toolCallDeltas?.length &&
    !chunk.toolCallDeltas?.length &&
    (!chunk.responseId ||
      !previous.chunk.responseId ||
      chunk.responseId === previous.chunk.responseId) &&
    !(previous.chunk.finishReason && (chunk.content || chunk.reasoningContent));
  const frame: ChannelResponseFrame = {
    firstSequence: same ? previous.firstSequence : sequence,
    lastSequence: sequence,
    chunk: {
      ...(same ? previous.chunk : {}),
      ...incoming,
      content:
        (same ? (previous.chunk.content ?? "") : "") + (chunk.content ?? ""),
      reasoningContent:
        (same ? (previous.chunk.reasoningContent ?? "") : "") +
        (chunk.reasoningContent ?? ""),
    },
  };
  return same ? [...frames.slice(0, -1), frame] : [...frames, frame];
}
