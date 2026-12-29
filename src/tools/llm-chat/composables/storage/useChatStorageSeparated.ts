// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Renderer command/projection adapter. Bun owns session content and acceptance. */
import { toRaw } from "vue";
import { isEqual } from "lodash-es";
import {
  sessionReadBase,
  rememberReadBase,
  runtimeDraft,
  applyRuntimeDetail,
  copySessionData,
} from "./runtimeSessionView";
import { useDebounceFn } from "@vueuse/core";
import { backendSessionsClient as client } from "@/services/backend-sessions-client";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "@/shared/chat/session";
import type {
  SessionCatalog,
  SessionChanges,
  SessionDocument,
  SessionSnapshot,
} from "@/shared/runtime/sessions";
import { expandSessionChanges } from "@/shared/runtime/sessions";
import { stableJson } from "@/shared/runtime/json";
import { calculateHash } from "@/utils/hash";
import type { JsonValue } from "@/shared/runtime/tools";
import type { SessionTreeMutation } from "@/shared/chat/tree";
import { BranchNavigator } from "../../utils/BranchNavigator";
import { sessionViews } from "./sessionViews";
import type {
  FavoriteFolder,
  RecoveryState,
  SessionsIndex,
} from "../../../../shared/chat/types/persistence";
import { getAppConfigDir } from "@/utils/appPath";
import { join } from "@/platform/native/path";
export type { FavoriteFolder } from "../../../../shared/chat/types/persistence";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(toRaw(value)));
const key = (value: unknown) => stableJson(value as JsonValue);
// Existing sessions take their undo stack from the repository. Only creation
// and explicit import can supply history, including a history-only restore.
function savePayload(
  session: SessionDocument,
  expectedRevision: number | null
) {
  return expectedRevision === null
    ? session
    : { ...session, history: [], historyIndex: -1 };
}
const contentKey = async (session: SessionDocument) => {
  const {
    updatedAt: _updatedAt,
    history: _history,
    historyIndex: _historyIndex,
    ...value
  } = session;
  return calculateHash(key(value));
};
let catalog: SessionCatalog | undefined;
const folderDraftRevisions = new WeakMap<FavoriteFolder[], number>();
const folderBridges = new Map<number, number>();
let recovery: RecoveryState = {
  status: "ready",
  failedSessionCount: 0,
  scannedSessionCount: 0,
};
const queues = new Map<string, Promise<unknown>>();
const deleted = new Set<string>();
const lastRead = new Map<string, number>();
const baselines = new Map<string, string>();
function rememberBaseline(id: string, revision: number, hash: string) {
  baselines.set(`${id}:${revision}`, hash);
  // Retain hashes, never a serialized full-tree copy for every stream checkpoint.
  if (baselines.size > 1024) baselines.delete(baselines.keys().next().value!);
}
// Keep an immutable command until its acknowledgement is observed. A later
// edit first resolves the preceding command, then uses that draft's new baseline.
interface PendingWrite {
  action: () => Promise<void>;
  kind: string;
  tree?: {
    detail: ChatSessionDetail;
    mutation: SessionTreeMutation;
    operation?: object;
  };
  uncertain?: boolean;
  acknowledged?: boolean;
}
const pending = new Map<string, PendingWrite>();
const acknowledgedTreeOperations = new WeakSet<object>();
async function flushPending(scope: string): Promise<PendingWrite | undefined> {
  const attempt = pending.get(scope);
  if (!attempt) return;
  try {
    await attempt.action();
  } catch (error) {
    const code = (error as { code?: string })?.code;
    // A structured domain rejection proves the command was not accepted.
    // Transport failures keep their operation id until the receipt is observed.
    if (code && /^(SESSION_|INVALID_|FRAME_TOO_LARGE$)/.test(code))
      pending.delete(scope);
    else attempt.uncertain = true;
    throw error;
  }
  pending.delete(scope);
  attempt.acknowledged = true;
  if (attempt.tree?.operation)
    acknowledgedTreeOperations.add(attempt.tree.operation);
  return attempt;
}
async function submit(
  scope: string,
  attempt: () => Promise<void>,
  kind = "write",
  tree?: PendingWrite["tree"]
) {
  pending.set(scope, { action: attempt, kind, tree });
  await flushPending(scope);
}
// Only this client's acknowledged metadata writes may advance an associated content draft.
const metadataBridges = new Map<string, number>();
const treeProjections = new WeakMap<
  ChatSessionDetail,
  { revision: number; hash: string }
