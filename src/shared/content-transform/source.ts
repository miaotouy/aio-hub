// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Token } from "../../tools/rich-text-renderer/parser/types";

/** Inclusive token end of an HTML element, including unfinished fragments. */
export function htmlElementEnd(
  tokens: readonly Token[],
  start: number
): number {
  const open = tokens[start];
  if (open.type !== "html_open" || open.selfClosing) return start;
  let depth = 1;
  for (let i = start + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (
      token.type === "html_open" &&
      token.tagName === open.tagName &&
      !token.selfClosing
    )
      depth++;
    if (
      token.type === "html_close" &&
      token.tagName === open.tagName &&
      --depth === 0
    )
      return i;
  }
  return tokens.length - 1;
}
