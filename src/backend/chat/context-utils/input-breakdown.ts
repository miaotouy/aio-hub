// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ProcessableMessage } from "../../../shared/chat/context";
import type {
  InputCategory,
  InputBreakdown,
} from "../../../shared/chat/context-usage";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import { requestText } from "../../../shared/chat/request-content";
import {
  VCP_ENVIRONMENT_SOURCE,
  VCP_MEMORY_SOURCE,
} from "../../../shared/vcp/agent-contribution";
import { apportionToolTokens } from "./tool-preview-counts";

/** Reuse the final budget counts; merged messages share their count by text length. */
export function inputBreakdown(
  context: PipelineContext,
  counts: { count: number; mediaTokenCount?: number }[],
  declarations: number
) {
  const result: InputBreakdown = {};
  const presets = new Map(
    context.agentConfig.presetMessages?.map((p) => [p.id, p.type])
  );
  function add(key: InputCategory, n: number) {
    if (n > 0) result[key] = (result[key] ?? 0) + n;
  }
  function classify(msg: ProcessableMessage, n: number): void {
    if (!n) return;
    const id = String(msg.sourceId ?? "");
    const source = msg._snapshotIdentity?.type;
    const type =
      msg.sourceType === "session_history" ? undefined : presets.get(id);
    if (msg._vcpExpanded) {
      if (type === VCP_ENVIRONMENT_SOURCE) return add("environment", n);
      if (type === VCP_MEMORY_SOURCE) return add("memory", n);
      // An inline directive/attachment may share a message with a real user question.
      const length = requestText(msg).length;
      const base = Math.min(
        n,
        Math.round((n * (msg._vcpOriginalLength ?? 0)) / Math.max(length, 1))
      );
      add("memory", n - base);
      n = base;
    }
    if (msg.nativeToolExchange || (msg._historyRole ?? msg.role) === "tool")
      return add("exchange", n);
    if (source === "worldbook") return add("worldbook", n);
    if (source === "recall") return add("recall", n);
    if (msg._recallLength) {
      const share = Math.min(
        n,
        Math.round(
          (n * msg._recallLength) /
            Math.max(msg._vcpOriginalLength ?? requestText(msg).length, 1)
        )
      );
      add("recall", share);
      n -= share;
    }
    if (msg._mergedSources?.length) {
      const shares = apportionToolTokens(
        msg._mergedSources.map((part) => requestText(part).length),
        n
      );
      msg._mergedSources.forEach((part, i) => classify(part, shares[i]));
      return;
    }
    if (msg.sourceType === "session_history") {
      if (msg.metadata?.isCompressionNode) return add("summary", n);
      const role = msg._historyRole ?? msg.role;
      return add(role === "user" || role === "assistant" ? role : "other", n);
    }
    if (id.startsWith("auto-tool-") || id === "context-compaction-tool")
      return add("tools", n);
    if (
      msg.sourceType === "agent_preset" ||
      msg.sourceType === "anchor_injection" ||
      msg.sourceType === "depth_injection"
    )
      return add("preset", n);
    add("other", n);
  }
  add("tools", declarations);
  counts.forEach(({ count, mediaTokenCount = 0 }, i) => {
    const media = Math.min(count, mediaTokenCount);
    add("media", media);
    classify(context.messages[i], count - media);
  });
  return result;
}
