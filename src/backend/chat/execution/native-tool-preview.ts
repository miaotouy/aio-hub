// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmResponseChunk } from "@aiohub/llm-core";
import type { NativeToolPreview } from "../../../shared/runtime/chat-generation";
import type { NativeToolMethodSource } from "../../../shared/tool-calling/native-declarations";

// A long file write can span many screenfuls. Only its latest portion travels
// with generation reads; the provider decoder owns the full arguments.
const PREVIEW_LIMIT = 8192;
export class NativeToolPreviewBuffer {
  private readonly names = new Map<string, string>();
  private readonly calls = new Map<
    number,
    Omit<NativeToolPreview["calls"][number], "index">
  >();
  private owner?: string;

  constructor(sources: NativeToolMethodSource[] = []) {
    for (const source of sources)
      this.names.set(source.name, source.methodName);
  }

  reset() {
    this.calls.clear();
  }

  push(
    nodeId: string,
    deltas: NonNullable<LlmResponseChunk["toolCallDeltas"]>
  ): NativeToolPreview {
    if (this.owner !== nodeId) {
      this.reset();
      this.owner = nodeId;
    }
    for (const delta of deltas) {
      const call: Omit<NativeToolPreview["calls"][number], "index"> =
        this.calls.get(delta.index) ?? {
          name: "",
          text: "",
          length: 0,
        };
      call.name += delta.name ?? "";
      const fragment = delta.arguments ?? delta.argumentPreview ?? "";
      if (delta.argumentPreview !== undefined) call.pathBased = true;
      call.length += fragment.length;
      call.text = (call.text + fragment)
        .slice(-PREVIEW_LIMIT)
        .replace(/^[\uDC00-\uDFFF]/, "");
      this.calls.set(delta.index, call);
    }
    return {
      nodeId,
      calls: [...this.calls]
        .sort(([a], [b]) => a - b)
        .map(([index, call]) => ({
          index,
          ...call,
          name: this.names.get(call.name) ?? call.name,
        })),
    };
  }
}