>();
function enqueue<T>(id: string, action: () => Promise<T>): Promise<T> {
  const job = (queues.get(id) ?? Promise.resolve())
    .catch(() => {})
    .then(action);
  queues.set(id, job);
  void job
    .finally(() => {
      if (queues.get(id) === job) queues.delete(id);
    })
    .catch(() => {});
  return job;
}
function acceptCatalog(value: SessionCatalog) {
  folderDraftRevisions.set(toRaw(value.favoriteFolders), value.folderRevision);
  catalog = clone(value);
  recovery = {
    status: "ready",
    failedSessionCount: value.issues.filter((issue) => issue.id !== "index")
      .length,
    scannedSessionCount: value.sessions.length + value.issues.length,
  };
  return value;
}
async function list() {
  return acceptCatalog(await client.list());
}
function contentBaseline(
  index: ChatSessionIndex,
  detail: ChatSessionDetail
): number | null {
  let revision = detail.repositoryRevision ?? index.repositoryRevision ?? null;
  while (revision !== null && revision !== index.repositoryRevision) {
    const next = metadataBridges.get(`${index.id}:${revision}`);
    if (!next || next <= revision) break;
    revision = next;
  }
  return revision;
}
async function persistSession(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  _selection?: string | null,
  importing = false
): Promise<void> {
  sessionViews.remember(detail);
  return enqueue(index.id, async () => {
    const recovered = await flushPending(index.id);
    if (!importing && recovered?.tree?.detail === toRaw(detail)) return;
    if (!importing && deleted.has(index.id))
      throw Object.assign(new Error("会话已删除，请选择其他会话"), {
        code: "SESSION_NOT_FOUND",
      });
    // Pair the snapshot and its revision after earlier projections have applied.
    const snapshot = runtimeDraft(index, detail);
    const expectedRevision = contentBaseline(index, detail);
    const serialized = await contentKey(snapshot);
    if (
      !importing &&
      expectedRevision !== null &&
      baselines.get(`${index.id}:${expectedRevision}`) === serialized
    )
      return;
    const command = {
      operationId: crypto.randomUUID(),
      expectedRevision,
      session: importing ? snapshot : savePayload(snapshot, expectedRevision),
    };
    await submit(index.id, async () => {
      const receipt = await (importing
        ? client.importSession(command)
        : client.save(command));
      deleted.delete(index.id);
      if (importing) {
        const { requestSnapshots } =
          await import("../../services/requestSnapshots");
        requestSnapshots.invalidateRestored(index.id);
      }
      // A newer read never advances an older editor. Only this draft's receipt does.
      index.repositoryRevision = receipt.revision;
      detail.repositoryRevision = receipt.revision;
      rememberBaseline(index.id, receipt.revision, serialized);
      lastRead.set(index.id, receipt.revision);
    });
  });
}
function draftChanged(): never {
  throw Object.assign(
    new Error("操作期间出现了新的本地修改，请确认当前内容后重试"),
    { code: "SESSION_DRAFT_CHANGED" }
  );
}
async function mutateTree(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  mutation: SessionTreeMutation,
  operation?: object
): Promise<void> {
  let snapshot = runtimeDraft(index, detail);
  const intent = clone(mutation);
  const draft = toRaw(detail);
  // Controls without an editor token retry a matching failure already visible
  // to this draft. Actions queued while the original command runs are new.
  const previous = pending.get(index.id);
  const retry =
    !operation &&
    previous?.uncertain &&
    previous.tree?.detail === draft &&
    !previous.tree.operation &&
    isEqual(previous.tree.mutation, intent)
      ? previous
      : undefined;
  return enqueue(index.id, async () => {
    const alreadyAccepted = () =>
      operation
        ? acknowledgedTreeOperations.has(operation)
        : retry?.acknowledged;
    if (alreadyAccepted()) return;
    await flushPending(index.id);
    if (alreadyAccepted()) return;
    let serialized = await contentKey(snapshot);
    const matchesDraft = (current: SessionDocument) =>
      isEqual(snapshot, { ...current, updatedAt: snapshot.updatedAt });
    const latest = runtimeDraft(index, detail);
    const rebasing = !matchesDraft(latest);
    if (rebasing) {
      const current = await contentKey(latest);
      const ownProjection = treeProjections.get(toRaw(detail));
      const revision = contentBaseline(index, detail);
      const localEdit = ["edit", "branch", "branchFromEdit"].includes(
        intent.kind
      );
      if (
        !(localEdit && baselines.get(index.id + ":" + revision) === current) &&
        (!ownProjection ||
          ownProjection.revision !== revision ||
          ownProjection.hash !== current)
      )
        draftChanged();
      // Consecutive queued Undo/edits may follow this draft's own accepted
      // command, while unrelated reads and streaming edits retain their baseline.
      snapshot = latest;
      serialized = current;
    }
    let expectedRevision = contentBaseline(index, detail);
    const checkpointNeeded =
      expectedRevision === null ||
      baselines.get(index.id + ":" + expectedRevision) !== serialized;
    if (checkpointNeeded) {
      const checkpoint = {
        operationId: crypto.randomUUID(),
        expectedRevision,
        session: savePayload(snapshot, expectedRevision),
      };
      await submit(index.id, async () => {
        const receipt = await client.save(checkpoint);
        index.repositoryRevision = detail.repositoryRevision = receipt.revision;
        lastRead.set(index.id, receipt.revision);
        rememberBaseline(index.id, receipt.revision, serialized);
      });
      expectedRevision = contentBaseline(index, detail);
    }
    // Only a rebase or a checkpoint yielded since the comparison above.
    if (
      (rebasing || checkpointNeeded) &&
      !matchesDraft(runtimeDraft(index, detail))
    )
      draftChanged();
    const baseHash = checkpointNeeded ? undefined : sessionReadBase(detail);
    const command = {
      operationId: crypto.randomUUID(),
      id: index.id,
      expectedRevision: expectedRevision!,
      mutation: intent,
      ...(baseHash ? { baseHash } : {}),
    };
    await submit(
      index.id,
      async () => {
        const result = await client.mutateTree(command);
        // The write is already durable. A later checkpoint can overtake the
        // receipt; adopt the latest projection without executing the edit twice.
        const next =
          result.changes && result.changes.baseHash === baseHash
            ? expandSessionChanges(snapshot, result.changes)
            : (result.snapshot ?? (await client.get(index.id)));
        if (!next || next.index.repositoryRevision! < result.receipt.revision)
          throw Object.assign(new Error("操作已保存，等待同步最新会话"), {
            code: "SESSION_REVISION_CONFLICT",
          });
        if (!matchesDraft(runtimeDraft(index, detail))) draftChanged();
        sessionViews.remember(detail);
        const revision = next.index.repositoryRevision!;
        // Retain each object's identity for callers holding the current draft.
        const oldNodes = detail.nodes;
        let readingLeaf = detail.activeLeafId;
        while (
          !next.detail.nodes[readingLeaf] &&
          oldNodes[readingLeaf]?.parentId
        )
          readingLeaf = oldNodes[readingLeaf].parentId!;
        sessionViews.restore(next.detail);
        if (next.detail.nodes[readingLeaf])
          next.detail.activeLeafId = readingLeaf;
        if (
          (intent.kind === "branch" || intent.kind === "branchFromEdit") &&
          result.receipt.targetNodeId
        ) {
          next.detail.activeLeafId = result.receipt.targetNodeId;
          BranchNavigator.updateSelectionMemory(
            next.detail,
            result.receipt.targetNodeId
          );
        }
        for (const field of Object.keys(detail))
          if (!Object.prototype.hasOwnProperty.call(next.detail, field))
            delete (detail as unknown as Record<string, unknown>)[field];
        Object.assign(detail, next.detail);
        Object.assign(index, next.index);
        rememberReadBase(detail, next.contentHash);
        sessionViews.remember(detail);
        const acceptedKey = await contentKey(
          runtimeDraft(next.index, next.detail)
        );
        rememberBaseline(index.id, revision, acceptedKey);
        lastRead.set(index.id, revision);
        treeProjections.set(toRaw(detail), {
          revision,
          hash: acceptedKey,
        });
      },
      "tree",
      { detail: draft, mutation: intent, operation }
    );
  });
}
async function loadSession(id: string, reload = false) {
  if (reload) {
    await enqueue(id, async () => {
      if ((await flushPending(id))?.kind === "refresh") return;
      const revision = lastRead.get(id);
      if (revision === undefined)
        throw new Error("请先加载会话后再导入文件修改");
      const command = {
        id,
        operationId: crypto.randomUUID(),
        expectedRevision: revision,
      };
      await submit(
        id,
        async () => {
          try {
            const receipt = await client.refreshFile(command);
            lastRead.set(id, receipt.revision);
          } catch (error) {
            // Sessions live in the repository. An editable JSON exists only after
            // opening it explicitly; its absence still permits reloading saved content.
            if ((error as { code?: string })?.code !== "SESSION_FILE_MISSING")
              throw error;
          }
        },
        "refresh"
      );
    });
  }
  const value = await client.get(id);
  if (!value) return null;
  deleted.delete(id);
  lastRead.set(id, value.index.repositoryRevision!);
  rememberBaseline(
    id,
    value.index.repositoryRevision!,
    await contentKey(runtimeDraft(value.index, value.detail))
  );
  sessionViews.restore(value.detail);
  rememberReadBase(value.detail, value.contentHash);
  return { index: value.index, detail: value.detail };
}

