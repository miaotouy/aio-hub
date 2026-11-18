// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export interface MessagePart {
  /** Stable within the owning message. */
  id: string;
  type: "text" | "reasoning";
  text: string;
}

/** A start index is the insertion point in the current visible part sequence. */
export type MessagePartEvent =
  | { type: "part-start"; part: MessagePart; index: number }
  | { type: "part-delta"; partId: string; delta: string }
  | { type: "part-end"; partId: string };

export function projectMessageText(
  parts: readonly MessagePart[],
  type: MessagePart["type"]
): string {
  let text = "";
  for (const part of parts) if (part.type === type) text += part.text;
  return text;
}
