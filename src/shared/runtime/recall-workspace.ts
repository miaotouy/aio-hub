// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceConfig } from "../../tools/recall/types/recall-collection";
export interface RecallWorkspaceSnapshot {
  config: WorkspaceConfig;
  revision: string;
  legacy?: { lastActiveBaseId?: string };
}
export interface RecallWorkspaceSave {
  operationId: string;
  expectedRevision: string;
  config: WorkspaceConfig;
}
export interface RecallWorkspaceRpc {
  "recall.readWorkspace": { params: null; result: RecallWorkspaceSnapshot };
  "recall.saveWorkspace": {
    params: RecallWorkspaceSave;
    result: { revision: string };
  };
}
export const RECALL_WORKSPACE_METHODS = [
  "recall.readWorkspace",
  "recall.saveWorkspace",
] as const satisfies readonly (keyof RecallWorkspaceRpc)[];
export function createRecallWorkspaceClient(transport: {
  call<M extends keyof RecallWorkspaceRpc>(
    method: M,
    payload: RecallWorkspaceRpc[M]["params"]
  ): Promise<RecallWorkspaceRpc[M]["result"]>;
}) {
  return {
    read: () => transport.call("recall.readWorkspace", null),
    save: (command: RecallWorkspaceSave) =>
      transport.call("recall.saveWorkspace", command),
  };
}
