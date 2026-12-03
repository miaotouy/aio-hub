import type {
  LlmResponseChunk,
  MessagePart,
  MessagePartEvent,
  TokenUsage,
} from "@aiohub/llm-core";

import {
  parseToolSummaryItems,
  type ToolSummaryItem,
} from "../../../utils/vcpToolSummary";
import { parseVcpToolMessageDisplay } from "../../../utils/vcpToolBatchDisplay";

export interface VcpResponseSegment {
  index: number;
  kind: "assistant" | "tool";
  round: number;
  toolRequest?: boolean;
  responseId?: string;
  parts: MessagePart[];
  content: string;
  reasoningContent: string;
  contextReplay: { prefix: string; suffix: string };
  finishReason?: string;
  usage?: TokenUsage;
  toolStatus?: "success" | "error";
  toolCalls?: Array<{
    toolName: string;
    status: "success" | "error" | "denied" | "completed";
  }>;
}

export interface VcpSegmentUpdate {
  segment: VcpResponseSegment;
  contentDelta?: string;
  reasoningDelta?: string;
  partEvents?: MessagePartEvent[];
}

/** Splits server-owned VCP chunks while leaving model-authored marker examples intact. */
export class VcpStreamSegmenter {
  readonly segments: VcpResponseSegment[] = [];
  private current?: VcpResponseSegment;
  private lastAssistant?: VcpResponseSegment;
  private nextAssistant = false;
  private toolPhase = false;
  private summaryResponseId?: string;
  private summaryContent = "";
  private pendingPrefix = "";
  private nativeTail?: { id: string; type: MessagePart["type"] };
  private localParts = new Map<string, MessagePart>();
  private fallback?: { key: string; type: MessagePart["type"] };
  private nextFallback = 0;
  private round = 0;

  private appendVisibleParts(
    segment: VcpResponseSegment,
    chunk: LlmResponseChunk
  ): MessagePartEvent[] {
    const events: MessagePartEvent[] = [];
    const end = (key: string) => {
      const part = this.localParts.get(key);
      if (!part) return;
      events.push({ type: "part-end", partId: part.id });
      this.localParts.delete(key);
    };
    const append = (key: string, type: MessagePart["type"], delta: string) => {
      if (!delta) return;
      let part = this.localParts.get(key);
      if (!part) {
        part = {
          id: `vcp-${segment.index}-${segment.parts.length}`,
          type,
          text: "",
        };
        events.push({
          type: "part-start",
          index: segment.parts.length,
          part: { ...part },
        });
        segment.parts.push(part);
        this.localParts.set(key, part);
      }
      part.text += delta;
      events.push({ type: "part-delta", partId: part.id, delta });
    };
    if (chunk.partEvents) {
      for (const event of chunk.partEvents) {
        if (event.type === "part-start") {
          this.nativeTail = event.part;
          append(event.part.id, event.part.type, event.part.text);
        } else if (event.type === "part-end") {
          end(event.partId);
          if (this.nativeTail?.id === event.partId) this.nativeTail = undefined;
        } else if (this.nativeTail?.id === event.partId) {
          append(event.partId, this.nativeTail.type, event.delta);
        }
      }
    } else {
      // Legacy chunk observers expose only the two compatible text fields.
      for (const [type, delta] of [
        ["text", chunk.content],
        ["reasoning", chunk.reasoningContent],
      ] as const) {
        if (!delta) continue;
        if (this.fallback?.type !== type) {
          if (this.fallback) end(this.fallback.key);
          this.fallback = { key: `fallback-${this.nextFallback++}`, type };
        }
        append(this.fallback.key, type, delta);
      }
    }
    return events;
  }

  /** Framing chunks may start the same upstream block as the next visible text. */
  private observeFramingParts(chunk: LlmResponseChunk) {
    for (const event of chunk.partEvents ?? []) {
      if (event.type === "part-start") this.nativeTail = event.part;
      else if (
        event.type === "part-end" &&
        this.nativeTail?.id === event.partId
      )
        this.nativeTail = undefined;
    }
  }

  private updateToolCalls(
    segment: VcpResponseSegment,
    items: ToolSummaryItem[]
  ) {
    if (!items.length) return;
    segment.toolCalls = items.map((item) => ({
      toolName: item.toolName,
      status:
        item.statusLabel === "拒绝"
          ? "denied"
          : item.status === "info"
            ? "completed"
            : item.status,
    }));
    segment.toolStatus = items.some((item) => item.status === "error")
      ? "error"
      : items.every((item) => item.status === "success")
        ? "success"
        : undefined;
  }

  private appendFraming(content = ""): VcpSegmentUpdate | undefined {
    if (this.pendingPrefix || !this.current) {
      this.pendingPrefix += content;
      return;
    }
    this.current.contextReplay.suffix += content;
    return content ? { segment: this.current } : undefined;
  }

