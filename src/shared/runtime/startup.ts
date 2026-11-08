// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export interface StartupTaskState {
  enabled: boolean;
  consecutiveFailures: number;
  lastError?: string;
  autoDisabled?: boolean;
}
export interface StartupExecution {
  id: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  startedAt: number;
  duration: number;
  error?: string;
}
export interface StartupTaskView {
  id: string;
  label: string;
  description?: string;
  revision: string;
  state: StartupTaskState;
  execution?: StartupExecution;
}
export interface StartupSnapshot {
  generation: string;
  tasks: StartupTaskView[];
}
export interface StartupEnableCommand {
  id: string;
  operationId: string;
  expectedRevision: string;
  enabled: boolean;
}
export interface StartupRpc {
  "startup.read": { params: null; result: StartupSnapshot };
  "startup.setEnabled": {
    params: StartupEnableCommand;
    result: StartupSnapshot;
  };
}
export const STARTUP_METHODS = ["startup.read", "startup.setEnabled"] as const;
