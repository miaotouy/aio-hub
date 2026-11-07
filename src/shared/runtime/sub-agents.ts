// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { BackgroundTaskSnapshot } from "../../services/background-tasks/types";
export interface SubAgentTaskSnapshot extends BackgroundTaskSnapshot {
  generationId?: string;
}
export interface SubAgentApproval {
  taskId: string;
  approval: import("./tools").ToolApproval;
}
export interface SubAgentRpc {
  "subAgents.ensureBaseline": { params: null; result: null };
  "subAgents.getApprovals": {
    params: { taskId: string };
    result: SubAgentApproval[];
  };
  "subAgents.listTasks": { params: null; result: SubAgentTaskSnapshot[] };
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
    get: (taskId: string) => transport.call("subAgents.getTask", { taskId }),
    cancel: (taskId: string) =>
      transport.call("subAgents.cancelTask", { taskId }),
    sendMessage: (command: SubAgentRpc["subAgents.sendMessage"]["params"]) =>
      transport.call("subAgents.sendMessage", command),
  };
}