export type SessionProjection =
  | (Pick<SessionSnapshot, "index" | "detail"> & { contentHash?: string })
  | SessionChanges;
/** Adopt accepted backend content only while this draft still matches its own baseline. */
async function applyRuntimeSession(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  incoming: SessionProjection,
  signal?: AbortSignal
): Promise<boolean> {
  return enqueue(index.id, async () => {
    signal?.throwIfAborted();
    // Resolve this window's uncertain command first; an observation never abandons it.
    await flushPending(index.id);
    if (
      "baseHash" in incoming &&
      incoming.baseHash !== sessionReadBase(detail)
    ) {
      const latest = await client.get(index.id);
      if (!latest) return false;
      incoming = latest;
    }
    return adoptSnapshot(index, detail, incoming, signal);
  });
}

async function adoptSnapshot(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  incoming: SessionProjection,
  signal?: AbortSignal
): Promise<boolean> {
  const revision = contentBaseline(index, detail);
  const nextRevision = incoming.index.repositoryRevision!;
  if (
    incoming.index.id !== index.id ||
    incoming.detail.id !== detail.id ||
    revision === null ||
    nextRevision < revision
  )
    return false;
  const before = runtimeDraft(index, detail);
  const original = await contentKey(before);
  if (baselines.get(index.id + ":" + revision) !== original) return false;
  if ("baseHash" in incoming) incoming = expandSessionChanges(before, incoming);
  // Hashing yields: a user edit made while waiting must remain in this draft.
  const accepted = await contentKey(
    runtimeDraft(incoming.index, incoming.detail)
  );
  signal?.throwIfAborted();
  if (!isEqual(before, runtimeDraft(index, detail))) return false;
  sessionViews.remember(detail);
  applyRuntimeDetail(detail, copySessionData(incoming.detail), true, true);
  sessionViews.remember(detail);
  Object.assign(index, clone(incoming.index));
  rememberReadBase(detail, incoming.contentHash);
  lastRead.set(index.id, nextRevision);
  rememberBaseline(index.id, nextRevision, accepted);
  return true;
}

