// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  Tokenizer,
  type TokenSourceRange,
} from "../../tools/rich-text-renderer/parser/Tokenizer";

/** Execution and process folding use the renderer's strict, side-effect-free boundaries. */
export function scanVcpToolRequests(text: string) {
  if (!text.includes("<<<[TOOL_REQUEST]>>>")) return [];
  return scanVcpBlocks(text).requests;
}

export function scanVcpBlocks(text: string) {
  const ranges: TokenSourceRange[] = [];
  const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
    text,
    ranges
  );
  const requests = tokens.flatMap((token, index) =>
    token.type === "vcp_tool" && !token.isResult && !token.fenceError
      ? [
          {
            token,
            raw: token.raw,
            closed: token.closed,
            toolName: token.tool_name.trim(),
            ...ranges[index],
          },
        ]
      : []
  );
  return {
    requests,
    legacyDiary: tokens.some((token) => token.type === "vcp_daily_note"),
  };
}
