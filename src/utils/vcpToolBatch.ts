// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { findVcpBlockBoundary } from "./vcpBlockBoundary";

const START_PREFIX = "<<<[VCP_TOOL_BATCH_START:";
const END_PREFIX = "<<<[VCP_TOOL_BATCH_END:";
const TIMESTAMP = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2})`;
const LEGACY_START = /\[\[(AIO工具|VCP)调用结果信息汇总:/;
const LEGACY_MARKERS = String.raw`\[\[(AIO工具|VCP)调用结果信息汇总:|(AIO工具|VCP)调用结果结束\]\]|<<<\[VCP_TOOL_BATCH_START:${TIMESTAMP}\]>>>`;

export interface VcpToolBatch {
  start: number;
  contentStart: number;
  contentEnd: number;
  end: number;
  closed: boolean;
}

export interface ToolResultRegion extends VcpToolBatch {
  kind: "batch" | "aio" | "vcp";
}

/** New local results reuse the opaque batch protocol with a collision-free delimiter. */
export function wrapToolResultBatch(content: string): string {
  let time = Date.now();
  let stamp = new Date(time).toISOString();
  while (
    content.includes(`${START_PREFIX}${stamp}]>>>`) ||
    content.includes(`${END_PREFIX}${stamp}]>>>`)
  ) {
    stamp = new Date(++time).toISOString();
  }
  return `${START_PREFIX}${stamp}]>>>\n${content}\n${END_PREFIX}${stamp}]>>>`;
}

/** Old fixed delimiters can nest; an unfinished inner result owns the remaining text. */
function readLegacyResult(text: string, start: number): ToolResultRegion {
  const opening = LEGACY_START.exec(text.slice(start))!;
  const stack = [opening[1]];
  const contentStart = start + opening[0].length;
  const scanner = new RegExp(LEGACY_MARKERS, "g");
  scanner.lastIndex = contentStart;
  let marker: RegExpExecArray | null;
  while ((marker = scanner.exec(text))) {
    if (!marker[1] && !marker[2]) {
      const batch = findVcpToolBatch(text, marker.index)!;
      if (!batch.closed) break;
      scanner.lastIndex = batch.end;
      continue;
    }
    if (marker[1]) stack.push(marker[1]);
    else if (marker[2] === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length)
        return {
          start,
          contentStart,
          contentEnd: marker.index,
          end: scanner.lastIndex,
          closed: true,
          kind: opening[1] === "AIO工具" ? "aio" : "vcp",
        };
    }
  }
  return {
    start,
    contentStart,
    contentEnd: text.length,
    end: text.length,
    closed: false,
    kind: opening[1] === "AIO工具" ? "aio" : "vcp",
  };
}

/** Match the original timestamp verbatim; nested markers are payload text. */
export function findVcpToolBatch(
  text: string,
  from = 0
): VcpToolBatch | undefined {
  return findToolDataRegion(text, from, false);
}

/** Execution and display share the same boundaries for current and historical results. */
export function findToolResultRegion(
  text: string,
  from = 0
): ToolResultRegion | undefined {
  return findToolDataRegion(text, from, true);
}

function findToolDataRegion(
  text: string,
  from: number,
  legacy: boolean
): ToolResultRegion | undefined {
  if (
    text.indexOf(START_PREFIX, from) < 0 &&
    (!legacy || !LEGACY_START.test(text.slice(from)))
  )
    return;
  // Request arguments and single-line code spans own their delimiters.
  // Standalone batches retain precedence over Markdown fences, even when
  // their payload contains a closing fence.
  const scanner = new RegExp(
    String.raw`(\`+)|(<<<\[TOOL_REQUEST\]>>>)|<<<\[VCP_TOOL_BATCH_START:(${TIMESTAMP})\]>>>` +
      (legacy ? String.raw`|(\[\[(?:AIO工具|VCP)调用结果信息汇总:)` : ""),
    "g"
  );
  scanner.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = scanner.exec(text))) {
    if (match[1]) {
      const ticks = /`+/g;
      ticks.lastIndex = scanner.lastIndex;
      const newline = text.indexOf("\n", scanner.lastIndex);
      let close: RegExpExecArray | null;
      while ((close = ticks.exec(text))) {
        if (newline >= 0 && close.index >= newline) break;
        if (close[0].length === match[1].length) {
          scanner.lastIndex = ticks.lastIndex;
          break;
        }
      }
    } else if (match[2]) {
      const endMarker = "<<<[END_TOOL_REQUEST]>>>";
      const boundary = findVcpBlockBoundary(text, scanner.lastIndex, {
        endMarker,
        recoveryStartMarkers: ["<<<[TOOL_REQUEST]>>>"],
      });
      if (boundary.status === "unclosed") return;
      scanner.lastIndex =
        boundary.status === "complete"
          ? boundary.endIndex + endMarker.length
          : boundary.nextStartIndex;
    } else {
      break;
    }
  }
  if (!match) return;
  if (match[4]) return readLegacyResult(text, match.index);
  const contentStart = match.index + match[0].length;
  const endMarker = `${END_PREFIX}${match[3]}]>>>`;
  const endIndex = text.indexOf(endMarker, contentStart);
  let contentEnd = endIndex < 0 ? text.length : endIndex;
  if (endIndex < 0) {
    for (
      let length = Math.min(text.length - contentStart, endMarker.length - 1);
      length >= 4;
      length--
    ) {
      if (text.endsWith(endMarker.slice(0, length))) {
        contentEnd -= length;
        break;
      }
    }
  }
  return {
    kind: "batch",
    start: match.index,
    contentStart,
    contentEnd,
    end: endIndex < 0 ? text.length : endIndex + endMarker.length,
    closed: endIndex >= 0,
  };
}

/** Locate an outer role boundary without interpreting anything inside a batch. */
export function findVcpRoleEnd(
  text: string,
  endMarker: string,
  from: number
): number {
  let cursor = from;
  while (cursor < text.length) {
    const end = text.indexOf(endMarker, cursor);
    const batch = findToolResultRegion(text, cursor);
    if (!batch || (end >= 0 && end < batch.start)) return end;
    if (!batch.closed) return -1;
    cursor = batch.end;
  }
  return -1;
}

export interface VcpToolMessageEnvelope {
  content: string;
  closed: boolean;
  framed: boolean;
}

/** Split only outer envelopes; each batch payload remains opaque. */
export function splitVcpToolMessageEnvelopes(
  text: string,
  complete = false
): VcpToolMessageEnvelope[] {
  const open = "<<<[ROLE_DIVIDE_USER]>>>";
  const end = "<<<[END_ROLE_DIVIDE_USER]>>>";
  const split = (
    source: string,
    closed: boolean,
    allowRole: boolean
  ): VcpToolMessageEnvelope[] => {
    const envelopes: VcpToolMessageEnvelope[] = [];
    let remaining = source.trim();
    while (remaining) {
      if (allowRole && remaining.startsWith(open)) {
        const endIndex = findVcpRoleEnd(remaining, end, open.length);
        const roleClosed = endIndex >= 0;
        const inner = split(
          remaining.slice(open.length, roleClosed ? endIndex : undefined),
          roleClosed,
          false
        );
        // Legacy role-only receipts also have an explicit completion boundary.
        for (const envelope of inner) envelope.framed = true;
        if (!roleClosed) inner[inner.length - 1].closed = false;
        envelopes.push(...inner);
        remaining = roleClosed
          ? remaining.slice(endIndex + end.length).trimStart()
          : "";
        continue;
      }
      const batch = findVcpToolBatch(remaining);
      if (batch?.start === 0) {
        envelopes.push({
          content: remaining.slice(batch.contentStart, batch.contentEnd).trim(),
          closed: batch.closed,
          framed: true,
        });
        remaining = remaining.slice(batch.end).trimStart();
        continue;
      }
      envelopes.push({ content: remaining, closed, framed: false });
      break;
    }
    return envelopes.length
      ? envelopes
      : [{ content: "", closed, framed: false }];
  };
  return split(text, complete, true);
}

/** Apply presentation transforms only to text outside opaque batch ranges. */
export function transformVcpTextOutsideBatches(
  text: string,
  transform: (outside: string, offset: number) => string
): string {
  const parts: string[] = [];
  let cursor = 0;
  let batch: VcpToolBatch | undefined;
  while ((batch = findToolResultRegion(text, cursor))) {
    if (cursor < batch.start)
      parts.push(transform(text.slice(cursor, batch.start), cursor));
    parts.push(text.slice(batch.start, batch.end));
    cursor = batch.end;
  }
  if (cursor < text.length) parts.push(transform(text.slice(cursor), cursor));
  return parts.join("");
}

/** Keep offsets and line breaks stable for execution parsing. */
export function maskToolResultRegions(text: string): string {
  const parts: string[] = [];
  let cursor = 0;
  let batch: VcpToolBatch | undefined;
  while ((batch = findToolResultRegion(text, cursor))) {
    parts.push(
      text.slice(cursor, batch.start),
      text.slice(batch.start, batch.end).replace(/[^\r\n]/g, " ")
    );
    cursor = batch.end;
  }
  return parts.length ? parts.join("") + text.slice(cursor) : text;
}

/** Hold an in-flight start marker until its timestamp and terminator arrive. */
export function hideIncompleteVcpBatchStart(text: string): string {
  const start = text.lastIndexOf(START_PREFIX);
  if (
    start >= 0 &&
    /^[\dTZ:+.\-]*\]?>{0,2}$/.test(text.slice(start + START_PREFIX.length))
  ) {
    return text.slice(0, start);
  }
  for (
    let length = Math.min(text.length, START_PREFIX.length - 1);
    length >= 8;
    length--
  ) {
    if (text.endsWith(START_PREFIX.slice(0, length)))
      return text.slice(0, -length);
  }
  return text;
}
