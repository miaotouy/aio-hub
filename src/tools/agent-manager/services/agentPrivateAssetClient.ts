// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "@/services/backend-tools-client";
import {
  AGENT_ASSET_TOOL,
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_CHUNK_BYTES,
  type AgentPrivateAssetInfo,
  type AgentAssetRemoval,
  type AgentAssetUpload,
  type AgentAssetSource,
} from "@/shared/runtime/agent-assets";
import type {
  JsonValue,
  ToolArguments,
  ToolTaskSnapshot,
} from "@/shared/runtime/tools";
const query = <T>(method: string, args: ToolArguments) =>
  backendToolsClient.query<T>(AGENT_ASSET_TOOL, method, args);
async function execute<T>(method: string, args: ToolArguments): Promise<T> {
  const operationId = crypto.randomUUID();
  let receipt: ToolTaskSnapshot | null;
  try {
    receipt = await backendToolsClient.submit({
      operationId,
      toolId: AGENT_ASSET_TOOL,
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
      Error(task.error?.message ?? "资产操作已结束，请在后台任务查看详情"),
      { code: task.error?.code, details: task.result }
    );
  return task.result as T;
}
const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
};
export const getAgentPrivateAssetPath = (agentId: string, path: string) =>
  query<string>("path", { agentId, path });
export const listAgentPrivateAssets = (agentId: string) =>
  query<AgentPrivateAssetInfo[]>("list", { agentId });
export const removeAgentPrivateAssets = (agentId: string, paths: string[]) =>
  execute<AgentAssetRemoval>("remove", { agentId, paths });
/** File objects stay window input; bounded chunks feed a process-owned transient upload reservation. */
export async function importAgentPrivateAsset(
  agentId: string,
  fileName: string,
  input: File | string,
  customId?: string
): Promise<AgentPrivateAssetInfo> {
  let token: string | undefined;
  let handedOff = false;
  try {
    let source: AgentAssetSource;
    if (typeof input === "string") source = { kind: "path", path: input };
    else {
      if (input.size > AGENT_ASSET_MAX_BYTES)
        throw Error("资产需在 256 MiB 以内");
      const upload = await query<AgentAssetUpload>("beginUpload", {
        agentId,
        fileName,
        size: input.size,
      });
      token = upload.token;
      for (
        let offset = 0;
        offset < input.size;
        offset += AGENT_ASSET_CHUNK_BYTES
      ) {
        const bytes = new Uint8Array(
          await input
            .slice(offset, offset + AGENT_ASSET_CHUNK_BYTES)
            .arrayBuffer()
        );
        const args = { agentId, token, offset, data: base64(bytes) };
        let accepted: { offset: number };
        try {
          accepted = await query("appendUpload", args);
        } catch {
          accepted = await query("appendUpload", args);
        }
        if (accepted.offset !== offset + bytes.byteLength)
          throw Error("上传进度已变化，请重新选择文件");
      }
      source = { kind: "upload", token };
    }
    handedOff = true;
    return await execute<AgentPrivateAssetInfo>("import", {
      agentId,
      fileName,
      ...(customId ? { customId } : {}),
      source: { ...source },
    });
  } finally {
    if (token && !handedOff)
      await query<JsonValue>("discardUpload", { agentId, token }).catch(
        () => {}
      );
  }
}
