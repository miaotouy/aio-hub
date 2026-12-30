// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  getReadableMessageContent,
  getMessageText,
  legacyMessageParts,
  getMessageReasoning,
} from "./content";
import {
  Tokenizer,
  type TokenSourceRange,
} from "../../tools/rich-text-renderer/parser/Tokenizer";
import { displayMentionText } from "./session-mentions";
import { processContent } from "./message-steps";
import { transformContent } from "../content-transform";
import { htmlElementEnd } from "../content-transform/source";
import { formatFencedText } from "./fenced-text";
import { formatVirtualAttachments } from "./virtual-attachments";
import type { VirtualTextAttachment } from "./types/virtual-attachment";
import type { ChatMessageNode } from "./types/message";
import type {
  SessionReadingOptions,
  SessionReadingPorts,
} from "./session-reading";

/** Body-only exports use the same text for a branch and its corresponding tree path. */
export function dialogueMessage(
  node: ChatMessageNode,
  options: SessionReadingOptions,
  resolveAssets?: SessionReadingPorts["resolveAssets"]
): string {
  const meta = node.metadata;
  if (
    (node.role !== "user" && node.role !== "assistant") ||
    meta?.vcpResponse?.kind === "tool" ||
    meta?.isCompressionNode
  )
    return "";
  let body =
    node.role === "assistant"
      ? processContent(node).body
      : displayMentionText(getMessageText(node), meta?.sessionMentions);
  if (node.attachments?.length && body.includes("【file::")) {
    const ids = new Set(node.attachments.map((asset) => asset.id));
    body = body.replace(/【file::([^】]+)】/g, (marker, id) =>
      ids.has(id) ? "" : marker
    );
  }
  const content = transformContent(body, {
    format: options.readingFormat ?? "markdown",
    purpose: "reading",
    includeReasoning: false,
  });
  const rendered = (resolveAssets?.(content, meta, node.role) ?? content).trim();
  if (!rendered || !options.includeSpeaker) return rendered;
  const name =
    meta?.origin?.actorDisplayName ||
    meta?.origin?.actorName ||
    (node.role === "user"
      ? meta?.userProfileDisplayName || meta?.userProfileName || "用户"
      : meta?.agentDisplayName || meta?.agentName || "助手");
  return options.readingFormat === "text"
    ? `${name}：\n${rendered}`
    : `**${name}**\n\n${rendered}`;
}

/** Convert message content before export scaffolding and attachment descriptions are added. */
export function readingMessageContent(
  message: Pick<ChatMessageNode, "content" | "metadata"> &
    Partial<Pick<ChatMessageNode, "role">>,
  options: SessionReadingOptions,
  resolveAssets?: SessionReadingPorts["resolveAssets"]
): string {
  const content = displayMentionText(
    formatReadingContent(message, options),
    message.metadata?.sessionMentions
  );
  const body = resolveAssets?.(content, message.metadata, message.role) ?? content;
  const calls = message.metadata?.toolCallsRequested;
  // Text protocol requests already appear in the body. Native requests live in metadata.
  if (
    !calls?.length ||
    (message.metadata?.toolCallFormat !== "native" &&
      getMessageText(message).trim())
  )
    return body;
  const blocks = calls.map((call) => {
    const args = JSON.stringify(call.args, null, 2);
    return `工具调用：${call.toolName}\n${options.readingFormat === "text" ? args : formatFencedText(args)}`;
  });
  return [body, ...blocks].filter(Boolean).join("\n\n");
}