type SidebarChanges = Partial<
  Pick<ChatSessionIndex, "name" | "isFavorite" | "favoriteFolderId">
>;

function patchSessionIndex(
  index: ChatSessionIndex,
  detail: ChatSessionDetail | undefined,
  changes: SidebarChanges
) {
  return enqueue(index.id, async () => {
    await flushPending(index.id);
    const revision = index.repositoryRevision;
    if (!revision) throw new Error("请先保存会话");
    const command = {
      id: index.id,
      operationId: crypto.randomUUID(),
      expectedRevision: revision,
      index: { ...clone(index), ...changes },
      fields: Object.keys(changes) as (keyof SidebarChanges)[],
    };
    await submit(index.id, async () => {
      const receipt = await client.updateIndex(command);
      if (detail) {
        const base = contentBaseline(index, detail);
        if (receipt.previousRevision !== base) {
          const latest = await client.get(index.id);
          if (latest && (await adoptSnapshot(index, detail, latest))) return;
        } else if (base !== null) {
          const before = runtimeDraft(index, detail);
          if (
            baselines.get(index.id + ":" + base) === (await contentKey(before))
          ) {
            rememberBaseline(
              index.id,
              receipt.revision,
              await contentKey({ ...before, ...changes })
            );
          }
          detail.repositoryRevision = receipt.revision;
        }
      }
      Object.assign(index, changes, {
        updatedAt: new Date().toISOString(),
        repositoryRevision: receipt.revision,
      });
      lastRead.set(index.id, receipt.revision);
    });
  });
}

