// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessagePart } from "@/shared/chat/content";
import type { PreviewEmbed } from "@/shared/chat/preview-artifacts";
import type { HostedVcpBatch } from "@/shared/chat/types/message";
import type { MarkdownRegion } from "@/tools/rich-text-renderer/core/orderedMarkdown";

export function hostedToolProps(call: HostedVcpBatch["calls"][number]) {
  let toolName = call.name || "上游工具";
  let command = "";
  let args: Record<string, string> = { 参数: call.arguments };
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const values = { ...parsed } as Record<string, unknown>;
      if (call.name === "vcptools" && typeof values.tool_name === "string") {
        toolName = values.tool_name || toolName;
        delete values.tool_name;
      }
      if (typeof values.command === "string") {
        command = values.command;
        delete values.command;
      }
      args = Object.fromEntries(
        Object.entries(values).map(([key, value]) => [
          key,
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
        ])
      );
    }
  } catch {
    // Keep incomplete streaming arguments visible until the JSON is complete.
  }
  return { tool_name: toolName, command, args, raw: call.arguments };
}

type Region =
  | MarkdownRegion
  | { type: "hosted"; id: string; batch: HostedVcpBatch }
  | { type: "embed"; id: string; path: string };

/** Offsets refer to the unmodified body. Keep reasoning and hosted calls at their
 * original anchors, even when a marker spans several provider parts. */
export function planMessageRegions(
  parts: MessagePart[],
  embeds: PreviewEmbed[],
  batches: HostedVcpBatch[] | undefined,
  plan: (parts: MessagePart[]) => MarkdownRegion[]
): Region[] {
  if (!embeds.length && !batches?.length) return plan(parts);
  const regions: Region[] = [];
  let pending: MessagePart[] = [];
  let offset = 0;
  let embedIndex = 0;
  let batchIndex = 0;
  let consumed = 0;
  function flush() {
    if (pending.length) {
      for (const region of plan(pending)) {
        // Each fragment needs a unique Vue key, but stream activity still uses partIds.
        if (consumed && region.type === "text")
          region.id += `:after-${consumed}`;
        regions.push(region);
      }
    }
    pending = [];
  }
  function hosted(at: number) {
    while (
      batches &&
      batchIndex < batches.length &&
      Math.min(batches[batchIndex].afterParts, parts.length) <= at
    ) {
      flush();
      regions.push({
        type: "hosted",
        id: `hosted-${batchIndex}`,
        batch: batches[batchIndex++],
      });
    }
  }
  for (const [index, part] of parts.entries()) {
    hosted(index);
    if (part.type === "reasoning" || !part.text) {
      pending.push(part);
      continue;
    }
    const end = offset + part.text.length;
    const addText = (to: number) => {
      const start = Math.max(offset, consumed);
      if (start >= to) return;
      const text = part.text.slice(start - offset, to - offset);
      pending.push({ ...part, text });
    };
    while (embedIndex < embeds.length && embeds[embedIndex].start < end) {
      const embed = embeds[embedIndex++];
      addText(embed.start);
      flush();
      regions.push({
        type: "embed",
        id: `embed-${embed.start}`,
        path: embed.path,
      });
      consumed = embed.end;
    }
    addText(end);
    offset = end;
  }
  hosted(parts.length);
  flush();
  return regions;
}
