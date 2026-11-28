// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessagePart } from "@aiohub/llm-core";
import type { LlmThinkRule } from "../../../shared/rich-text/types";
import { CustomParser } from "./CustomParser";
import type { TokenSourceRange } from "../parser/Tokenizer";
import {
  formatVcpCitationDefinition,
  hasVcpCitation,
  readVcpCitationNumber,
} from "../parser/utils/vcp-citation";

export type MarkdownRegion = MessagePart & { partIds: string[] };

function fencedFragment(
  body: string,
  code: NonNullable<TokenSourceRange["code"]>,
  start: number,
  end: number,
  closed: boolean
): string {
  let text = body.slice(start, end);
  if (code.indent) {
    const prefixes = new RegExp(`^ {0,${code.indent}}`, "gm");
    text = text.replace(prefixes, (prefix, offset: number) =>
      offset || start === code.start || body[start - 1] === "\n" ? "" : prefix
    );
  }
  // A cut may expose a delimiter that was previously in the middle of a line.
  let longest = 2;
  for (const [run] of text.matchAll(/`+|~+/g))
    if (run[0] === code.marker) longest = Math.max(longest, run.length);
  const marker = code.marker.repeat(longest + 1);
  return `${marker}${code.language}\n${text}${closed ? `\n${marker}` : ""}`;
}

/** Build display-only Markdown fragments without inserting reasoning into the body source. */
export function planOrderedMarkdown(
  parts: readonly MessagePart[],
  options: {
    llmThinkRules?: LlmThinkRule[];
    vcpFuzzyModeEnabled?: boolean;
    isStreaming?: boolean;
  } = {}
): MarkdownRegion[] {
  const regions: MarkdownRegion[] = [];
  for (const part of parts) {
    const last = regions[regions.length - 1];
    if (last?.type === "text" && part.type === "text") {
      last.text += part.text;
      last.partIds.push(part.id);
    } else {
      regions.push({ ...part, partIds: [part.id] });
    }
  }
  if (
    regions.filter((region) => region.type === "text" && region.text).length < 2
  )
    return regions;

  const body = regions
    .map((region) => (region.type === "text" ? region.text : ""))
    .join("");
  if (
    !/<|```|~~~|\[[^\]]+\]:|(?:^|\n)[ \t]*\d+\.[ \t]/.test(body) &&
    !hasVcpCitation(body)
  )
    return regions;

  const parser = new CustomParser(
    new Set(options.llmThinkRules?.map((rule) => rule.tagName)),
    options.llmThinkRules,
    false,
    options.vcpFuzzyModeEnabled
  );
  const { tokens, ranges, blocks } = parser.inspectMarkdownLayout(body);
  const references: string[] = [];
  const atomics: TokenSourceRange[] = [];
  const fences: Array<{
    range: TokenSourceRange;
    code: NonNullable<TokenSourceRange["code"]>;
    closed: boolean;
  }> = [];
  const listItems: Array<{ start: number; end: number; ordinal: number }> = [];
  for (const [index, token] of tokens.entries()) {
    const range = ranges[index];
    if (token.type === "reference_definition") {
      if (
        !options.isStreaming ||
        range.end < body.length ||
        !readVcpCitationNumber(token.label)
      )
        references.push(body.slice(range.start, range.end).trimEnd());
      atomics.push(range);
    } else if (token.type === "link_text_open" && token.vcpCitationSource) {
      const source = token.vcpCitationSource;
      if (source.closed || !options.isStreaming)
        references.push(formatVcpCitationDefinition(source));
      const end = body.indexOf("\n", range.end);
      atomics.push({ start: range.start, end: end < 0 ? body.length : end });
    } else if (token.type === "code_fence" && range.code) {
      if (token.language.toLowerCase() === "mermaid") atomics.push(range);
      else
        fences.push({
          range,
          code: range.code,
          closed: token.closed !== false,
        });
    }
  }
  for (const { from, to, node, listItems: items } of blocks) {
    const token = tokens[from];
    if (
      token.type === "html_open" ||
      token.type.startsWith("vcp_") ||
      token.type === "katex_block"
    ) {
      atomics.push({ start: ranges[from].start, end: ranges[to - 1].end });
    }
    if (node.type === "list" && node.props.ordered && items) {
      const initial = Number(node.props.start ?? 1);
      for (let index = 1; index < items.length; index++) {
        const marker = ranges[items[index].from];
        listItems.push({
          start: marker.start,
          end: marker.end,
          ordinal: initial + index,
        });
      }
    }
  }
  atomics.sort((a, b) => a.start - b.start);
  const anchors = new Map<number, number>();
  let offset = 0;
  let previous = 0;
  for (const [index, region] of regions.entries()) {
    if (region.type === "text") {
      offset += region.text.length;
      continue;
    }
    let cut = Math.max(previous, offset);
    for (const { range, code } of fences) {
      if (range.start < cut && cut <= code.start) cut = range.start;
      if (code.end <= cut && cut < range.end) cut = range.end;
    }
    for (const span of atomics) {
      if (span.start < cut && cut < span.end) cut = span.end;
    }
    cut = Math.max(previous, cut);
    anchors.set(index, cut);
    previous = cut;
  }
  // Only fences that span an anchor need new display wrappers.
  const cuts = [...anchors.values()];
  const splitFences = fences.filter(({ code }) =>
    cuts.some((cut) => code.start < cut && cut < code.end)
  );
  let start = 0;
  for (const [index, region] of regions.entries()) {
    if (region.type === "reasoning") {
      start = anchors.get(index)!;
      continue;
    }
    const end = anchors.get(index + 1) ?? body.length;
    if (end <= start) {
      region.text = "";
      continue;
    }
    const edits: Array<{ start: number; end: number; text: string }> = [];
    for (const { range, code, closed } of splitFences) {
      if (end <= range.start || start >= range.end) continue;
      const a = Math.max(code.start, start);
      const b = Math.min(code.end, end);
      if (a < b)
        edits.push({
          start: Math.max(start, range.start),
          end: Math.min(end, range.end),
          text: fencedFragment(body, code, a, b, end < range.end || closed),
        });
    }
    // Re-open a list only when the next region starts at an existing item boundary.
    const item =
      start > 0
        ? listItems.find(
            (entry) =>
              entry.start >= start &&
              entry.end <= end &&
              !body.slice(start, entry.start).trim()
          )
        : undefined;
    if (item)
      edits.push({
        start: item.start,
        end: item.end,
        text: body
          .slice(item.start, item.end)
          .replace(/\d+(?=\.)/, String(item.ordinal)),
      });
    let text = body.slice(start, end);
    for (const edit of edits.sort((a, b) => b.start - a.start))
      text =
        text.slice(0, edit.start - start) +
        edit.text +
        text.slice(edit.end - start);
    if (references.length && text.includes("["))
      text = references.join("\n") + "\n\n" + text;
    region.text = text;
  }
  return regions;
}
