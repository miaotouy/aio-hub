// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmRequestOptions } from "./types";
/** Unified model requests keep the same text/batch input contract as independent embeddings. */
export function getEmbeddingInput(
  options: Pick<LlmRequestOptions, "embeddingInput">
): string | string[] {
  const input = options.embeddingInput;
  if (
    typeof input !== "string" &&
    !(
      Array.isArray(input) &&
      input.length > 0 &&
      input.every((value) => typeof value === "string")
    )
  )
    throw new TypeError("向量输入需要文本或非空文本数组");
  return input;
}
