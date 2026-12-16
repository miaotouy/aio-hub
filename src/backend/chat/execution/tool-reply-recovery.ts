// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmResponse } from "../../../llm-apis/common";
import type { LlmResponseChunk } from "@aiohub/llm-core";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { ToolReplySource } from "../../../shared/chat/tool-reply-recovery";
import { getMessageText } from "../../../shared/chat/content";
import { VcpStreamSegmenter } from "../../../shared/chat/tool-calling/vcp-stream-segmenter";
import { parseVcpToolMessageDisplay } from "../../../utils/vcpToolBatchDisplay";
import { findVcpToolBatch } from "../../../utils/vcpToolBatch";

/** Shared by network retries and reply recovery; one budget per completed batch. */
export interface ReplyRetryBudget {
  limit: number;
  used: number;
  batch?: string;
}
export interface ReplyAttempt {
  contextCompaction?: boolean;
  handoff?: boolean;
  source?: ToolReplySource;
  batch?: string;
  pendingTools: boolean;
  completedToolBatches?: number;
  upstreamIterationLimit?: boolean;
  text: string;
  response?: LlmResponse;
}

/** Logical VCP observation stays active with split display disabled. */
export class ToolReplyObserver {
  private segments = new VcpStreamSegmenter();
  private pending = false;
  private closedIndex = -1;
  private completedToolBatches = 0;
  private countedIndex = -1;
  private countedBatches = 0;
  private upstreamIterationLimit = false;
  push(chunk: LlmResponseChunk, hostedCall: boolean, localHandoff: boolean) {
    if (
      /^chatcmpl-VCP-final-length-/.test(chunk.responseId ?? "") &&
      chunk.finishReason === "length"
    )
      this.upstreamIterationLimit = true;
    if (hostedCall) this.pending = true;
    const update = this.segments.push(chunk, hostedCall || localHandoff);
    const index = this.segments.segments.length - 1;
    const segment = this.segments.segments[index];
    const tail = segment?.content.slice(-256).trimEnd() ?? "";
    const mayClose =
      /(?:<<<\[VCP_TOOL_BATCH_END:[^\]\r\n]+\]>>>|<<<\[END_ROLE_DIVIDE_USER\]>>>|VCP调用结果结束\]\]|\[本轮工具调用摘要结束\])$/.test(
        tail
      );
    if (
      !hostedCall &&
      update?.contentDelta &&
      segment?.kind === "tool" &&
      mayClose
    ) {
      const receipt = parseVcpToolMessageDisplay(segment.content, false);
      if (this.countedIndex !== index) {
        this.countedIndex = index;
        this.countedBatches = 0;
      }
      this.completedToolBatches += Math.max(
        0,
        receipt.completedBatches - this.countedBatches
      );
      this.countedBatches = receipt.completedBatches;
      if (receipt.closed) this.closedIndex = index;
      this.pending = !receipt.closed;
    } else if (
      (update?.contentDelta && segment?.kind === "tool") ||
      /^chatcmpl-vcp-start-/.test(chunk.responseId ?? "")
    )
      this.pending = true;
    return update;
  }
  snapshot(
    initial: ChatMessageNode,
    nodes: Map<number, ChatMessageNode>,
    response?: LlmResponse
  ): ReplyAttempt {
    const segments = this.segments.segments;
    const receipt = segments[this.closedIndex];
    const sourceNode = receipt
      ? (nodes.get(this.closedIndex) ?? initial)
      : undefined;
    let source: ToolReplySource | undefined;
    if (sourceNode?.role === "tool") source = { nodeId: sourceNode.id };
    else if (sourceNode && receipt) {
      const body = getMessageText(sourceNode);
      // Unsplit text retains separator whitespace between consecutive batches;
      // the logical segment stores that framing separately. Locate the final
      // opaque receipt instead of requiring the whole segment to be contiguous.
      let receiptText = receipt.content;
      for (
        let batch = findVcpToolBatch(receipt.content);
        batch;
        batch = findVcpToolBatch(receipt.content, batch.end)
      ) {
        if (!batch.closed) break;
        receiptText = receipt.content.slice(batch.start, batch.end);
      }
      const offset = body.lastIndexOf(receiptText);
      if (offset >= 0 && receiptText) {
        let textEnd = offset + receiptText.length;
        textEnd += /^\s*(?:<<<\[END_ROLE_DIVIDE_USER\]>>>\s*)?/.exec(
          body.slice(textEnd)
        )![0].length;
        source = { nodeId: sourceNode.id, textEnd };
      }
    }
    return {
      source,
      batch:
        source &&
        initial.id + ":" + this.closedIndex + ":" + receipt.content.length,
      pendingTools: this.pending || (!!receipt && !source),
      completedToolBatches: this.completedToolBatches,
      upstreamIterationLimit: this.upstreamIterationLimit,
      text: receipt
        ? segments
            .slice(this.closedIndex + 1)
            .filter((s) => s.kind === "assistant")
            .map((s) => s.content)
            .join("")
        : (response?.content ?? getMessageText(initial)),
      response,
    };
  }
}

export function consumeReplyRetry(budget: ReplyRetryBudget): boolean {
  if (budget.used >= budget.limit) return false;
  budget.used++;
  return true;
}

/** Non-stream responses have no frame IDs; require a complete tagged receipt. */
export function observeNonStreamToolReply(
  node: ChatMessageNode,
  response: LlmResponse
): ReplyAttempt {
  const body = response.content;
  let cursor = 0;
  let textEnd: number | undefined;
  let pendingTools = false;
  let completedToolBatches = 0;
  for (
    let batch = findVcpToolBatch(body);
    batch;
    batch = findVcpToolBatch(body, cursor)
  ) {
    if (!batch.closed) {
      pendingTools = true;
      break;
    }
    cursor = batch.end;
    const openRole = body.lastIndexOf("<<<[ROLE_DIVIDE_USER]>>>", batch.start);
    if (
      openRole >= 0 &&
      body.indexOf("<<<[END_ROLE_DIVIDE_USER]>>>", openRole) < cursor
    ) {
      pendingTools = true;
      break;
    }
    const after = /^\s*(?:<<<\[END_ROLE_DIVIDE_USER\]>>>\s*)?/.exec(
      body.slice(cursor)
    )![0];
    textEnd = cursor += after.length;
    completedToolBatches++;
  }
  return {
    source: textEnd === undefined ? undefined : { nodeId: node.id, textEnd },
    batch: textEnd === undefined ? undefined : node.id + ":" + textEnd,
    pendingTools,
    completedToolBatches,
    text: body.slice(textEnd ?? 0),
    response,
  };
}
