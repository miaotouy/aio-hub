// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import {
  AGENT_ASSET_DESCRIPTION_TOOL,
  type AssetDescriptionBatchResult,
  type AssetDescriptionBinding,
  type AssetDescriptionResult,
} from "@/shared/runtime/agent-asset-descriptions";
import type { AgentAsset, AssetGroup } from "../../../shared/agents/types";
export { ASSET_DESCRIPTION_TYPE_LABELS } from "@/shared/runtime/agent-asset-descriptions";
export type { AssetDescriptionBinding } from "@/shared/runtime/agent-asset-descriptions";
export interface AssetDescriptionOperation<T> {
  result: Promise<T>;
  cancel(): Promise<void>;
}
export const getAssetDescriptionBindings = () =>
  backendToolsClient.query<AssetDescriptionBinding[]>(
    AGENT_ASSET_DESCRIPTION_TOOL,
    "bindings",
    {}
  );
/** Only explicit cancel stops accepted work. Observer abort releases this window's subscription. */
export function generateAssetDescriptions(
  agentId: string,
  assets: AgentAsset[],
  groups: AssetGroup[],
  signal: AbortSignal,
  onProgress?: (jobs: AssetDescriptionResult[]) => void
): AssetDescriptionOperation<AssetDescriptionBatchResult> {
  const operationId = crypto.randomUUID();
  const args = {
    agentId,
    assets: assets.map(({ id, path, filename, type, mimeType, group }) => ({
      id,
      path,
      filename,
      type,
      ...(mimeType ? { mimeType } : {}),
      ...(group ? { group } : {}),
    })),
    groups: groups.map(({ id, displayName, description }) => ({
      id,
      displayName,
      ...(description ? { description } : {}),
    })),
  };
  // Retain the original operation identity if the acceptance reply was lost.
  const receipt = (async () => {
    signal.throwIfAborted();
    try {
      return await backendToolsClient.submit({
        operationId,
        toolId: AGENT_ASSET_DESCRIPTION_TOOL,
        method: "generate",
        args,
      });
    } catch (error) {
      const accepted = await backendToolsClient
        .findTask(operationId)
        .catch(() => null);
      if (accepted) return accepted;
      throw error;
    }
  })();
  return {
    async cancel() {
      const accepted = await receipt;
      await backendToolsClient.cancel(accepted.id);
    },
    result: (async () => {
      const accepted = await receipt;
      const task = await backendToolsClient.waitForTask(accepted.id, {
        signal,
        onProgress(task) {
          const data = task.progress?.data;
          if (
            data &&
            typeof data === "object" &&
            !Array.isArray(data) &&
            Array.isArray(data.jobs)
          )
            onProgress?.(data.jobs as unknown as AssetDescriptionResult[]);
        },
      });
      if (task.status !== "completed" || task.resultClearedAt !== undefined)
        throw Error(task.error?.message ?? "描述生成已结束，请重试");
      return task.result as unknown as AssetDescriptionBatchResult;
    })(),
  };
}
