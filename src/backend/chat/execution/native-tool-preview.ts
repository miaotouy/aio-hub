// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmResponseChunk } from "@aiohub/llm-core";
import type { NativeToolPreview } from "../../../shared/runtime/chat-generation";
import type { NativeToolMethodSource } from "../../../shared/tool-calling/native-declarations";

export class NativeToolPreviewBuffer {
  private readonly sources = new Map<string, NativeToolMethodSource>();
  private readonly calls = new Map<
    number,
    Omit<NativeToolPreview["calls"][number], "index">
  >();
  private owner?: string;

  constructor(sources: NativeToolMethodSource[] = []) {
    for (const source of sources) this.sources.set(source.name, source);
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
      call.text += fragment;
      call.length = call.text.length;
      if (delta.fields) {
        call.fields = delta.fields;
        call.activeField = delta.activeField;
      }
      this.calls.set(delta.index, call);
    }
    return {
      nodeId,
      calls: [...this.calls]
        .sort(([a], [b]) => a - b)
        .map(([index, call]) => {
          const source = this.sources.get(call.name);
          return {
            index,
            ...call,
            name: source?.methodName ?? call.name,
            ...(source?.registeredMethodName && {
              toolId: source.toolId,
              methodName: source.registeredMethodName,
            }),
          };
        }),
    };
  }
}
