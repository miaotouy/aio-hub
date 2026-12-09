// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
import type { LlmRequestOptions } from "../../../llm-apis/types";
import type {
  SummaryAssemblyInput,
  SummaryAssemblyResult,
} from "./compression-summary";
import { buildEffectiveParameters } from "../../../shared/chat/parameter-config";
import { compressionSourceVersion } from "./summary-material";

/** Short-lived request material, independent of durable diagnostic snapshots. */
export class CompressionContextCache {
  private entries = new Map<
    string,
    {
      agentId: string;
      binding: SummaryAssemblyInput["binding"];
      versions: Map<string, string>;
      material: SummaryAssemblyResult;
    }
  >();

  remember(context: PipelineContext, request: LlmRequestOptions) {
    if (
      context.agentConfig.parameters?.contextCompression?.enabled !== true ||
      context.agentConfig.parameters.contextCompression.cacheOptimization ===
        false
    )
      return;
    const versions = new Map<string, string>();
    const visit = (message: PipelineContext["messages"][number]) => {
      if (message.sourceType === "session_history") {
        const id = String(message.sourceId);
        versions.set(id, compressionSourceVersion(context.detail.nodes[id]));
        const parent =
          message.nativeToolExchange && context.detail.nodes[id]?.parentId;
        if (parent)
          versions.set(
            parent,
            compressionSourceVersion(context.detail.nodes[parent])
          );
      }
      message._mergedSources?.forEach(visit);
    };
    context.messages.forEach(visit);
    const parameters = Object.fromEntries(
      Object.keys(
        buildEffectiveParameters(context.agentConfig.parameters ?? {})
      ).map((key) => [
        key,
        (request as unknown as Record<string, unknown>)[key],
      ])
    );
    this.entries.delete(context.detail.id);
    this.entries.set(context.detail.id, {
      agentId: context.agentConfig.id,
      binding: { profileId: request.profileId, modelId: request.modelId },
      versions,
      material: structuredClone({
        messages: context.messages,
        nativeTools: request.managedNativeTools
          ? {
              adapterId: request.managedNativeTools,
              declarations: request.tools ?? [],
            }
          : undefined,
        parameters,
        isVcpTextChannel: context.isVcpTextChannel,
      }),
    });
    // Each entry can include media; retain only the four most recent sessions.
    while (this.entries.size > 4)
      this.entries.delete(this.entries.keys().next().value!);
  }

  read(
    input: SummaryAssemblyInput,
    agentId: string
  ): SummaryAssemblyResult | undefined {
    const entry = this.entries.get(input.detail.id);
    if (
      !entry ||
      entry.agentId !== agentId ||
      entry.binding.profileId !== input.binding.profileId ||
      entry.binding.modelId !== input.binding.modelId
    )
      return;
    // Only newly appended descendants may extend the cached history.
    let missing = false;
    for (const node of input.selected) {
      const version = entry.versions.get(node.id);
      if (version === undefined) missing = true;
      else if (missing || version !== compressionSourceVersion(node)) return;
    }
    for (const [id, version] of entry.versions) {
      if (compressionSourceVersion(input.detail.nodes[id]) !== version) return;
    }
    return structuredClone(entry.material);
  }

  clear() {
    this.entries.clear();
  }
}
