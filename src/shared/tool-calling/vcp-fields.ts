// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { restoreVcpEscapedLiterals } from "../../utils/vcpEscapedLiterals";

const STANDARD =
  /([a-zA-Z0-9_-]+):\s*「始」([\s\S]*?)「末」(?=\s*(?:,\s*(?:[a-zA-Z0-9_-]+\s*:\s*「始(?:ESCAPE|exp)?」|$)|[a-zA-Z0-9_-]+\s*:\s*「始(?:ESCAPE|exp)?」|$))/;

/** Read protocol fields verbatim; execution applies its own value normalization. */
export function readVcpFields(content: string) {
  const fields: Record<string, string> = {};
  const ranges: Array<[number, number]> = [];
  const values: Array<[number, number]> = [];
  for (const variant of ["ESCAPE", "exp"]) {
    const open = `「始${variant}」`,
      close = `「末${variant}」`;
    if (!content.includes(open) || !content.includes(close)) continue;
    const regex = new RegExp(
      `([a-zA-Z0-9_-]+):\\s*${open}([\\s\\S]*?)${close}`,
      "g"
    );
    for (const match of content.matchAll(regex)) {
      fields[match[1]] =
        variant === "ESCAPE" ? restoreVcpEscapedLiterals(match[2]) : match[2];
      ranges.push([match.index!, match.index! + match[0].length]);
      const start = match.index! + match[0].indexOf("」") + 1;
      values.push([start, start + match[2].length]);
    }
  }
  const mask = (spans: Array<[number, number]>) => {
    let masked = content;
    for (const [start, end] of spans.sort((a, b) => b[0] - a[0]))
      masked =
        masked.slice(0, start) + " ".repeat(end - start) + masked.slice(end);
    return masked;
  };
  const scan = mask(values);
  let lastEnd = 0;
  if (scan.includes("「始」") && scan.includes("「末」")) {
    for (const match of scan.matchAll(new RegExp(STANDARD.source, "g"))) {
      const raw = STANDARD.exec(content.slice(match.index));
      if (!(match[1] in fields)) fields[match[1]] = raw?.[2] ?? match[2];
      lastEnd = match.index! + match[0].length;
    }
  }
  const masked = mask(ranges);
  const remaining = masked.slice(lastEnd).trim();
  // Find the delimiter first, avoiding repeated scans of long non-matching key runs.
  let pending: { key: string; value: string } | undefined;
  for (const marker of masked
    .slice(lastEnd)
    .matchAll(/:\s*「始(?:ESCAPE|exp)?」/g)) {
    let start = lastEnd + marker.index!;
    const end = start;
    while (start > lastEnd && /[a-zA-Z0-9_-]/.test(masked[start - 1])) start--;
    if (start === end) continue;
    pending = {
      key: masked.slice(start, end),
      value: content.slice(end + marker[0].length),
    };
    break;
  }
  return { fields, pending, remaining };
}
