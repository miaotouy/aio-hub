// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  getReadableMessageContent,
  legacyMessageParts,
  getMessageReasoning,
} from "./content";
import {
  Tokenizer,
  type TokenSourceRange,
} from "../../tools/rich-text-renderer/parser/Tokenizer";
import { transformContent } from "../content-transform";
import type { ChatMessageNode } from "./types/message";
import type { SessionReadingOptions } from "./session-reading";

/** Convert message content before export scaffolding and attachment descriptions are added. */
export function readingMessageContent(
  message: Pick<ChatMessageNode, "content" | "metadata">,
  options: SessionReadingOptions
): string {
  if (!options.convertHtmlToMarkdown)
    return getReadableMessageContent(message, options.includeReasoning);
  const parts =
    typeof message.content === "string"
      ? legacyMessageParts(message.content, getMessageReasoning(message))
      : message.content;
  let prefix = "\uE000reading";
  while (parts.some((part) => part.text.includes(prefix))) prefix += "_";
  const reasoning: Array<{ marker: string; text: string }> = [];
  const source = parts
    .map((part) => {
      if (part.type === "text") return part.text;
      if (options.includeReasoning === false || !part.text) return "";
      const marker = `${prefix}${reasoning.length}\uE001`;
      reasoning.push({ marker, text: part.text });
      return marker;
    })
    .join("");
  const ranges: TokenSourceRange[] = [];
  const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
    source,
    ranges
  );
  let converted = transformContent(source, {
    format: "markdown",
    purpose: "reading",
    includeReasoning: options.includeReasoning,
  });
  for (const entry of reasoning) {
    const offset = source.indexOf(entry.marker);
    const codeIndex = ranges.findIndex(
      (range) =>
        range.code && range.code.start <= offset && offset < range.code.end
    );
    let text = `\n\n**思考**\n\n${transformContent(entry.text, { format: "markdown", purpose: "reading" }).trim()}\n\n**正文**\n\n`;
    if (codeIndex >= 0) {
      const range = ranges[codeIndex],
        token = tokens[codeIndex];
      const delimiter =
        source
          .slice(range.start, range.code!.start)
          .match(/`{3,}|~{3,}/)?.[0] ?? "```";
      text = `\n${delimiter}${text}${delimiter}${token.type === "code_fence" ? token.language : ""}\n`;
    }
    converted = converted.replace(entry.marker, () => text);
  }
  return converted;
}
