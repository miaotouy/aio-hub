// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {
  findVcpBlockBoundary,
  type FindVcpBlockBoundaryOptions,
  type VcpBlockBoundary,
} from "../../../utils/vcpBlockBoundary";

const ESCAPE_FENCE_START = "「始ESCAPE」";
const ESCAPE_FENCE_END = "「末ESCAPE」";
const STANDARD_FENCE_START = "「始」";
const STANDARD_FENCE_END = "「末」";
const EXP_FENCE_START = "「始exp」";
const EXP_FENCE_END = "「末exp」";
const FIELD_KEY_RE = /^[a-zA-Z0-9_-]+/;

export interface VcpFenceRecovery {
  kind: "escape-closed-by-standard-end";
  malformedStartIndex: number;
  malformedEndIndex: number;
  message: string;
}

export type RenderableVcpBlockBoundary =
  | VcpBlockBoundary
  | { status: "complete"; endIndex: number; recovery: VcpFenceRecovery }
  | {
      status: "recovered";
      endIndex: number;
      nextIndex: number;
      message: string;
    };

function skipWhitespace(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length && /\s/.test(text[cursor])) {
    cursor += 1;
  }
  return cursor;
}

/**
 * 校验错误闭合候选之后是否只剩完整 VCP 字段。
 *
 * 该校验是显示侧启发式恢复的关键后续验证：正文里孤立出现的 `「末」`
 * 不足以触发修复，只有它能让剩余内容完整收敛到外层工具块结束标记时才接受。
 */
function isCompleteFieldSuffix(suffix: string): boolean {
  let cursor = skipWhitespace(suffix, 0);

  if (suffix[cursor] === ",") {
    cursor = skipWhitespace(suffix, cursor + 1);
  }

  while (cursor < suffix.length) {
    const keyMatch = FIELD_KEY_RE.exec(suffix.slice(cursor));
    if (!keyMatch) return false;

    cursor += keyMatch[0].length;
    cursor = skipWhitespace(suffix, cursor);
    if (suffix[cursor] !== ":") return false;

    cursor = skipWhitespace(suffix, cursor + 1);

    let endMarker: string;
    if (suffix.startsWith(ESCAPE_FENCE_START, cursor)) {
      cursor += ESCAPE_FENCE_START.length;
      endMarker = ESCAPE_FENCE_END;
    } else if (suffix.startsWith(EXP_FENCE_START, cursor)) {
      cursor += EXP_FENCE_START.length;
      endMarker = EXP_FENCE_END;
    } else if (suffix.startsWith(STANDARD_FENCE_START, cursor)) {
      cursor += STANDARD_FENCE_START.length;
      endMarker = STANDARD_FENCE_END;
    } else {
      return false;
    }

    const endIndex = suffix.indexOf(endMarker, cursor);
    if (endIndex === -1) return false;

    cursor = skipWhitespace(suffix, endIndex + endMarker.length);
    if (suffix[cursor] === ",") {
      cursor = skipWhitespace(suffix, cursor + 1);
    }
  }

  return true;
}

/**
 * 参数完整后才尝试划定坏请求的显示范围。参数值中的 HTML 与协议示例由
 * 对应的参数围栏整体跳过；尚未收完的参数和结束标记继续等待流式内容。
 */
