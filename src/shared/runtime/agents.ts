// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatAgent } from "../agents/types";

export interface AgentWriteCommand {
  operationId: string;
  expectedRevision: number | null;
  agent: ChatAgent;
}
export interface AgentIdentityCommand {
  operationId: string;
  id: string;
  expectedRevision: number;
}
/** Missing before/after denotes an absent field, distinct from an explicit null. */
export interface AgentPatchCommand extends AgentIdentityCommand {
  edits: { key: string; before?: unknown; after?: unknown }[];
}
export interface AgentWriteReceipt {
  id: string;
  shortId?: string;
  revision: number;
  deleted: boolean;
  trash?: ReturnType<typeof import("../agents/library").batchReceipt>;
}
export interface AgentRepositoryIssue {
  id: string;
  message: string;
}
export interface RetiredAgentBindingsCleanup {
  agents: { name: string; changes: string[] }[];
}
export interface AgentRepositorySnapshot {
  agents: ChatAgent[];
  usage?: Record<string, string>;
  indexedCount: number;
  issues: AgentRepositoryIssue[];
  retiredBindingsCleanup?: RetiredAgentBindingsCleanup;
}
export interface AgentRepositoryRpc {
  "agents.list": { params: null; result: AgentRepositorySnapshot };
  "agents.markUsed": { params: { id: string }; result: string };
  "agents.get": { params: { id: string }; result: ChatAgent | null };
  "agents.patch": { params: AgentPatchCommand; result: ChatAgent };
  "agents.save": { params: AgentWriteCommand; result: AgentWriteReceipt };
  "agents.delete": { params: AgentIdentityCommand; result: AgentWriteReceipt };
  "agents.previewFile": {
    params: { id: string };
    result: { document: ChatAgent; fileHash: string };
  };
  "agents.refreshFile": {
    params: AgentIdentityCommand & { expectedFileHash?: string };
    result: {
      agent: ChatAgent | null;
      missing: boolean;
      removed: false;
      review?: { revision: number; fileHash: string; changes: string[] };
    };
  };
}
export const AGENT_REPOSITORY_METHODS = [
  "agents.list",
  "agents.markUsed",
  "agents.get",
  "agents.patch",
  "agents.save",
  "agents.delete",
  "agents.previewFile",
  "agents.refreshFile",
] as const satisfies readonly (keyof AgentRepositoryRpc)[];
export interface AgentRepositoryTransport {
  call<M extends keyof AgentRepositoryRpc>(
    method: M,
    payload: AgentRepositoryRpc[M]["params"]
  ): Promise<AgentRepositoryRpc[M]["result"]>;
}
export function createAgentRepositoryClient(
  transport: AgentRepositoryTransport
) {
  return {
    list: () => transport.call("agents.list", null),
    markUsed: (id: string) => transport.call("agents.markUsed", { id }),
    get: (id: string) => transport.call("agents.get", { id }),
    patch: (command: AgentPatchCommand) =>
      transport.call("agents.patch", command),
    save: (command: AgentWriteCommand) =>
      transport.call("agents.save", command),
    delete: (command: AgentIdentityCommand) =>
      transport.call("agents.delete", command),
    previewFile: (id: string) => transport.call("agents.previewFile", { id }),
    refreshFile: (
      command: AgentRepositoryRpc["agents.refreshFile"]["params"]
    ) => transport.call("agents.refreshFile", command),
  };
}

/** Host-authored invalidation; Agent documents stay in direct repository replies. */
export const AGENTS_CHANGED_EVENT = "agents://changed";
