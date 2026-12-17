// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { buildRichTextRendererSettings } from "../../tools/llm-chat/utils/richTextRendererSettings";
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "../rich-text/types";
import { ContentParser } from "../../tools/rich-text-renderer/core/ContentParser";
import { htmlElementEnd } from "../content-transform/source";

export type PreviewArtifactMode = "message" | "interactive" | "svg";

/** The exact source used for preview, with its resolved display mode. */
export interface PreviewArtifact {
  path: string;
  mode: PreviewArtifactMode;
  source: string;
  /** Message CSS references these immutable images through scoped custom properties. */
  cssImages?: string[];
}

export interface PreviewEmbed {
  path: string;
  /** Half-open JS string offsets of the marker line, excluding its line ending. */
  start: number;
  end: number;
}

/** Parse the assistant text projection only. Paths are opaque receipt keys, never file requests. */
export function parsePreviewEmbeds(text: string): PreviewEmbed[] {
  if (!text.includes("【embed::workspace:")) return [];
  const candidates = [
    ...text.matchAll(/^ {0,3}【embed::workspace:([^【】\r\n]+)】[ \t]*$/gm),
  ];
  if (!candidates.length) return [];

  // Use the same synchronous block and source ranges as chat. A marker may be
  // surrounded by prose without blank lines, but must start in a plain text token.
  const { tokens, ranges, blocks } = new ContentParser().inspectMarkdownLayout(
    text
  );
  const result: PreviewEmbed[] = [];
  let next = 0;
  let skipThrough = -1;
  for (const { from, to, node } of blocks) {
    if (node.type !== "paragraph") continue;
    for (let i = Math.max(from, skipThrough + 1); i < to; i++) {
      if (tokens[i].type === "html_open") {
        skipThrough = htmlElementEnd(tokens, i);
        i = skipThrough;
        continue;
      }
      if (tokens[i].type !== "text") continue;
      const { start, end } = ranges[i];
      while (next < candidates.length) {
        const match = candidates[next];
        const marker = match.index + match[0].indexOf("【");
        if (marker >= end) break;
        next++;
        if (marker >= start && match[1].trim()) {
          result.push({
            path: match[1],
            start: match.index,
            end: match.index + match[0].length,
          });
        }
      }
      if (next === candidates.length) return result;
    }
  }
  return result;
}

/** Serializable display snapshot. Theme CSS variables travel with the host job. */
export interface PreviewEnvironment {
  width: number;
  dark: boolean;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  renderer: ReturnType<typeof buildRichTextRendererSettings>;
  styleOptions?: RichTextRendererStyleOptions;
  llmThinkRules?: LlmThinkRule[];
}
