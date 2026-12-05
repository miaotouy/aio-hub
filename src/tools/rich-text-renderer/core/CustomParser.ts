// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ContentParser } from "./ContentParser";
import { tokenizerService } from "../parser/tokenizerService";
import type { AstNode, LlmThinkRule } from "../../../shared/rich-text/types";

/** Renderer parser with its Worker transport; synchronous consumers use ContentParser. */
export class CustomParser extends ContentParser {
  constructor(...options: ConstructorParameters<typeof ContentParser>) {
    super(...options);
    this.tokenizerService = tokenizerService;
  }
}

export function parseText(
  text: string,
  llmThinkTagNames?: Set<string>,
  llmThinkRules?: LlmThinkRule[]
): AstNode[] {
  const parser = new CustomParser(llmThinkTagNames, llmThinkRules);
  return parser.parse(text);
}
