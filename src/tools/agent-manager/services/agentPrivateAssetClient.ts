// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import {
  AGENT_ASSET_TOOL,
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_INPUT_DIRECTORY,
  type AgentAssetFileVersion,
  type AgentAssetSourceInfo,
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
import { mkdir, writeFile, remove } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { createModuleLogger } from "@/utils/logger";
const logger = createModuleLogger("agent-manager/asset-inputs");
const query = <T>(method: string, args: ToolArguments) =>
  backendToolsClient.query<T>(AGENT_ASSET_TOOL, method, args);
export async function executeAgentTask<T>(
  toolId: string,
  method: string,
  args: ToolArguments,
  onUnaccepted?: () => Promise<void>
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
    try {
      receipt = await backendToolsClient.findTask(operationId);
    } catch {
      // Acceptance is uncertain; the backend may still be consuming the input.
      throw error;
    }
    if (!receipt) {
      await onUnaccepted?.();
      throw error;
    }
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
// Asset grids mount many previews together; leave runtime request slots for other work.
const assetPathWaiters: (() => void)[] = [];
let activeAssetPaths = 0;
export async function getAgentPrivateAssetPath(agentId: string, path: string) {
  if (activeAssetPaths >= 8)
    await new Promise<void>((resolve) => assetPathWaiters.push(resolve));
  else activeAssetPaths++;
  try {
    return await query<string>("path", { agentId, path });
  } finally {
    const next = assetPathWaiters.shift();
    if (next) next();
    else activeAssetPaths--;
  }
}
export const listAgentPrivateAssets = (agentId: string) =>
  query<AgentPrivateAssetInfo[]>("list", { agentId });
export function collectAgentAsset(input: {
  agentId: string;
  assetId: string;
  group: string;
  name: string;
  description?: string;
}) {
  const { agentId, assetId, group, name, description } = input;
  return executeAgentTask<{ status: "created" | "existing"; ref: string }>(
    AGENT_ASSET_TOOL,
    "collect",
    { agentId, assetId, group, name, ...(description ? { description } : {}) }
  );
}
export const removeAgentPrivateAssets = (
  agentId: string,
  paths: string[],
  expectedVersions?: Readonly<Record<string, string>>
) =>
  executeAgentTask<AgentAssetRemoval>(AGENT_ASSET_TOOL, "remove", {
    agentId,
    paths,
    ...(expectedVersions ? { expectedVersions } : {}),
  });
export const getAgentPrivateAssetVersion = (agentId: string, path: string) =>
  query<string | null>("version", { agentId, path });

export const inspectAgentAssetSource = (fileName: string, path: string) =>
  query<AgentAssetSourceInfo>("inspectSource", {
    fileName,
    source: { kind: "path", path },
  });

export function recycleAgentPrivateAssets(
  agentId: string,
  files: AgentAssetFileVersion[]
) {
  return removeAgentPrivateAssets(
    agentId,
    files.map((file) => file.path),
    Object.fromEntries(files.map(({ path, version }) => [path, version]))
  );
}
/** Native paths pass through; memory input is written once for backend-owned consumption. */
export async function withAssetSource<T>(
  input: Blob | string,
  consume: (
    source: AgentAssetSource,
    discardUnaccepted: () => Promise<void>
  ) => Promise<T>
): Promise<T> {
  if (typeof input === "string")
    return consume({ kind: "path", path: input }, async () => {});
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
  return consume({ kind: "path", path: source }, async () => {
    try {
      await remove(source);
    } catch (error) {
      logger.warn("清理未受理资产暂存失败，将在下次启动时重试", error);
    }
  });
}

export function importAgentPrivateAsset(
  agentId: string,
  fileName: string,
  input: File | string,
  customId?: string,
  sourceVersion?: string
): Promise<AgentPrivateAssetInfo> {
  return withAssetSource(input, (source, discardUnaccepted) =>
    executeAgentTask<AgentPrivateAssetInfo>(
      AGENT_ASSET_TOOL,
      "import",
      {
        agentId,
        fileName,
        ...(customId ? { customId } : {}),
        ...(sourceVersion ? { sourceVersion } : {}),
        source: { ...source },
      },
      discardUnaccepted
    )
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
  return withAssetSource(new Blob(parts), (source, discardUnaccepted) =>
    executeAgentTask<AgentAssetRestoreResult>(
      AGENT_ASSET_TOOL,
      "restore",
      {
        agentId,
        config: snapshot,
        files: files.map((file) => ({ ...file })),
        source: { ...source },
      },
      discardUnaccepted
    )
  );
}
