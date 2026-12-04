// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  splitVcpToolMessageEnvelopes,
  findToolResultRegion,
  type VcpToolMessageEnvelope,
} from "./vcpToolBatch";
import {
  normalizeToolStatus,
  parseToolSummaryItems,
  type ToolSummaryItem,
} from "./vcpToolSummary";

interface ToolResult {
  tool_name: string;
  status?: string;
  resultContent?: string;
  raw: string;
}

// Recognize only complete, top-level legacy envelopes. Result values stay
// literal: they never enter the Markdown, HTML or tool-request parser.
export function parseVcpToolBatchDisplay(content: string):
  | {
      results: ToolResult[];
      summaryItems: ToolSummaryItem[];
      calls: ToolSummaryItem[];
    }
  | undefined {
  const results: ToolResult[] = [];
  const summaries: ToolSummaryItem[] = [];
  let remaining = content.trim();
  while (remaining) {
    const region = findToolResultRegion(remaining);
    const result =
      region?.start === 0 && region.kind === "vcp" && region.closed
        ? /^\s*-\s*工具名称:[ \t]*([^\r\n]+)\r?\n[ \t]*-\s*执行状态:[ \t]*([^\r\n]+)\r?\n[ \t]*-\s*返回内容:[ \t]*([\s\S]*)$/.exec(
            remaining.slice(region.contentStart, region.contentEnd)
          )
        : null;
    if (result && region) {
      results.push({
        raw: remaining.slice(0, region.end),
        tool_name: result[1].trim(),
        status: result[2].trim(),
        resultContent: result[3].trim(),
      });
      remaining = remaining.slice(region.end).trim();
      continue;
    }
    const summary =
      /^\[本轮工具调用摘要:\]([\s\S]*?)\[本轮工具调用摘要结束\]/.exec(
        remaining
      );
    if (!summary) return;
    const items = parseToolSummaryItems(summary[1]);
    if (!items.length) return;
    summaries.push(...items);
    remaining = remaining.slice(summary[0].length).trim();
  }
  if (!results.length && !summaries.length) return;
  return {
    results,
    // The server emits one summary entry per invocation, including hidden results.
    calls: summaries.length
      ? summaries
      : results.map((result) => ({
          label: result.tool_name + " " + result.status,
          toolName: result.tool_name,
          status: normalizeToolStatus(result.status ?? ""),
          statusLabel: result.status ?? "",
        })),
    summaryItems: summaries.filter(
      (item) =>
        !results.some(
          (result) =>
            result.tool_name.toLowerCase() ===
              item.toolName.trim().toLowerCase() &&
            normalizeToolStatus(result.status ?? "") === item.status
        )
    ),
  };
}

function projectToolEnvelope(envelope: VcpToolMessageEnvelope) {
  const body = envelope.content;
  const display =
    !envelope.framed || envelope.closed
      ? parseVcpToolBatchDisplay(body)
      : undefined;
  // Legacy result/summary terminators close their payload before the next role arrives.
  const closed = envelope.closed || (!envelope.framed && !!display);
  const results = (display?.results ?? []).map((result) => {
    const sameTool = (name: string) =>
      name.trim().toLowerCase() === result.tool_name.trim().toLowerCase();
    const calls =
      display?.calls.filter((call) => sameTool(call.toolName)) ?? [];
    const resultCount = display?.results.filter((entry) =>
      sameTool(entry.tool_name)
    ).length;
    // A unique summary/result pairing can refine a transport-level SUCCESS.
    // Repeated or partially hidden calls have no reliable per-result identity.
    const statusKind =
      calls.length === 1 && resultCount === 1
        ? calls[0].status
        : normalizeToolStatus(result.status ?? "");
    return {
      ...result,
      statusKind,
      statusLabel:
        statusKind === "success"
          ? "成功"
          : statusKind === "error"
            ? "失败"
            : "已返回",
    };
  });
  return {
    results,
    summaryItems: (display?.summaryItems ?? []).filter(
      (item) =>
        !results.some(
          (result) =>
            result.tool_name.trim().toLowerCase() ===
              item.toolName.trim().toLowerCase() &&
            result.statusKind === item.status
        )
    ),
    calls: display?.calls ?? [],
    content: body,
    closed,
  };
}

/** Project consecutive batches independently, including incomplete literal tails. */
export function parseVcpToolMessageDisplay(content: string, complete = true) {
  const blocks = splitVcpToolMessageEnvelopes(content, complete).map(
    projectToolEnvelope
  );
  return {
    blocks,
    results: blocks.flatMap((block) => block.results),
    summaryItems: blocks.flatMap((block) => block.summaryItems),
    calls: blocks.flatMap((block) => block.calls),
    content: blocks.map((block) => block.content).join("\n\n"),
    closed: blocks.every((block) => block.closed),
    completedBatches: blocks.filter((block) => block.closed).length,
  };
}
