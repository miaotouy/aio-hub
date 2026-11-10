// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  BackgroundTaskApprovalRecord,
  BackgroundTaskSnapshot,
} from "../../services/background-tasks/types";
export interface SubAgentTaskSnapshot extends BackgroundTaskSnapshot {
  generationId?: string;
}
export interface SubAgentHistoryQuery {
  limit: number;
  before?: { createdAt: string; taskId: string };
}
export interface SubAgentHistoryPage {
  tasks: SubAgentTaskSnapshot[];
  next?: NonNullable<SubAgentHistoryQuery["before"]>;
}
export interface SubAgentApproval {
  taskId: string;
  approval: import("./tools").ToolApproval;
}
/** Settled audit survives repository export independently of the live tool-task owner. */
export function settledSubAgentApprovals(
  items: readonly SubAgentApproval[]
): BackgroundTaskApprovalRecord[] {
  return items
    .filter((item) => item.approval.status !== "pending")
    .map(({ approval }) => ({
      requestId: approval.id,
      toolId: "",
      methodName: "",
      toolName: approval.title,
      decision: approval.status === "approved" ? "approved" : "rejected",
      origin: approval.audit?.origin ?? "cancelled",
      arbiterEngine: approval.audit?.arbiter?.engine,
      arbiterAction: approval.audit?.arbiter?.action,
      risk: approval.audit?.arbiter?.risk,
      confidence: approval.audit?.arbiter?.confidence,
      riskLevel: approval.audit?.arbiter?.llm?.riskLevel,
      reason: approval.audit?.arbiter?.reason,
      at: new Date(approval.resolvedAt ?? approval.requestedAt).toISOString(),
    }));
}
export interface SubAgentRpc {
  "subAgents.ensureBaseline": { params: null; result: null };
  "subAgents.getApprovals": {
    params: { taskId: string };
    result: SubAgentApproval[];
  };
  "subAgents.listTasks": { params: null; result: SubAgentTaskSnapshot[] };
  "subAgents.taskHistory": {
    params: SubAgentHistoryQuery;
    result: SubAgentHistoryPage;
  };
  "subAgents.getTask": {
    params: { taskId: string };
    result: SubAgentTaskSnapshot;
  };
  "subAgents.cancelTask": {
    params: { taskId: string };
    result: SubAgentTaskSnapshot;
  };
  "subAgents.sendMessage": {
    params: { operationId: string; taskId: string; message: string };
    result: { taskId: string; appended: boolean; nodeId?: string };
  };
}
export const SUB_AGENT_METHODS = [
  "subAgents.ensureBaseline",
  "subAgents.getApprovals",
  "subAgents.listTasks",
  "subAgents.taskHistory",
  "subAgents.getTask",
  "subAgents.cancelTask",
  "subAgents.sendMessage",
] as const satisfies readonly (keyof SubAgentRpc)[];
export function createSubAgentClient(transport: {
  call<M extends keyof SubAgentRpc>(
    method: M,
    payload: SubAgentRpc[M]["params"]
  ): Promise<SubAgentRpc[M]["result"]>;
}) {
  return {
    ensureBaseline: () => transport.call("subAgents.ensureBaseline", null),
    approvals: (taskId: string) =>
      transport.call("subAgents.getApprovals", { taskId }),
    list: () => transport.call("subAgents.listTasks", null),
    history: (query: SubAgentHistoryQuery) =>
      transport.call("subAgents.taskHistory", query),
    get: (taskId: string) => transport.call("subAgents.getTask", { taskId }),
    cancel: (taskId: string) =>
      transport.call("subAgents.cancelTask", { taskId }),
    sendMessage: (command: SubAgentRpc["subAgents.sendMessage"]["params"]) =>
      transport.call("subAgents.sendMessage", command),
  };
}