function recoverRequestDisplayBoundary(
  text: string,
  contentStart: number,
  options: FindVcpBlockBoundaryOptions,
  strictBoundary: VcpBlockBoundary
): RenderableVcpBlockBoundary | null {
  const limit =
    strictBoundary.status === "interrupted"
      ? strictBoundary.nextStartIndex
      : text.length;
  const fieldPattern = /([a-zA-Z0-9_-]+)\s*:\s*「始(ESCAPE|exp)?」/y;
  const htmlBoundary = /^<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^<>]*?)?\s*\/?>/;
  let cursor = skipWhitespace(text, contentStart);
  let hasToolField = false;

  while (cursor <= limit) {
    if (hasToolField) {
      // 完整标记留给严格解析。恢复结果只描述显示边界，原文保持原样。
      if (text.startsWith(options.endMarker, cursor)) return null;

      if (
        htmlBoundary.test(text.slice(cursor)) ||
        options.recoveryStartMarkers.some((marker) =>
          text.startsWith(marker, cursor)
        )
      ) {
        return {
          status: "recovered",
          endIndex: cursor,
          nextIndex: cursor,
          message: "工具请求缺少结束标记，已分离后续内容。",
        };
      }

      if (text.startsWith("<<<[END_", cursor)) {
        let length = 0;
        while (
          length < options.endMarker.length &&
          text[cursor + length] === options.endMarker[length]
        ) {
          length++;
        }
        const nextIndex = cursor + length;
        // 流末的部分标记仍可能在下一帧补全；有后续内容时才确认截断。
        if (
          length >= "<<<[END_".length &&
          length < options.endMarker.length &&
          (text[nextIndex] === "<" || /\s/.test(text[nextIndex] || "")) &&
          skipWhitespace(text, nextIndex) < text.length
        ) {
          return {
            status: "recovered",
            endIndex: cursor,
            nextIndex,
            message: "工具请求的结束标记不完整，已分离后续内容。",
          };
        }
      }
    }

    if (cursor >= limit) return null;
    fieldPattern.lastIndex = cursor;
    const field = fieldPattern.exec(text);
    if (!field) return null;
    const valueStart = fieldPattern.lastIndex;
    const endMarker = `「末${field[2] || ""}」`;
    const valueEnd = text.indexOf(endMarker, valueStart);
    if (valueEnd === -1 || valueEnd + endMarker.length > limit) return null;
    if (
      (field[1] === "tool_name" || field[1] === "JEV") &&
      text.slice(valueStart, valueEnd).trim()
    ) {
      hasToolField = true;
    }
    cursor = skipWhitespace(text, valueEnd + endMarker.length);
    if (text[cursor] === ",") cursor = skipWhitespace(text, cursor + 1);
  }

  return null;
}
function findFirstUnclosedEscapeStart(
  text: string,
  contentStart: number
): number {
  let cursor = contentStart;

  while (cursor < text.length) {
    const startIndex = text.indexOf(ESCAPE_FENCE_START, cursor);
    if (startIndex === -1) return -1;

    const endIndex = text.indexOf(
      ESCAPE_FENCE_END,
      startIndex + ESCAPE_FENCE_START.length
    );
    if (endIndex === -1) return startIndex;

    cursor = endIndex + ESCAPE_FENCE_END.length;
  }

  return -1;
}

function findRecoveryCandidates(
  text: string,
  valueStart: number,
  blockEnd: number
): number[] {
  const candidates: number[] = [];
  let depth = 0;
  let cursor = valueStart;

  while (cursor < blockEnd) {
    const nextStart = text.indexOf(STANDARD_FENCE_START, cursor);
    const nextEnd = text.indexOf(STANDARD_FENCE_END, cursor);

    if (
      nextEnd === -1 ||
      nextEnd >= blockEnd ||
      (nextStart !== -1 && nextStart < nextEnd && nextStart < blockEnd)
    ) {
      if (nextStart === -1 || nextStart >= blockEnd) break;
      depth += 1;
      cursor = nextStart + STANDARD_FENCE_START.length;
      continue;
    }

    if (depth > 0) {
      depth -= 1;
    } else if (
      isCompleteFieldSuffix(
        text.slice(nextEnd + STANDARD_FENCE_END.length, blockEnd)
      )
    ) {
      candidates.push(nextEnd);
    }

    cursor = nextEnd + STANDARD_FENCE_END.length;
  }

  return candidates;
}

function findRenderingBoundary(
  text: string,
  contentStart: number,
  options: FindVcpBlockBoundaryOptions
): VcpBlockBoundary {
  let cursor = contentStart;
  while (cursor < text.length) {
    const boundary = findVcpBlockBoundary(text, cursor, options);
    if (boundary.status !== "interrupted") return boundary;
    if (!isInlineCodeMarker(text, boundary.nextStartIndex)) return boundary;
    const marker = options.recoveryStartMarkers.find((candidate) =>
      text.startsWith(candidate, boundary.nextStartIndex)
    )!;
    cursor = boundary.nextStartIndex + marker.length;
  }
  return { status: "unclosed" };
}

