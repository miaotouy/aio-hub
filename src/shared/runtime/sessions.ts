// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SnapshotAttemptSummary } from "../chat/contextTrajectory";
import type { SessionTreeMutation } from "../chat/tree";
import type {
  ChatRequestAttemptSnapshot,
  SessionRequestSnapshotFile,
} from "../chat/types/requestSnapshot";
import type { ChatSessionIndex, ChatSessionDetail } from "../chat/session";
import type { HistoryEntry } from "../chat/types/history";
import type { FavoriteFolder } from "../chat/types/persistence";
export type SessionDocument = ChatSessionIndex & ChatSessionDetail;
export interface SessionSnapshot {
  index: ChatSessionIndex;
  detail: ChatSessionDetail;
  contentHash: string;
}
/** Only the wire representation uses references to an earlier committed tree. */
export interface SessionChanges {
  baseHash: string;
  contentHash: string;
  index: ChatSessionIndex;
  detail: Omit<ChatSessionDetail, "nodes" | "history">;
  changed: ChatSessionDetail["nodes"];
  removed: string[];
  history: (
    | { reuse: number }
    | {
        tree: "before" | "after";
        entry: Omit<HistoryEntry, "snapshot" | "deltas">;
      }
    | { entry: HistoryEntry }
  )[];
}
/** The caller supplies an owned, unprojected copy, never the live Vue tree. */
export function expandSessionChanges(
  before: Pick<ChatSessionDetail, "nodes" | "history">,
  update: SessionChanges
): SessionSnapshot {
  const nodes = { ...before.nodes, ...update.changed };
  for (const id of update.removed) delete nodes[id];
  const history = update.history.map((item): HistoryEntry => {
    if ("reuse" in item) return before.history[item.reuse];
    if (!("tree" in item)) return item.entry;
    // Undo snapshots must stay independent of subsequent live edits.
    return {
      ...item.entry,
      isSnapshot: true,
      snapshot: structuredClone(item.tree === "before" ? before.nodes : nodes),
    };
  });
  return {
    index: update.index,
    contentHash: update.contentHash,
    detail: { ...update.detail, nodes, history },
  };
}
export interface SessionObservationHead {
  revision: number;
  deleted: boolean;
  runCount: number;
  activeRunIds: string[];
}
export interface SessionRepositoryIssue {
  id: string;
  source: string;
  message: string;
}
export interface SessionCatalog {
  sessions: ChatSessionIndex[];
  favoriteFolders: FavoriteFolder[];
  folderRevision: number;
  legacySelection: string | null;
  issues: SessionRepositoryIssue[];
}
export interface SessionCommand {
  operationId: string;
  id: string;
  expectedRevision: number;
}
export interface SessionWriteCommand {
  operationId: string;
  expectedRevision: number | null;
  session: SessionDocument;
}
export interface SessionWriteReceipt {
  id: string;
  revision: number;
  deleted: boolean;
  contentHash: string;
}
export interface SessionTreeReceipt extends SessionWriteReceipt {
  targetNodeId?: string;
}
export interface SessionTreeResult {
  receipt: SessionTreeReceipt;
  snapshot: SessionSnapshot | null;
  changes?: SessionChanges;
}
export interface SessionRepositoryRpc {
  "sessions.mutateTree": {
    params: SessionCommand & {
      mutation: SessionTreeMutation;
      baseHash?: string;
    };
    result: SessionTreeResult;
  };
  "sessions.readSnapshotHistory": {
    params: { id: string };
    result: {
      attempts: SnapshotAttemptSummary[];
      detailBytes: number;
      entries: NonNullable<ChatSessionDetail["contextTrajectory"]>;
    };
  };
  "sessions.readSnapshotAttempt": {
    params: { id: string; attemptId: string };
    result: ChatRequestAttemptSnapshot | null;
  };
  "sessions.readSnapshots": {
    params: { id: string };
    result: SessionRequestSnapshotFile | null;
  };
  "sessions.prepareSnapshotCapture": { params: { id: string }; result: string };
  "sessions.reserveSnapshotAttempt": {
    params: { id: string; requestId: string; epoch: string };
    result: number;
  };
  "sessions.saveSnapshotAttempt": {
    params: { attempt: ChatRequestAttemptSnapshot; epoch: string };
    result: null;
  };
  "sessions.clearSnapshots": {
    params: { id: string; operationId: string };
    result: null;
  };
  "sessions.list": { params: null; result: SessionCatalog };
  "sessions.get": {
    params: { id: string; baseHash?: string };
    result: SessionSnapshot | SessionChanges | null;
  };
  "sessions.observeHead": {
    params: { id: string };
    result: SessionObservationHead | null;
  };
  "sessions.importSession": {
    params: SessionWriteCommand;
    result: SessionWriteReceipt;
  };
  "sessions.save": { params: SessionWriteCommand; result: SessionWriteReceipt };
  "sessions.updateIndex": {
    params: SessionCommand & {
      index: ChatSessionIndex;
      /** A sidebar action replaces only the named fields on the current header. */
      fields?: ("name" | "isFavorite" | "favoriteFolderId")[];
    };
    result: SessionWriteReceipt & { previousRevision?: number };
  };
  "sessions.delete": { params: SessionCommand; result: SessionWriteReceipt };
  "sessions.saveFolders": {
    params: {
      operationId: string;
      expectedRevision: number;
      folders: FavoriteFolder[];
    };
    result: { revision: number };
  };
  "sessions.refreshFile": {
    params: SessionCommand;
    result: SessionWriteReceipt;
  };
  "sessions.workspaceFile": {
    params: { id: string; file: string };
    result: { path: string; size: number };
  };
  "sessions.workspace": {
    params: { id?: string; create?: boolean };
    result: string;
  };
  "sessions.materialize": { params: { id: string }; result: string };
  "sessions.reconcile": { params: null; result: SessionCatalog };
  "sessions.diagnostics": { params: null; result: SessionRepositoryIssue[] };
  "sessions.clearQuarantine": { params: null; result: number };
  "sessions.exportRepository": { params: null; result: string };
  "sessions.importRepository": {
    params: { operationId: string; relative: string; merge: boolean };
    result: { sessionCount: number };
  };
}
export const SESSION_REPOSITORY_METHODS = [
  "sessions.mutateTree",
  "sessions.readSnapshots",
  "sessions.readSnapshotHistory",
  "sessions.readSnapshotAttempt",
  "sessions.prepareSnapshotCapture",
  "sessions.reserveSnapshotAttempt",
  "sessions.saveSnapshotAttempt",
  "sessions.clearSnapshots",
  "sessions.list",
  "sessions.get",
  "sessions.observeHead",
  "sessions.save",
  "sessions.importSession",
  "sessions.updateIndex",
  "sessions.delete",
  "sessions.saveFolders",
  "sessions.refreshFile",
  "sessions.workspace",
  "sessions.workspaceFile",
  "sessions.materialize",
  "sessions.reconcile",
  "sessions.diagnostics",
  "sessions.clearQuarantine",
  "sessions.exportRepository",
  "sessions.importRepository",
] as const satisfies readonly (keyof SessionRepositoryRpc)[];
export interface SessionRepositoryTransport {
  call<M extends keyof SessionRepositoryRpc>(
    method: M,
    payload: SessionRepositoryRpc[M]["params"]
  ): Promise<SessionRepositoryRpc[M]["result"]>;
}
export function createSessionRepositoryClient(
  transport: SessionRepositoryTransport
) {
  return {
    mutateTree: (
      command: SessionRepositoryRpc["sessions.mutateTree"]["params"]
    ) => transport.call("sessions.mutateTree", command),
    readSnapshotHistory: (id: string) =>
      transport.call("sessions.readSnapshotHistory", { id }),
    readSnapshotAttempt: (id: string, attemptId: string) =>
      transport.call("sessions.readSnapshotAttempt", { id, attemptId }),
    readSnapshots: (id: string) =>
      transport.call("sessions.readSnapshots", { id }),
    prepareSnapshotCapture: (id: string) =>
      transport.call("sessions.prepareSnapshotCapture", { id }),
    reserveSnapshotAttempt: (id: string, requestId: string, epoch: string) =>
      transport.call("sessions.reserveSnapshotAttempt", {
        id,
        requestId,
        epoch,
      }),
    saveSnapshotAttempt: (attempt: ChatRequestAttemptSnapshot, epoch: string) =>
      transport.call("sessions.saveSnapshotAttempt", { attempt, epoch }),
    clearSnapshots: (id: string, operationId: string = crypto.randomUUID()) =>
      transport.call("sessions.clearSnapshots", { id, operationId }),
    list: () => transport.call("sessions.list", null),
    get: async (id: string) => {
      const value = await transport.call("sessions.get", { id });
      if (value && "baseHash" in value)
        throw new Error("会话首次加载缺少完整内容");
      return value;
    },
    readChanges: (id: string, baseHash: string) =>
      transport.call("sessions.get", { id, baseHash }),
    observeHead: (id: string) => transport.call("sessions.observeHead", { id }),
    importSession: (command: SessionWriteCommand) =>
      transport.call("sessions.importSession", command),
    save: (command: SessionWriteCommand) =>
      transport.call("sessions.save", command),
    updateIndex: (
      command: SessionRepositoryRpc["sessions.updateIndex"]["params"]
    ) => transport.call("sessions.updateIndex", command),
    delete: (command: SessionCommand) =>
      transport.call("sessions.delete", command),
    saveFolders: (
      command: SessionRepositoryRpc["sessions.saveFolders"]["params"]
    ) => transport.call("sessions.saveFolders", command),
    refreshFile: (command: SessionCommand) =>
      transport.call("sessions.refreshFile", command),
    workspaceFile: (id: string, file: string) =>
      transport.call("sessions.workspaceFile", { id, file }),
    workspace: (id?: string, create = false) =>
      transport.call("sessions.workspace", {
        ...(id === undefined ? {} : { id }),
        create,
      }),
    materialize: (id: string) => transport.call("sessions.materialize", { id }),
    reconcile: () => transport.call("sessions.reconcile", null),
    diagnostics: () => transport.call("sessions.diagnostics", null),
    clearQuarantine: () => transport.call("sessions.clearQuarantine", null),
    exportRepository: () => transport.call("sessions.exportRepository", null),
    importRepository: (
      command: SessionRepositoryRpc["sessions.importRepository"]["params"]
    ) => transport.call("sessions.importRepository", command),
  };
}
