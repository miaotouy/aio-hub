// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Renderer command/projection adapter. Bun owns session content and acceptance. */
import { toRaw } from "vue";
import { useDebounceFn } from "@vueuse/core";
import { backendSessionsClient as client } from "@/services/backend-sessions-client";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "@/shared/chat/session";
import type {
  SessionCatalog,
  SessionDocument,
} from "@/shared/runtime/sessions";
import { stableJson } from "@/shared/runtime/json";
import { calculateHash } from "@/utils/hash";
import { sessionContent } from "@/shared/chat/content";
import type { JsonValue } from "@/shared/runtime/tools";
import { sessionViews } from "./sessionViews";
import type {
  FavoriteFolder,
  RecoveryState,
  SessionsIndex,
} from "../../types/persistence";
import { getAppConfigDir } from "@/utils/appPath";
import { join } from "@/platform/native/path";
export type { FavoriteFolder } from "../../types/persistence";
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const key = (value: unknown) => stableJson(value as JsonValue);
const contentKey = async (session: SessionDocument) => {
  const { updatedAt: _updatedAt, ...value } = session;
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
const pending = new Map<
  string,
  { action: () => Promise<void>; kind: string }
>();
async function flushPending(scope: string): Promise<string | undefined> {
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
    throw error;
  }
  pending.delete(scope);
  return attempt.kind;
}
async function submit(
  scope: string,
  attempt: () => Promise<void>,
  kind = "write"
) {
  pending.set(scope, { action: attempt, kind });
  await flushPending(scope);
}
// Only this client's acknowledged metadata writes may advance an associated content draft.
const metadataBridges = new Map<string, number>();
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
  const snapshot = sessionContent(clone({ ...index, ...detail }));
  return enqueue(index.id, async () => {
    await flushPending(index.id);
    if (!importing && deleted.has(index.id))
      throw new Error("会话已删除，请保留当前内容并重新加载");
    const expectedRevision = contentBaseline(index, detail);
    const serialized = await contentKey(snapshot);
    if (
      expectedRevision !== null &&
      baselines.get(`${index.id}:${expectedRevision}`) === serialized
    )
      return;
    const command = {
      operationId: crypto.randomUUID(),
      expectedRevision,
      session: snapshot,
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
async function loadSession(id: string, reload = false) {
  if (reload) {
    await enqueue(id, async () => {
      if ((await flushPending(id)) === "refresh") return;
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
          const receipt = await client.refreshFile(command);
          lastRead.set(id, receipt.revision);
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
    await contentKey(sessionContent(clone({ ...value.index, ...value.detail })))
  );
  sessionViews.restore(value.detail);
  return { index: value.index, detail: value.detail };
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
    loadSessionsIndex,
    loadSessionsAll,
    loadSessions: loadSessionsAll,
    persistSession,
    importSession: (index: ChatSessionIndex, detail: ChatSessionDetail) =>
      persistSession(index, detail, undefined, true),
    saveSessionIndex,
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
    exportCorruptionDiagnostics: async () =>
      JSON.stringify(
        { version: 1, entries: await client.diagnostics() },
        null,
        2
      ),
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
    flushAll: async () => {
      await Promise.all([...queues.values()]);
    },
    getRecoveryState: () => recovery,
  };
}