function formatReadingContent(
  message: Pick<ChatMessageNode, "content" | "metadata">,
  options: SessionReadingOptions
): string {
  const format = options.readingFormat === "text" ? "text" : "markdown";
  if (!options.convertHtmlToMarkdown && format === "markdown")
    return getReadableMessageContent(message, options.includeReasoning);
  const parts =
    typeof message.content === "string"
      ? legacyMessageParts(message.content, getMessageReasoning(message))
      : message.content;
  let prefix = "\uE000reading";
  while (parts.some((part) => part.text.includes(prefix))) prefix += "_";
  const reasoning: Array<{ marker: string; text: string; offset: number }> = [];
  let body = "";
  for (const part of parts) {
    if (part.type === "text") body += part.text;
    else if (options.includeReasoning !== false && part.text)
      reasoning.push({
        marker: `${prefix}${reasoning.length}\uE001`,
        text: part.text,
        offset: body.length,
      });
  }
  if (!reasoning.length)
    return transformContent(body, {
      format,
      purpose: "reading",
      includeReasoning: options.includeReasoning,
    });
  const ranges: TokenSourceRange[] = [];
  const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
    body,
    ranges
  );
  // Links, preformatted HTML and protocol/formula tokens must remain whole.
  // Ordinary HTML body text can keep its original reasoning position.
  const atomics: TokenSourceRange[] = [];
  const links: number[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.type === "html_open") {
      atomics.push(ranges[i]);
      if (
        [
          "a",
          "pre",
          "code",
          "table",
          "script",
          "style",
          "template",
          "head",
        ].includes(token.tagName)
      )
        atomics.push({
          start: ranges[i].start,
          end: ranges[htmlElementEnd(tokens, i)].end,
        });
    } else if (token.type === "link_text_open") links.push(i);
    else if (token.type === "link_text_close") {
      const open = links.pop();
      if (open !== undefined) {
        let end =
          tokens[i + 1]?.type === "link_url_open"
            ? tokens.findIndex(
                (next, j) => j > i + 1 && next.type === "link_url_close"
              )
            : i;
        if (tokens[i + 1]?.type === "link_text_open") {
          const referenceEnd = tokens.findIndex(
            (next, j) => j > i + 1 && next.type === "link_text_close"
          );
          if (referenceEnd >= 0) end = referenceEnd;
        }
        atomics.push({
          start:
            ranges[tokens[open - 1]?.type === "image_marker" ? open - 1 : open]
              .start,
          end: ranges[end < 0 ? i : end].end,
        });
      }
    } else if (
      token.type !== "text" &&
      token.type !== "newline" &&
      token.type !== "code_fence"
    )
      atomics.push(ranges[i]);
  }
  atomics.sort((a, b) => a.start - b.start || b.end - a.end);
  let previous = 0;
  for (const entry of reasoning) {
    let cut = Math.max(previous, entry.offset);
    for (const range of ranges) {
      if (!range.code) continue;
      if (range.start < cut && cut <= range.code.start) cut = range.start;
      if (range.code.end <= cut && cut < range.end) cut = range.end;
    }
    for (const span of atomics)
      if (span.start < cut && cut < span.end) cut = span.end;
    entry.offset = previous = Math.max(previous, cut);
  }
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const placed = new Set<string>();
  for (const [i, range] of ranges.entries()) {
    const code = range.code;
    if (!code) continue;
    const inside = reasoning.filter(
      (entry) => code.start < entry.offset && entry.offset < code.end
    );
    if (!inside.length) continue;
    const fenced = (start: number, end: number) => {
      let text = body.slice(start, end);
      if (code.indent)
        text = text.replace(
          new RegExp(`^ {0,${code.indent}}`, "gm"),
          (indent, offset: number) =>
            offset || start === code.start || body[start - 1] === "\n"
              ? ""
              : indent
        );
      return formatFencedText(text).replace("\n", `${code.language}\n`);
    };
    let start = code.start,
      text = "";
    for (const entry of inside) {
      if (entry.offset > start) text += fenced(start, entry.offset) + "\n\n";
      text += entry.marker + "\n\n";
      start = entry.offset;
      placed.add(entry.marker);
    }
    if (start < code.end) text += fenced(start, code.end);
    edits.push({ start: ranges[i].start, end: range.end, text });
  }
  for (const entry of reasoning) {
    if (placed.has(entry.marker)) continue;
    const atFence = ranges.some(
      (range) =>
        range.code &&
        (entry.offset === range.start || entry.offset === range.end)
    );
    edits.push({
      start: entry.offset,
      end: entry.offset,
      text: atFence ? `\n\n${entry.marker}\n\n` : entry.marker,
    });
  }
  // Apply from the right; reverse equal-position inserts to retain reasoning order.
  let source = body;
  for (const edit of edits
    .map((edit, order) => ({ ...edit, order }))
    .sort((a, b) => b.start - a.start || b.end - a.end || b.order - a.order))
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  let converted = transformContent(source, {
    format,
    purpose: "reading",
    includeReasoning: options.includeReasoning,
  });
  for (const entry of reasoning) {
    const title = (value: string) =>
      format === "markdown" ? `**${value}**` : value;
    const text = `\n\n${title("思考")}\n\n${transformContent(entry.text, { format, purpose: "reading" }).trim()}\n\n${title("正文")}\n\n`;
    const offset = converted.indexOf(entry.marker);
    if (offset >= 0)
      converted =
        converted.slice(0, offset).replace(/\n+$/, "") +
        text +
        converted.slice(offset + entry.marker.length).replace(/^\n+/, "");
  }
  return converted;
}

/** Virtual attachments are known plain text; keep their contents and names literal. */
export function readingVirtualAttachments(
  attachments: readonly VirtualTextAttachment[] | undefined,
  options: SessionReadingOptions
): string {
  if (options.readingFormat !== "text")
    return formatVirtualAttachments(attachments);
  return (attachments ?? [])
    .map(
      (attachment) => `\n[文本附件: ${attachment.title}]\n${attachment.text}\n`
    )
    .join("");
}