async function saveSessionIndex(index: ChatSessionIndex) {
  const snapshot = clone(index);
  return enqueue(index.id, async () => {
    await flushPending(index.id);
    if (deleted.has(index.id)) throw new Error("会话已删除，请重新加载列表");
    const expectedRevision = index.repositoryRevision;
    if (expectedRevision === undefined)
      throw new Error("请先加载会话后再修改列表信息");
    const command = {
      id: index.id,
      expectedRevision,
      operationId: crypto.randomUUID(),
      index: snapshot,
    };
    await submit(index.id, async () => {
      const receipt = await client.updateIndex(command);
      if (receipt.revision > expectedRevision)
        metadataBridges.set(
          `${index.id}:${expectedRevision}`,
          receipt.revision
        );
      index.repositoryRevision = receipt.revision;
      lastRead.set(index.id, receipt.revision);
    });
  });
}
async function saveFolders(folders: FavoriteFolder[]) {
  const snapshot = clone(folders);
  const draft = toRaw(folders);
  const baseline = folderDraftRevisions.get(draft) ?? catalog?.folderRevision;
  return enqueue("\u0000folders", async () => {
    await flushPending("\u0000folders");
    if (!catalog) await list();
    const value = catalog!;
    if (key(snapshot) === key(value.favoriteFolders)) return;
    let expectedRevision =
      folderDraftRevisions.get(draft) ?? baseline ?? value.folderRevision;
    for (
      let next = folderBridges.get(expectedRevision);
      next !== undefined && next > expectedRevision;
      next = folderBridges.get(expectedRevision)
    )
      expectedRevision = next;
    const command = {
      operationId: crypto.randomUUID(),
      expectedRevision,
      folders: snapshot,
    };
    await submit("\u0000folders", async () => {
      const receipt = await client.saveFolders(command);
      folderDraftRevisions.set(draft, receipt.revision);
      if (receipt.revision > expectedRevision)
        folderBridges.set(expectedRevision, receipt.revision);
      if (catalog && catalog.folderRevision <= receipt.revision) {
        catalog.favoriteFolders = snapshot;
        catalog.folderRevision = receipt.revision;
      }
    });
  });
}
async function deleteSessionFile(id: string) {
  return enqueue(id, async () => {
    await flushPending(id);
    if (deleted.has(id)) return;
    const revision =
      lastRead.get(id) ??
      catalog?.sessions.find((item) => item.id === id)?.repositoryRevision;
    if (revision === undefined) throw new Error("请先加载会话后再删除");
    const command = {
      id,
      expectedRevision: revision,
      operationId: crypto.randomUUID(),
    };
    await submit(id, async () => {
      await client.delete(command);
      deleted.add(id);
      sessionViews.remove(id);
      if (catalog)
        catalog.sessions = catalog.sessions.filter((item) => item.id !== id);
      const { requestSnapshots } =
        await import("../../services/requestSnapshots");
      requestSnapshots.invalidateDeleted(id);
    });
  });
}
async function loadSessionsIndex() {
  const value = await list();
  const selected = sessionViews.selection(value.legacySelection);
  return {
    sessions: value.sessions,
    favoriteFolders: value.favoriteFolders,
    currentSessionId: value.sessions.some((item) => item.id === selected)
      ? selected
      : null,
    recoveryState: recovery,
  };
}
async function saveSessions(
  sessions: Array<{ index: ChatSessionIndex; detail?: ChatSessionDetail }>,
  _selection: string | null,
  folders: FavoriteFolder[] = []
) {
  for (const { index, detail } of sessions) {
    if (detail) await persistSession(index, detail);
    else await saveSessionIndex(index);
  }
  await saveFolders(folders);
}
export function useChatStorageSeparated() {
  const loadSessionsAll = async () => {
    const metadata = await loadSessionsIndex();
    const values = await Promise.all(
      metadata.sessions.map((item) => loadSession(item.id))
    );
    return {
      sessions: values.filter(
        (value): value is NonNullable<typeof value> => value !== null
      ),
      currentSessionId: metadata.currentSessionId,
      favoriteFolders: metadata.favoriteFolders,
    };
  };
  const loadIndex = async (): Promise<SessionsIndex> => {
    const value = await loadSessionsIndex();
    return {
      version: "2",
      sessions: value.sessions,
      favoriteFolders: value.favoriteFolders,
      currentSessionId: value.currentSessionId,
    };
  };
  const reconcileIndexIncrementally = async (options?: {
    concurrency?: number;
    onNewSessions?: (sessions: ChatSessionIndex[]) => void;
  }) => {
    const previous = new Set(catalog?.sessions.map((item) => item.id) ?? []);
    const value = acceptCatalog(await client.reconcile());
    const added = value.sessions.filter((item) => !previous.has(item.id));
    options?.onNewSessions?.(added);
    return {
      addedCount: added.length,
      removedCount: 0,
      failedCount: value.issues.length,
    };
  };
  return {
    loadIndex,
    loadSession,
    applyRuntimeSession,
    loadSessionsIndex,
    loadSessionsAll,
    loadSessions: loadSessionsAll,
    persistSession,
    mutateTree,
    importSession: (index: ChatSessionIndex, detail: ChatSessionDetail) =>
      persistSession(index, detail, undefined, true),
    saveSessionIndex,
    patchSessionIndex,
    saveFolders,
    saveSessions,
    saveSession: (session: SessionDocument) => persistSession(session, session),
    saveIndex: async (index: SessionsIndex) => {
      await saveSessions(
        index.sessions.map((item) => ({ index: item })),
        index.currentSessionId,
        index.favoriteFolders ?? []
      );
    },
    updateCurrentSessionId: async (id: string | null) => {
      sessionViews.select(id);
    },
    deleteSession: deleteSessionFile,
    deleteSessionFiles: async (ids: string[]) => {
      for (const id of new Set(ids)) await deleteSessionFile(id);
    },
    listSessionIds: async () => (await list()).sessions.map((item) => item.id),
    getSessionPath: (id: string) => client.materialize(id),
    getSessionsDir: async () =>
      join(await getAppConfigDir(), "llm-chat", "session-exports"),
    getCorruptSessionsDir: async () =>
      join(await getAppConfigDir(), "llm-chat", "sessions-corrupt"),
    clearQuarantinedSessionFiles: () => client.clearQuarantine(),
    reconcileIndexIncrementally,
    repairIndex: async (options?: {
      concurrency?: number;
      signal?: AbortSignal;
      onProgress?: (state: RecoveryState) => void;
      onBatch?: (sessions: ChatSessionIndex[]) => void;
    }) => {
      options?.signal?.throwIfAborted();
      const value = acceptCatalog(await client.reconcile());
      options?.onBatch?.(value.sessions);
      options?.onProgress?.(recovery);
      return {
        repairedCount: value.sessions.length,
        failedCount: value.issues.length,
        cancelled: false,
      };
    },
    createDebouncedSave: (delay = 500) => useDebounceFn(saveSessions, delay),
    flushSession: async (id: string) => {
      await queues.get(id);
      await enqueue(id, async () => {
        await flushPending(id);
      });
    },
    releaseIfSaved: async (
      index: ChatSessionIndex,
      detail: ChatSessionDetail,
      release: () => void
    ) => {
      // A failed or uncertain write keeps its editor available for export/retry.
      if (queues.has(index.id) || pending.has(index.id)) return;
      const revision = contentBaseline(index, detail);
      if (revision === null) return;
      const draft = runtimeDraft(index, detail);
      const hash = await contentKey(draft);
      if (
        queues.has(index.id) ||
        pending.has(index.id) ||
        baselines.get(`${index.id}:${revision}`) !== hash ||
        !isEqual(draft, runtimeDraft(index, detail))
      )
        return;
      sessionViews.remember(detail);
      release();
    },
    flushAll: async () => {
      await Promise.all(queues.values());
    },
    getRecoveryState: () => recovery,
  };
}