  push(
    chunk: LlmResponseChunk,
    hostedCall = false
  ): VcpSegmentUpdate | undefined {
    const id = chunk.responseId ?? "";
    if (/^chatcmpl-VCP-final-/.test(id)) {
      this.observeFramingParts(chunk);
      return;
    }
    if (/^chatcmpl-VCP-separator-/.test(id)) {
      this.nextAssistant = true;
      this.toolPhase = false;
      this.observeFramingParts(chunk);
      return this.appendFraming(chunk.content);
    }
    if (/^chatcmpl-vcp-start-/.test(id)) {
      this.toolPhase = true;
      this.pendingPrefix += chunk.content ?? "";
      this.observeFramingParts(chunk);
      return;
    }
    if (/^chatcmpl-vcp-end-/.test(id)) {
      this.toolPhase = false;
      this.nextAssistant = true;
      this.observeFramingParts(chunk);
      return this.appendFraming(chunk.content);
    }

    const isBatch = /^chatcmpl-vcp-batch-/.test(id);
    const isTool =
      isBatch ||
      /^chatcmpl-vcp-(?:summary-|\d)/.test(id) ||
      (!id && this.toolPhase);
    const reasoningClose = /^chatcmpl-VCP-reasoning-/.test(id);
    const content = chunk.content ?? "";
    const reasoning = chunk.reasoningContent ?? "";
    const matchingUsage =
      chunk.usage && id
        ? [...this.segments]
            .reverse()
            .find(
              (candidate) =>
                candidate.kind === "assistant" && candidate.responseId === id
            )
        : undefined;
    // Hosted FC turns can expose usage before their call frame, with no text.
    // Give those turns an owner instead of overwriting an earlier thinking turn.
    const usageOnlyTurn =
      !!chunk.usage &&
      !matchingUsage &&
      !isTool &&
      !reasoningClose &&
      (!this.current || this.current.kind === "tool") &&
      (!this.lastAssistant ||
        this.nextAssistant ||
        (!!id && id !== this.lastAssistant.responseId));

    let segment: VcpResponseSegment | undefined;
    let partEvents: MessagePartEvent[] | undefined;
    if (content || reasoning || hostedCall || usageOnlyTurn) {
      const kind = isTool && !hostedCall ? "tool" : "assistant";
      const needsSegment =
        !this.current ||
        this.current.kind !== kind ||
        (kind === "tool" &&
          (this.nextAssistant ||
            (isBatch && this.current.responseId !== id))) ||
        (kind === "assistant" &&
          this.nextAssistant &&
          !reasoningClose &&
          !hostedCall);
      if (
        needsSegment &&
        !content.trim() &&
        !reasoning.trim() &&
        !usageOnlyTurn &&
        !isBatch &&
        !hostedCall
      ) {
        this.observeFramingParts(chunk);
        return this.appendFraming(content);
      }
      if (needsSegment) {
        if (kind === "tool" && this.lastAssistant)
          this.lastAssistant.toolRequest = true;
        if (
          kind === "assistant" ||
          this.current?.kind === "tool" ||
          !this.round
        )
          this.round++;
        segment = {
          index: this.segments.length,
          kind,
          round: this.round,
          responseId: chunk.responseId,
          parts: [],
          content: "",
          reasoningContent: "",
          contextReplay: { prefix: this.pendingPrefix, suffix: "" },
        };
        this.pendingPrefix = "";
        this.segments.push(segment);
        this.current = segment;
        this.localParts.clear();
        this.fallback = undefined;
        this.summaryResponseId = undefined;
        this.summaryContent = "";
        this.nextAssistant = false;
        if (kind === "assistant") {
          this.lastAssistant = segment;
        }
      } else {
        segment = this.current;
      }
      if (!segment) return;
      partEvents = this.appendVisibleParts(segment, chunk);
      segment.content += content;
      segment.reasoningContent += reasoning;
      if (isTool && /^chatcmpl-vcp-summary-/.test(id)) {
        // Legacy summary chunks have their own upstream ID. Accumulate only
        // those chunks so quoted summaries in result values stay literal.
        if (this.summaryResponseId !== id) {
          this.summaryResponseId = id;
          this.summaryContent = "";
        }
        this.summaryContent += content;
        if (
          this.summaryContent
            .slice(-256)
            .trimEnd()
            .endsWith("[本轮工具调用摘要结束]")
        ) {
          const summary =
            /^\s*\[本轮工具调用摘要:\]([\s\S]*?)\[本轮工具调用摘要结束\]\s*$/.exec(
              this.summaryContent
            )?.[1];
          if (summary)
            this.updateToolCalls(segment, parseToolSummaryItems(summary));
        }
      } else if (isTool) {
        // Full result bodies can be large; project only at a possible close,
        // including a terminator split across content deltas.
        const tail = segment.content.slice(-256).trimEnd();
        if (
          (isBatch &&
            /(?:<<<\[VCP_TOOL_BATCH_END:[^\]\r\n]+\]>>>|<<<\[END_ROLE_DIVIDE_USER\]>>>)$/.test(
              tail
            )) ||
          (!isBatch && tail.endsWith("VCP调用结果结束]]"))
        ) {
          const display = parseVcpToolMessageDisplay(segment.content, false);
          if (display.closed) this.updateToolCalls(segment, display.calls);
        }
      }
    }

    if (!segment && this.current && chunk.partEvents?.length) {
      partEvents = this.appendVisibleParts(this.current, chunk);
      if (partEvents.length) segment = this.current;
    }

    // Usage commonly follows the finish chunk, with choices: []. Keep it on
    // the preceding assistant turn even when the next tool region has begun.
    const usageOwner =
      matchingUsage ??
      (this.lastAssistant &&
      (!id ||
        !this.lastAssistant.responseId ||
        this.lastAssistant.responseId === id ||
        hostedCall)
        ? this.lastAssistant
        : undefined);
    if (chunk.usage && usageOwner) {
      if (id && !usageOwner.responseId) usageOwner.responseId = id;
      usageOwner.usage = chunk.usage;
      segment ??= usageOwner;
    }
    if (chunk.finishReason && this.lastAssistant && !isTool) {
      this.lastAssistant.finishReason = chunk.finishReason;
      this.nextAssistant = true;
      segment ??= this.lastAssistant;
    }
    return segment
      ? {
          segment,
          contentDelta: content || undefined,
          reasoningDelta: reasoning || undefined,
          partEvents,
        }
      : undefined;
  }
}
