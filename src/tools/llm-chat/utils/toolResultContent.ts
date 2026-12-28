// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { NativeToolExchange } from "@/shared/chat/types/message";
import { findVcpToolBatch } from "@/utils/vcpToolBatch";
import { SCRIPT_CALL_OPTIONS } from "@/shared/tool-calling/native-directory";

/** Cheap normalization shared by live output, summaries and completed formatting. */
export function normalizeToolResult(content: string): string {
  return content
    .replace(/\r\n?/g, "\n")
    .replace(/^\[\[AIO工具调用结果信息汇总:\s*/i, "")
    .replace(/\s*AIO工具调用结果结束\]\]$/i, "")
    .trim();
}
export function previewToolResult(content: string): string {
  const source = content.slice(0, 512);
  const batch = findVcpToolBatch(source);
  const text = batch
    ? source.slice(batch.contentStart, batch.contentEnd)
    : source;
  const prefix = normalizeToolResult(text)
    .replace(/^<<<\[ROLE_DIVIDE_USER\]>>>\s*/, "")
    .replace(/^\[\[VCP调用结果信息汇总:\s*/, "")
    .replace(/VCP调用结果结束\]\]/g, "")
    .replace(/\[本轮工具调用摘要(?::|结束)\]/g, "")
    .replace(/\s*<<<\[END_ROLE_DIVIDE_USER\]>>>\s*$/, "")
    .trim();
  return (
    prefix.slice(0, 120) +
    (prefix.length > 120 || content.length > 512 ? "..." : "")
  );
}
/** Unwrap a provider's error envelope before putting a reason in a folded card. */
export function previewToolError(reason: unknown): string | undefined {
  if (typeof reason === "string") {
    const text = reason.trim();
    if (!text) return;
    if (!text.startsWith("{")) {
      const details = text.startsWith("编排停止") ? text.indexOf(SCRIPT_CALL_OPTIONS) : -1;
      return previewToolResult(details < 0 ? text : text.slice(0, details));
    }
    try {
      reason = JSON.parse(text);
    } catch {
      return previewToolResult(text);
    }
  }
  if (!reason || typeof reason !== "object") return;
  const { error, message } = reason as { error?: unknown; message?: unknown };
  const detail =
    typeof error === "object" && error
      ? (error as { message?: unknown }).message
      : error;
  const text = typeof detail === "string" ? detail : message;
  if (typeof text === "string" && text.trim()) return previewToolResult(text);
}

/** Keep the stored command receipt intact; only project known process fields for reading. */
function processOutput(value: Record<string, unknown>): string | undefined {
  const { stdout, stderr, exitCode, truncated, durationMs, sessionState, message, ...extra } = value;
  if (typeof stdout !== "string" || typeof stderr !== "string" || typeof exitCode !== "number" ||
      typeof truncated !== "boolean" || typeof durationMs !== "number" || Object.keys(extra).length ||
      (message !== undefined && typeof message !== "string") ||
      (sessionState !== undefined && typeof sessionState !== "string")) return;
  const clean = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\r\n?/g, "\n").trimEnd();
  const output = clean(stdout), error = clean(stderr);
  const status = [`退出码 ${exitCode}`, truncated && "输出已截断"].filter(Boolean).join(" · ");
  return [status, output, error && (output ? "标准错误\n" + error : error), message].filter(Boolean).join("\n\n");
}

/** Format only complete, requested results. Arbitrary partial JSON stays readable as text. */
export function formatToolResult(content: string): string {
  const text = normalizeToolResult(content);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return text;
  try {
    const format = (value: unknown, depth = 0): string => {
      if (value === null || typeof value !== "object" || depth >= 4)
        return JSON.stringify(value);
      const indent = "  ".repeat(depth),
        next = "  ".repeat(depth + 1);
      if (Array.isArray(value)) {
        if (!value.length) return "[]";
        return `[\n${value.map((v) => next + format(v, depth + 1)).join(",\n")}\n${indent}]`;
      }
      const entries = Object.entries(value);
      if (!entries.length) return "{}";
      return `{\n${entries.map(([key, v]) => `${next}${JSON.stringify(key)}: ${format(v, depth + 1)}`).join(",\n")}\n${indent}}`;
    };
    const parsed = JSON.parse(text.slice(start, end + 1));
    return (
      text.slice(0, start) +
      (processOutput(parsed) ?? format(parsed)) +
      text.slice(end + 1)
    );
  } catch {
    return text;
  }
}

export function nativeResultsById(exchange?: NativeToolExchange) {
  const byId = new Map<string, string>();
  if (!exchange) return byId;
  let index = 0;
  for (const message of exchange.messages) {
    if (message.role !== "tool") continue;
    if (typeof message.content === "string") {
      if (message.toolCallId) byId.set(message.toolCallId, message.content);
    } else {
      for (const part of message.content) {
        if (part.type !== "tool_result") continue;
        // Gemini omits synthetic IDs on the wire; the provider creates call_N in wire order.
        const id = part.toolResultId || (exchange.target?.adapterId === "gemini-generate-content" ? `call_${index}` : undefined);
        if (id && typeof part.toolResultContent === "string") byId.set(id, part.toolResultContent);
        index++;
      }
    }
  }
  return byId;
}

/** Use the original request IDs, never tool names or delimiters inside a tool's output. */
export function nativeResultRows(
  calls: readonly { requestId: string; toolName: string; status: string }[],
  exchange: NativeToolExchange | undefined,
  source: string
): string[] | undefined {
  if (calls.length < 2 || !exchange || exchange.display.result !== source) return;
  const byId = nativeResultsById(exchange);
  if (byId.size !== calls.length) return;
  const rows: string[] = [];
  let offset = 0;
  for (const call of calls) {
    let text = byId.get(call.requestId);
    if (text === undefined) return;
    if (call.status !== "success") {
      try {
        const result = JSON.parse(text);
        if (result?.status !== call.status || typeof result.error !== "string") return;
        text = result.error as string;
      } catch {
        return;
      }
    }
    // Edited or incompatible receipts keep the existing single-body display.
    const heading = (rows.length ? "\n\n" : "") + call.toolName + "\n";
    if (!source.startsWith(heading, offset)) return;
    offset += heading.length;
    if (!source.startsWith(text, offset)) return;
    offset += text.length;
    rows.push(text);
  }
  if (offset === source.length) return rows.map(formatToolResult);
}
