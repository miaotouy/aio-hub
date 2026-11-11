// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import {
  AGENT_ASSET_TOOL,
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_INPUT_DIRECTORY,
  type AgentAssetRestoreResult,
  type AgentAssetRestoreFile,
  type AgentPrivateAssetInfo,
  type AgentAssetRemoval,
  type AgentAssetSource,
} from "@/shared/runtime/agent-assets";
import type {
  JsonValue,
  ToolArguments,
  ToolTaskSnapshot,
} from "@/shared/runtime/tools";
import { mkdir, writeFile } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
const query = <T>(method: string, args: ToolArguments) =>
  backendToolsClient.query<T>(AGENT_ASSET_TOOL, method, args);
export async function executeAgentTask<T>(
  toolId: string,
  method: string,
  args: ToolArguments
): Promise<T> {
  const operationId = crypto.randomUUID();
  let receipt: ToolTaskSnapshot | null;
  try {
    receipt = await backendToolsClient.submit({
      operationId,
      toolId,
      method,
      args,
    });
  } catch (error) {
    receipt = await backendToolsClient.findTask(operationId).catch(() => null);
    if (!receipt) throw error;
  }
  let task = await backendToolsClient.waitForTask(receipt.id);
  if (task.status === "cancelled") {
    await backendToolsClient.cancelAndDrain(receipt.id);
    task = await backendToolsClient.waitForTask(receipt.id);
  }
  if (task.status !== "completed" || task.resultClearedAt !== undefined)
    throw Object.assign(
      Error(task.error?.message ?? "后台操作已结束，请在后台任务查看详情"),
      { code: task.error?.code, details: task.result }
    );
  return task.result as T;
}
export const getAgentPrivateAssetPath = (agentId: string, path: string) =>
  query<string>("path", { agentId, path });
export const listAgentPrivateAssets = (agentId: string) =>
  query<AgentPrivateAssetInfo[]>("list", { agentId });
export const removeAgentPrivateAssets = (agentId: string, paths: string[]) =>
  executeAgentTask<AgentAssetRemoval>(AGENT_ASSET_TOOL, "remove", {
    agentId,
    paths,
  });
/** Native paths pass through; memory input is written once for backend-owned consumption. */
export async function withAssetSource<T>(
  input: Blob | string,
  consume: (source: AgentAssetSource) => Promise<T>
): Promise<T> {
  if (typeof input === "string") return consume({ kind: "path", path: input });
  if (input.size > AGENT_ASSET_MAX_BYTES) throw Error("资产需在 256 MiB 以内");
  // Wait for startup sweeping before placing this window's first private input.
  await backendToolsClient.list();
  const directory = await join(
    await getAppConfigDir(),
    AGENT_ASSET_INPUT_DIRECTORY
  );
  await mkdir(directory, { recursive: true });
  const source = await join(directory, crypto.randomUUID() + ".bin");
  await writeFile(source, new Uint8Array(await input.arrayBuffer()), {
    createNew: true,
  });
  return consume({ kind: "path", path: source });
}

export function importAgentPrivateAsset(
  agentId: string,
  fileName: string,
  input: File | string,
  customId?: string
): Promise<AgentPrivateAssetInfo> {
  return withAssetSource(input, (source) =>
    executeAgentTask<AgentPrivateAssetInfo>(AGENT_ASSET_TOOL, "import", {
      agentId,
      fileName,
      ...(customId ? { customId } : {}),
      source: { ...source },
    })
  );
}
/** Only transient byte preparation happens in the window. The backend selects and publishes resource members. */
export async function restoreAgentPrivateAssets(
  agentId: string,
  config: object,
  assets: Record<string, ArrayBuffer>
): Promise<AgentAssetRestoreResult> {
  const snapshot = JSON.parse(JSON.stringify(config)) as JsonValue;
  const files: AgentAssetRestoreFile[] = [],
    parts: ArrayBuffer[] = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(assets)) {
    files.push({
      path: name.replace(/\\/g, "/"),
      offset,
      size: bytes.byteLength,
    });
    parts.push(bytes);
    offset += bytes.byteLength;
  }
  if (files.length > 4096 || offset > AGENT_ASSET_MAX_BYTES)
    throw Error("导入资产需在 4096 个文件、256 MiB 以内");
  return withAssetSource(new Blob(parts), (source) =>
    executeAgentTask<AgentAssetRestoreResult>(AGENT_ASSET_TOOL, "restore", {
      agentId,
      config: snapshot,
      files: files.map((file) => ({ ...file })),
      source: { ...source },
    })
  );
}
