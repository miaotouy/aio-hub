// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
import { isAgentId } from "@/shared/agents/identity";
import { backendAgentsClient } from "@/services/backend-agents-client";
import { getAppConfigDir } from "@/utils/appPath";
import { join } from "@/platform/native/path";
import { changedAgentFields } from "@/shared/agents/config-merge";
import type {
  AgentPatchCommand,
  AgentWriteCommand,
  AgentWriteReceipt,
} from "@/shared/runtime/agents";
import type { ChatAgent } from "../../../../shared/agents/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const pendingWrites = new Map<
  string,
  { fingerprint: string; command: AgentWriteCommand | AgentPatchCommand }
>();
const errorHandler = createModuleErrorHandler("agent-manager/storage");
/** This adapter carries the draft's own revision. Reads never advance another draft's baseline. */
export function useAgentStorage() {
  async function getAgentDirPath(id: string) {
    if (!isAgentId(id)) throw new Error("智能体标识无效");
    return join(await getAppConfigDir(), "agent-manager", "agents", id);
  }
  async function getAgentConfigPath(id: string) {
    return join(await getAgentDirPath(id), "agent.json");
  }
  const loadAgent = (id: string) => backendAgentsClient.get(id);
  const loadAgentsState = () => backendAgentsClient.list();
  const loadAgentsAll = async () => (await loadAgentsState()).agents;
  const loadAgentsIndex = async () => ({
    agents: (await loadAgentsState()).agents,
  });
  async function persistAgent(
    agent: ChatAgent,
    base?: ChatAgent
  ): Promise<AgentWriteReceipt & { saved?: ChatAgent }> {
    const snapshot = JSON.parse(JSON.stringify(agent)) as ChatAgent;
    const expectedRevision = agent.repositoryRevision;
    const input =
      base &&
      base.id === agent.id &&
      expectedRevision !== undefined &&
      base.repositoryRevision === expectedRevision
        ? {
            id: agent.id,
            expectedRevision,
            edits: changedAgentFields(base, snapshot).map((key) => ({
              key,
              before: base[key as keyof ChatAgent],
              after: snapshot[key as keyof ChatAgent],
            })),
          }
        : { agent: snapshot, expectedRevision: expectedRevision ?? null };
    const fingerprint = stableJson(input as unknown as JsonValue);
    let pending = pendingWrites.get(agent.id);
    if (!pending || pending.fingerprint !== fingerprint) {
      pending = {
        fingerprint,
        command: { ...input, operationId: crypto.randomUUID() },
      };
      pendingWrites.set(agent.id, pending);
    }
    const { command } = pending;
    const send = async () => {
      if ("agent" in command) return backendAgentsClient.save(command);
      const saved = await backendAgentsClient.patch(command);
      return {
        id: saved.id,
        revision: saved.repositoryRevision!,
        shortId: saved.shortId,
        deleted: false,
        saved,
      };
    };
    // Replay the original request when the worker accepts it but loses the reply.
    const receipt = await send().catch((error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "RUNTIME_TRANSPORT_FAILED" &&
        "retryable" in error &&
        error.retryable === true
      )
        return send();
      throw error;
    });
    if (pendingWrites.get(agent.id) === pending) pendingWrites.delete(agent.id);
    agent.repositoryRevision = receipt.revision;
    if (receipt.shortId) agent.shortId = receipt.shortId;
    return receipt;
  }
  async function saveAgent(agent: ChatAgent, _forceWrite = false) {
    return persistAgent(agent);
  }
  async function saveAgents(agents: ChatAgent[]) {
    for (const agent of agents)
      if (agent.parameters !== undefined) await persistAgent(agent);
  }
  async function deleteAgent(id: string, expectedRevision?: number) {
    if (expectedRevision === undefined)
      throw new Error("请重新加载智能体后删除");
    return backendAgentsClient.delete({
      id,
      expectedRevision,
      operationId: crypto.randomUUID(),
    });
  }
  async function refreshAgentFromFile(
    id: string,
    expectedRevision?: number,
    expectedFileHash?: string
  ) {
    if (expectedRevision === undefined)
      throw new Error("请重新加载智能体后刷新配置");
    return backendAgentsClient.refreshFile({
      id,
      ...(expectedFileHash ? { expectedFileHash } : {}),
      expectedRevision,
      operationId: crypto.randomUUID(),
    });
  }
  function createDebouncedSave(delay = 500) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (agents: ChatAgent[]) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void saveAgents(agents).catch((error) =>
          errorHandler.handle(error, {
            userMessage: "保存智能体失败，请保留草稿并重试",
          })
        );
      }, delay);
    };
  }
  return {
    markUsed: backendAgentsClient.markUsed,
    loadAgent,
    loadAgentsState,
    loadAgentsAll,
    loadAgents: loadAgentsAll,
    loadAgentsIndex,
    persistAgent,
    saveAgent,
    saveAgents,
    deleteAgent,
    refreshAgentFromFile,
    createDebouncedSave,
    getAgentDirPath,
    getAgentConfigPath,
  };
}
