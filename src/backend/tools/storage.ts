// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type {
  ToolRuntimeSettings,
  ToolTaskHistoryQuery,
  ToolTaskHistoryPage,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
export interface StoredToolTask {
  fingerprint: string;
  snapshot: ToolTaskSnapshot;
  admission?: import("./agent-policy").AgentToolAdmission;
}
export interface ToolRuntimeState {
  version: 1;
  settings: ToolRuntimeSettings & {
    /** This device's Agent grants, excluded from Agent presets and general settings RPCs. */
    processPermissions?: Record<
      string,
      import("../../shared/runtime/process-permissions").ProcessPermissions
    >;
  };
  tasks: StoredToolTask[];
}
export interface ChatTaskHistoryScope {
  sessionId: string;
  agentId: string;
  methods: readonly string[];
}
export interface ToolRuntimeStorage {
  read(): Promise<unknown>;
  /** Omitted taskIds replaces hot records while retaining archives; an empty list updates settings only. */
  write(state: ToolRuntimeState, taskIds?: readonly string[]): Promise<void>;
  findTask(
    key: { id: string } | { operationId: string }
  ): Promise<StoredToolTask | undefined>;
  history(query: ToolTaskHistoryQuery, scope?: ChatTaskHistoryScope): Promise<ToolTaskHistoryPage>;
  project(filter: {
    toolId?: string;
    generationId?: string;
    results?: boolean;
    /** Retains a saved audit boundary even when its task belongs to another tool. */
    includeId?: string;
  }): Promise<ToolTaskSnapshot[]>;
  /** Marks terminal records cold without deleting receipts, admission or results. */
  archive(ids: readonly string[], at: number): Promise<void>;
  /** Removes only the result body atomically with its durable marker; validation runs before mutation. */
  clearResult(
    id: string,
    at: number,
    check: (record: StoredToolTask) => void
  ): Promise<{ record: StoredToolTask; changed: boolean }>;
  /** Real database stores prepare a private file before the shared synchronous capture point. */
  prepareSnapshot?(
    relative?: string
  ): Promise<
    import("../repository-archive/snapshot").PreparedRepositorySnapshot
  >;
  withRestore?<T>(
    relative: string,
    merge: boolean,
    validate: (value: ToolRuntimeState) => void,
    action: (
      companion: import("../repository-archive/restore").RepositoryRestoreCompanion
    ) => Promise<T>
  ): Promise<T>;
  storageUsage?(compact: boolean): Promise<{
    before: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
    after: import("../../shared/runtime/repository-storage").DatabaseStorageUsage;
  }>;
  close?(): Promise<void>;
}