/** A quoted protocol example cannot interrupt the enclosing request's display. */
function isInlineCodeMarker(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  const newline = text.indexOf("\n", index);
  const lineEnd = newline < 0 ? text.length : newline;
  const ticks = /`+/g;
  ticks.lastIndex = lineStart;
  let opening: RegExpExecArray | null;
  while ((opening = ticks.exec(text)) && opening.index < index) {
    let slashes = 0;
    for (let i = opening.index - 1; i >= lineStart && text[i] === "\\"; i--)
      slashes++;
    if (slashes % 2) continue;
    let closing: RegExpExecArray | null;
    while ((closing = ticks.exec(text)) && closing.index < lineEnd) {
      if (closing[0].length === opening[0].length) {
        if (opening.index + opening[0].length <= index && index < closing.index)
          return true;
        break;
      }
    }
    if (!closing || closing.index >= lineEnd) return false;
  }
  return false;
}

/**
 * 富文本渲染专用的 VCP 块边界恢复。
 *
 * 工具执行协议仍使用严格的 `findVcpBlockBoundary()`；这里仅在严格解析判定
 * 失败后，先根据完整参数与后续 HTML、请求起点或截断结束标记划定显示边界。
 * 对 `「始ESCAPE」...「末」` 错配，要求候选之后的剩余文本能完整解析为字段。
 * 完整的严格解析结果优先，避免参数中的标签和协议示例触发恢复。
 */
export function findRenderableVcpBlockBoundary(
  text: string,
  contentStart: number,
  options: FindVcpBlockBoundaryOptions,
  fuzzyModeEnabled = true
): RenderableVcpBlockBoundary {
  const strictBoundary = findRenderingBoundary(text, contentStart, options);
  if (!fuzzyModeEnabled || strictBoundary.status === "complete") {
    return strictBoundary;
  }

  const displayBoundary = recoverRequestDisplayBoundary(
    text,
    contentStart,
    options,
    strictBoundary
  );
  if (displayBoundary) return displayBoundary;
  if (strictBoundary.status !== "unclosed") return strictBoundary;

  const malformedStartIndex = findFirstUnclosedEscapeStart(text, contentStart);
  if (malformedStartIndex === -1) {
    return strictBoundary;
  }

  const valueStart = malformedStartIndex + ESCAPE_FENCE_START.length;
  let blockEnd = text.indexOf(options.endMarker, valueStart);

  while (blockEnd !== -1) {
    const candidates = findRecoveryCandidates(text, valueStart, blockEnd);
    if (candidates.length === 1) {
      return {
        status: "complete",
        endIndex: blockEnd,
        recovery: {
          kind: "escape-closed-by-standard-end",
          malformedStartIndex,
          malformedEndIndex: candidates[0],
          message:
            "检测到「始ESCAPE」使用了普通「末」闭合；当前仅修复显示，工具执行仍按严格协议处理。",
        },
      };
    }

    if (candidates.length > 1) {
      return strictBoundary;
    }

    blockEnd = text.indexOf(
      options.endMarker,
      blockEnd + options.endMarker.length
    );
  }

  return strictBoundary;
}

export function repairVcpContentForRendering(
  content: string,
  contentStart: number,
  recovery?: VcpFenceRecovery
): string {
  if (!recovery) return content;

  const relativeEndIndex = recovery.malformedEndIndex - contentStart;
  if (
    relativeEndIndex < 0 ||
    !content.startsWith(STANDARD_FENCE_END, relativeEndIndex)
  ) {
    return content;
  }

  return (
    content.slice(0, relativeEndIndex) +
    ESCAPE_FENCE_END +
    content.slice(relativeEndIndex + STANDARD_FENCE_END.length)
  );
}
