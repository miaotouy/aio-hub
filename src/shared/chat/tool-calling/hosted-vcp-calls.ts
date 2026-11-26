// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmResponseChunk } from "@aiohub/llm-core";
import type { ChatMessageNode, HostedVcpBatch } from "../types/message";

/** Observe only. The local tool runner never consumes these batches. */
export class HostedVcpObserver {
  private current?: {
    owner: ChatMessageNode;
    slot: number;
    batch: HostedVcpBatch;
  };
  private collecting = false;

  private publish() {
    if (!this.current) return;
    const { owner, slot, batch } = this.current;
    const batches = [...(owner.metadata?.hostedVcpBatches ?? [])];
    batches[slot] = {
      ...batch,
      calls: batch.calls.map((call) => ({ ...call })),
    };
    owner.metadata = { ...owner.metadata, hostedVcpBatches: batches };
  }

  push(chunk: LlmResponseChunk, owner: ChatMessageNode, afterParts: number) {
    if (chunk.content || chunk.finishReason) this.collecting = false;
    if (chunk.content && this.current) {
      if (chunk.responseId?.startsWith("chatcmpl-vcp-batch-")) {
        this.current.batch.receiptChars += chunk.content.length;
        this.publish();
      } else this.current = undefined;
    }
    for (const delta of chunk.toolCallDeltas ?? []) {
      const previous = this.current?.batch.calls.find(
        (call) => call.index === delta.index
      );
      if (
        !this.collecting ||
        !this.current ||
        this.current.owner.id !== owner.id ||
        (previous?.id && delta.id && previous.id !== delta.id)
      ) {
        this.current = {
          owner,
          slot: owner.metadata?.hostedVcpBatches?.length ?? 0,
          batch: { afterParts, calls: [], receiptChars: 0 },
        };
        this.collecting = true;
      }
      const calls = this.current.batch.calls;
      let call = calls.find((c) => c.index === delta.index);
      if (!call) {
        call = { index: delta.index, id: "", name: "", arguments: "" };
        calls.push(call);
        calls.sort((a, b) => a.index - b.index);
      }
      if (delta.id) call.id = delta.id;
      call.name += delta.name ?? "";
      call.arguments += delta.arguments ?? "";
      this.publish();
    }
  }
}
