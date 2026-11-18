// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { projectMessageText, type MessagePart } from "../types/content";
import type { LlmResponse } from "../types/response";

export function responsePartProjection(
  parts: readonly MessagePart[]
): Required<Pick<LlmResponse, "parts" | "content">> &
  Pick<LlmResponse, "reasoningContent"> {
  const reasoningContent = projectMessageText(parts, "reasoning");
  return {
    parts: parts.map((part) => ({ ...part })),
    content: projectMessageText(parts, "text"),
    ...(reasoningContent ? { reasoningContent } : {}),
  };
}
