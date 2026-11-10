// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { QuickActionSet } from "../quick-actions/types";
export interface QuickActionSnapshot {
  revision: string;
  sets: QuickActionSet[];
}
export interface QuickActionMutation {
  operationId: string;
  upserts: Array<{ expectedRevision: string | null; set: QuickActionSet }>;
  deletes: Array<{ id: string; expectedRevision: string }>;
}
export interface QuickActionReceipt {
  revision: string;
  sets: Array<{ id: string; revision: string | null }>;
}
export interface QuickActionsRpc {
  "quickActions.read": { params: null; result: QuickActionSnapshot };
  "quickActions.mutate": {
    params: QuickActionMutation;
    result: QuickActionReceipt;
  };
}
export const QUICK_ACTION_METHODS = [
  "quickActions.read",
  "quickActions.mutate",
] as const satisfies readonly (keyof QuickActionsRpc)[];
export const QUICK_ACTIONS_CHANGED_EVENT = "quick-actions://changed";
export function createQuickActionsClient(transport: {
  call<M extends keyof QuickActionsRpc>(
    method: M,
    payload: QuickActionsRpc[M]["params"]
  ): Promise<QuickActionsRpc[M]["result"]>;
}) {
  return {
    read: () => transport.call("quickActions.read", null),
    mutate: (command: QuickActionMutation) =>
      transport.call("quickActions.mutate", command),
  };
}
