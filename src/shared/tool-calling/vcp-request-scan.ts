// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  Tokenizer,
  type TokenSourceRange,
} from "../../tools/rich-text-renderer/parser/Tokenizer";

/** Execution and process folding use the renderer's strict, side-effect-free boundaries. */
export function scanVcpToolRequests(text: string) {
  if (!text.includes("<<<[TOOL_REQUEST]>>>")) return [];
  const ranges: TokenSourceRange[] = [];
  const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
    text,
    ranges
  );
  return tokens.flatMap((token, index) =>
    token.type === "vcp_tool" && !token.isResult && !token.fenceError
      ? [
          {
            raw: token.raw,
            closed: token.closed,
            toolName: token.tool_name.trim(),
            ...ranges[index],
          },
        ]
      : []
  );
}
