// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { TokenUsage } from "@aiohub/llm-core";
import type {
  RequestContextUsage,
  InputBreakdown,
} from "../../../shared/chat/context-usage";

function estimate(delta?: string) {
  return delta
    ? (delta.length + (delta.match(/[\u3400-\u9fff]/g)?.length ?? 0)) / 3
    : 0;
}

/** One request at a time. Only numbers cross the generation read boundary. */
export function trackRequestContext(
  input: number,
  breakdown: InputBreakdown,
  publish: (usage: RequestContextUsage) => void
) {
  let current: RequestContextUsage;
  let growth = 0;
  let upstreamSegment = -1;
  function reset() {
    growth = 0;
    upstreamSegment = -1;
    current = { input, breakdown, output: 0 };
    publish(current);
  }
  function append(delta?: string) {
    if (!delta) return;
    // Keep fractional growth across small chunks. No repeated full-answer tokenization.
    growth += estimate(delta);
    const output = Math.ceil(growth);
    if (output === current.output && !current.outputReported) return;
    current = { ...current, output, outputReported: false };
    publish(current);
  }
  function report(usage?: TokenUsage) {
    if (
      !usage ||
      usage.providerUsageStatus === "missing" ||
      usage.isLocalEstimated
    )
      return;
    if (usage.promptTokens > 0)
      current = { ...current, input: usage.promptTokens, inputReported: true };
    if (usage.completionTokens > 0) {
      growth = usage.completionTokens;
      current = { ...current, output: growth, outputReported: true };
    }
    publish(current);
  }
  // Upstream tool receipts are additional input for the next assistant turn.
  // Reuse the recovery observer's phase boundaries even in unsplit mode.
  function upstream(
    index: number,
    tool: boolean,
    content?: string,
    reasoning?: string,
    usage?: TokenUsage
  ) {
    if (index < upstreamSegment) return;
    if (index !== upstreamSegment && upstreamSegment >= 0) {
      current = {
        ...current,
        input: current.input + current.output,
        output: 0,
        inputReported: false,
        outputReported: false,
        breakdown: {
          ...current.breakdown,
          exchange: (current.breakdown.exchange ?? 0) + current.output,
        },
      };
      growth = 0;
    }
    upstreamSegment = index;
    if (tool) {
      growth += estimate(content) + estimate(reasoning);
      const added = Math.floor(growth);
      growth -= added;
      current = {
        ...current,
        input: current.input + added,
        inputReported: false,
        breakdown: {
          ...current.breakdown,
          exchange: (current.breakdown.exchange ?? 0) + added,
        },
      };
      publish(current);
    } else {
      append(content);
      append(reasoning);
      report(usage);
    }
  }
  function finish(usage?: TokenUsage) {
    // An unsplit HTTP response may carry aggregate or stale usage from earlier rounds.
    if (upstreamSegment > 0) return current;
    if (usage?.isLocalEstimated) {
      if (!current.outputReported && usage.completionTokens > 0) {
        current = { ...current, output: usage.completionTokens };
        publish(current);
      }
    } else report(usage);
    return current;
  }
  reset();
  return { reset, append, report, upstream, finish };
}
