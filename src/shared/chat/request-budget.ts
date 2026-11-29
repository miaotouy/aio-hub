// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export const DEFAULT_CHAT_INPUT_TOKENS = 32_000;
export const MAX_TOOL_RESULT_BYTES = 128 * 1024;
export const MAX_TOOL_BATCH_BYTES = 256 * 1024;
export const MAX_INLINE_MEDIA_PART_BYTES = 12 * 1024 * 1024;
export const MAX_INLINE_MEDIA_TOTAL_BYTES = 16 * 1024 * 1024;

export function toolMediaSizeNotice(name: string): string {
  return `[工具附件「${name}」超出本轮内联媒体大小限制，原文件仍可从资产库查看。]`;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

export function resolveChatInputBudget(
  modelLimit: unknown,
  agentLimit?: unknown
): number {
  const model = positiveInt(modelLimit);
  const agent = positiveInt(agentLimit);
  return model && agent
    ? Math.min(model, agent)
    : (model ?? agent ?? DEFAULT_CHAT_INPUT_TOKENS);
}

const encoder = new TextEncoder();

/** Return a UTF-8-bounded prefix without splitting a Unicode code point. */
export function utf8Prefix(text: string, maxBytes: number) {
  // A UTF-16 unit occupies at most three bytes when encoded to UTF-8.
  if (text.length * 3 <= maxBytes)
    return { text, bytes: encoder.encode(text).byteLength, complete: true };
  const { read, written } = encoder.encodeInto(text, new Uint8Array(maxBytes));
  return {
    text: text.slice(0, read),
    bytes: written,
    complete: read === text.length,
  };
}

export function createToolTextBudget() {
  let remaining = MAX_TOOL_BATCH_BYTES;
  const suffix = "\n[工具输出过长，已截断。请缩小范围后重试。]";
  const suffixBytes = encoder.encode(suffix).byteLength;
  return (value: string): string => {
    const limit = Math.min(remaining, MAX_TOOL_RESULT_BYTES);
    if (!limit) return "";
    const prefix = utf8Prefix(value, limit);
    if (prefix.complete) {
      remaining -= prefix.bytes;
      return value;
    }
    // Reject an over-budget batch item intact so pagination instructions in
    // a successful read result never point past content that was removed here.
    if (limit < MAX_TOOL_RESULT_BYTES) return "";
    const clipped = utf8Prefix(prefix.text, limit - suffixBytes);
    remaining -= clipped.bytes + suffixBytes;
    return clipped.text + suffix;
  };
}

export function encodedMediaBytes(rawBytes: number): number {
  return Math.ceil(rawBytes / 3) * 4;
}

export function exceedsInlineMediaBudget(partBytes: number, usedBytes: number) {
  return (
    partBytes > MAX_INLINE_MEDIA_PART_BYTES ||
    partBytes + usedBytes > MAX_INLINE_MEDIA_TOTAL_BYTES
  );
}

export function describeInputBudget(limit: number): string {
  return `当前上下文超过 ${limit.toLocaleString("zh-CN")} Token。请缩短消息、减少附件，或在模型支持的范围内调整上下文设置。`;
}
