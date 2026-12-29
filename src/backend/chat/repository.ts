// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { loadAssetLibraries } from "../../shared/agents/asset-refs";
import type {
  SessionImportBatch,
  SessionImportResult,
  SessionReference,
} from "../../shared/runtime/session-transfers";
import { isRepositoryInputPath } from "../../shared/runtime/repository-archive";
import {
  decodeLegacySubAgents,
  LEGACY_SUB_AGENT_FILES,
} from "../sub-agents/legacy";
import type {
  RepositoryFileRestoreCommand,
  RepositoryFileRestoreReceipt,
} from "../../shared/runtime/repository-archive";
import { prepareRepositorySnapshot } from "../repository-archive/snapshot";
import {
  restoreTransaction,
  type RepositoryRestoreCompanion,
} from "../repository-archive/restore";
import { restoreSubAgentsNow } from "../sub-agents/archive";
import type { SubAgentAppendCommand } from "../sub-agents/journal";
import { SubAgentJournal, SUB_AGENT_SCHEMA } from "../sub-agents/journal";
import { resetTreeHistory } from "../../shared/chat/history";
import {
  ChatCompressionJournal,
  COMPRESSION_SCHEMA,
} from "./compression-journal";
import { RequestSnapshotJournal } from "./request-snapshot-journal";
import {
  SNAPSHOT_ROWS_SCHEMA,
  migrateSnapshotRows,
  readSnapshotRows,
  readSnapshotIndex,
  replaceSnapshotRows,
} from "./request-snapshot-rows";
import { SNAPSHOT_LIMITS } from "../../shared/chat/request-snapshot-limits";
import { SessionSearchIndex, SESSION_SEARCH_SCHEMA } from "./search-index";
import { ChatGenerationJournal, GENERATION_SCHEMA } from "./generation-journal";
import type { SessionRequestSnapshotFile } from "../../shared/chat/types/requestSnapshot";
import type { ChatAgent } from "../../shared/agents/types";
import {
  bindMessageAssets,
  messageAssetPattern,
  messageAssetOwnerId,
} from "../../shared/agents/asset-bindings";
import { getMessageText } from "../../shared/chat/message-parts";
import { applyTreeMutation } from "../../shared/chat/treeMutations";
import { SessionTreeError } from "../../shared/chat/tree";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "./database";
import {
  fail,
  fingerprint,
  identity,
  normalizeDocument,
  normalizePortableDocument,
  sessionIndex,
  documentFromRow,
  sessionMetadata,
  sessionBodyHash,
  sessionFingerprint,
  SESSION_METADATA_FIELDS,
} from "./document";
import type {
  SessionCatalog,
  SessionCommand,
  SessionDocument,
  SessionObservationHead,
  SessionSnapshot,
  SessionWriteCommand,
  SessionWriteReceipt,
  SessionRepositoryRpc,
  SessionRepositoryIssue,
} from "../../shared/runtime/sessions";
import type { FavoriteFolder } from "../../shared/chat/types/persistence";
import { assertArguments } from "../tools/types";
import { createModuleLogger } from "../logging";
const DATABASE = "llm-chat/session-repository.sqlite";
const logger = createModuleLogger("backend/chat-repository");
interface FolderState {
  revision: number;
  folders: FavoriteFolder[];
}
interface RepositoryMetadata {
  migrationComplete: boolean;
  subAgentsMigrationComplete: boolean;
  subAgentNavigationBackfilled: boolean;
  terminalGenerationEventsRetired: boolean;
  folders: FolderState;
  legacySelection: string | null;
}
interface LegacyIndex {
  sessions: Record<string, unknown>[];
  currentSessionId?: unknown;
  favoriteFolders?: unknown;
  _persistence?: { revision?: unknown };
}
interface Source {
  id: string;
  relative: string;
  raw: string;
  document?: SessionDocument;
  error?: string;
}
export class SessionRepository {
  private db?: SessionDatabase;
  private initialized?: Promise<void>;
  private closing = false;
  private stopped?: Promise<void>;
  private readonly inFlight = new Set<Promise<unknown>>();
  private get database(): SessionDatabase {
    if (this.closing || !this.db)
      fail("SESSION_REPOSITORY_STOPPED", "会话后台正在退出");
    return this.db;
  }
  private track<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error("会话后台正在退出"));
    const promise = action();
    this.inFlight.add(promise);
    void promise.finally(() => this.inFlight.delete(promise)).catch(() => {});
    return promise;
  }
  private readonly searchIndex = new SessionSearchIndex(() => this.database);
  readonly snapshots: RequestSnapshotJournal;
  readonly generations: ChatGenerationJournal;
  readonly compressions: ChatCompressionJournal;
  readonly subAgents: SubAgentJournal;
  constructor(
    private readonly root: string,
    private readonly getAgent?: (id: string) => Promise<ChatAgent | null>
  ) {
    this.snapshots = new RequestSnapshotJournal({
      accepted: (command, kind, action) => this.accepted(command, kind, action),
      ready: () => this.ensureInitialized(),
      database: () => this.database,
      atomic: (action) => this.atomic(action),
      track: (action) => this.track(action),
      exists: (id) =>
        !!this.database
          .prepare(
            "SELECT 1 FROM sessions WHERE id=? AND document_json IS NOT NULL"
          )
          .get(id),
      read: (id, headerOnly) => this.readSnapshots(id, headerOnly),
    });
    const ports: import("./generation-journal").GenerationJournalPorts = {
      ready: () => this.ensureInitialized(),
      database: () => this.database,
      atomic: (action) => this.atomic(action),
      accepted: (command, kind, action) => this.accepted(command, kind, action),
      track: (action) => this.track(action),
      latest: (id) => {
        const row = this.row(id);
        if (!row?.document_json)
          fail("SESSION_NOT_FOUND", "会话已删除或尚未保存");
        return {
          document: documentFromRow(row),
          revision: Number(row.revision),
        };
      },
      expected: (id, revision) => {
        const row = this.expected(id, revision)!;
        return {
          document: documentFromRow(row),
          revision: Number(row.revision),
        };
      },
      getAgent: getAgent ? (id) => this.assetAuthor(id) : undefined,
      put: (document, revision) => this.put(document, revision),
    };
    this.generations = new ChatGenerationJournal(ports);
    this.compressions = new ChatCompressionJournal(ports);
    this.subAgents = new SubAgentJournal({
      ...ports,
      appendMessageNow: (command) =>
        this.acceptedNow(command, "backendAppend", () =>
          this.appendNode(command)
        ),
    });
  }
  private async assetAuthor(id: string) {
    try {
      return (await this.getAgent?.(id)) ?? null;
    } catch (error) {
      // An unavailable library must not lose a completed reply or block an unrelated edit.
      logger.warn("读取消息作者素材失败，保留正文与已有绑定", { id, error });
      return null;
    }
  }
  private safe(relative: string) {
    return applicationPath(this.root, relative);
  }
  private async optional(relative: string): Promise<string | null> {
    try {
      return await fs.readFile(this.safe(relative), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private atomic<T>(action: () => T): T {
    const db = this.database;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* Preserve the transaction's original failure. */
      }
      throw error;
    }
  }
  private ensureInitialized(): Promise<void> {
    if (this.closing) fail("SESSION_REPOSITORY_STOPPED", "会话后台正在退出");
    return (this.initialized ??= this.initialize());
  }
  private async initialize() {
    const filename = this.safe(DATABASE);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.mkdir(this.safe("llm-chat/sessions-corrupt"), {
      recursive: true,
    });
    this.db = await openSessionDatabase(filename);
    const version = Number(
      this.database.prepare("PRAGMA user_version").get()?.user_version ?? 0
    );
    if (version > 4)
      fail(
        "UNSUPPORTED_SESSION_SCHEMA",
        "会话数据来自较新版本，请更新应用后打开"
      );
    if (version >= 1 && version < 4) {
      const backup = this.safe(
        `llm-chat/schema-backups/v${version}-${crypto.randomUUID()}.sqlite`
      );
      await fs.mkdir(path.dirname(backup), { recursive: true });
      this.database.prepare("VACUUM INTO ?").run(backup);
    }
    this.atomic(() => {
      this.database.exec(`
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, index_json TEXT NOT NULL, document_json TEXT, content_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_headers(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,index_json TEXT NOT NULL,content_hash TEXT NOT NULL,deleted INTEGER NOT NULL);
      DROP INDEX IF EXISTS session_headers_updated_at;
      -- Compare the ID indexes first, then read session rows only for missing headers.
      INSERT OR IGNORE INTO session_headers(id,revision,index_json,content_hash,deleted)
        SELECT s.id,s.revision,s.index_json,s.content_hash,s.document_json IS NULL
        FROM (SELECT id FROM sessions EXCEPT SELECT id FROM session_headers) missing
        JOIN sessions s ON s.id=missing.id;
      CREATE TABLE IF NOT EXISTS session_body_hashes(id TEXT PRIMARY KEY,body_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS metadata(id TEXT PRIMARY KEY, value_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS issues(source TEXT PRIMARY KEY, id TEXT NOT NULL, message TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS request_snapshots(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body_json TEXT);
      ${SNAPSHOT_ROWS_SCHEMA}
      CREATE TABLE IF NOT EXISTS exports(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, content_hash TEXT NOT NULL);
      ${SESSION_SEARCH_SCHEMA}
      ${GENERATION_SCHEMA}
      ${COMPRESSION_SCHEMA}
      ${SUB_AGENT_SCHEMA}
    `);
      if (version > 0 && version < 3) {
        const docs = this.database
          .prepare(
            "SELECT revision, document_json FROM sessions WHERE document_json IS NOT NULL"
          )
          .all();
        for (const row of docs)
          this.put(
            normalizeDocument(JSON.parse(String(row.document_json))),
            Number(row.revision)
          );
        this.generations.migrateOrderedStreamsNow();
      }
      // Backfill only pre-existing headers. JSON null marks sessions without user messages.
      this.database.exec(`
        UPDATE session_headers SET index_json = json_set(index_json, '$.lastUserMessageAt', (
          SELECT json_extract(n.value, '$.timestamp')
          FROM sessions s, json_each(s.document_json, '$.nodes') n
          WHERE s.id = session_headers.id AND json_extract(n.value, '$.role') = 'user'
            AND json_extract(n.value, '$.parentId') IS NOT NULL
            AND NOT (coalesce(json_extract(n.value, '$.metadata.isGreeting'), 0)
                     AND coalesce(json_extract(n.value, '$.metadata.greetingLive'), 0))
            AND julianday(json_extract(n.value, '$.timestamp')) IS NOT NULL
          ORDER BY julianday(json_extract(n.value, '$.timestamp')) DESC LIMIT 1
        )) WHERE deleted = 0 AND json_type(index_json, '$.lastUserMessageAt') IS NULL;
      `);
      this.database.exec(`
        CREATE INDEX IF NOT EXISTS session_headers_sent_at ON session_headers(
          coalesce(json_extract(index_json,'$.lastUserMessageAt'),json_extract(index_json,'$.createdAt')) DESC, id
        ) WHERE deleted=0;
        PRAGMA user_version=4;
      `);
    });
    if (!this.meta("migrationComplete")) {
      const legacy = await this.readLegacy();
      const sources = await this.readSources();
      const tombstones = await this.readLegacyTombstones();
      for (const source of sources) await this.backup(source);
      this.atomic(() => {
        if (this.meta("migrationComplete")) return;
        for (const id of tombstones)
          this.database
            .prepare(
              "INSERT OR IGNORE INTO sessions(id,revision,index_json,document_json,content_hash) VALUES(?,1,?,NULL,'')"
            )
            .run(id, JSON.stringify({ id }));
        const favorites = new Map(
          (legacy?.sessions ?? []).map((item: Record<string, unknown>) => [
            item.id,
            item,
          ])
        );
        for (const source of sources) {
          if (source.document) {
            const metadata = favorites.get(source.id) as
              Record<string, unknown> | undefined;
            if (metadata) {
              if (typeof metadata.isFavorite === "boolean")
                source.document.isFavorite = metadata.isFavorite;
              if (
                typeof metadata.favoriteFolderId === "string" ||
                metadata.favoriteFolderId === null
              )
                source.document.favoriteFolderId = metadata.favoriteFolderId;
            }
          }
          this.importSource(source);
        }
        for (const item of legacy?.sessions ?? [])
          if (
            typeof item.id === "string" &&
            !tombstones.has(item.id) &&
            !sources.some((source) => source.id === item.id)
          )
            this.issue({
              id: item.id,
              source: `llm-chat/sessions/${item.id}.json`,
              message: "历史索引中的会话文件缺失，请从备份恢复",
            });
        let folders: FavoriteFolder[] = [];
        try {
          folders = this.validFolders(legacy?.favoriteFolders ?? []);
        } catch {
          this.issue({
            id: "index",
            source: "llm-chat/sessions-index.json:folders",
            message: "历史收藏夹配置无效，原文已保留，请检查备份",
          });
        }
        this.setMeta("folders", { revision: 0, folders });
        this.setMeta(
          "legacySelection",
          typeof legacy?.currentSessionId === "string"
            ? legacy.currentSessionId
            : null
        );
        this.setMeta("migrationComplete", true);
      });
    }
    await this.migrateLegacySubAgents();
    if (!this.meta("subAgentNavigationBackfilled"))
      this.atomic(() => {
        this.subAgents.backfillNavigationNow();
        this.setMeta("subAgentNavigationBackfilled", true);
      });
    if (!this.meta("terminalGenerationEventsRetired"))
      this.atomic(() => {
        this.generations.retireTerminalEventsNow();
        this.setMeta("terminalGenerationEventsRetired", true);
      });
  }
  private async migrateLegacySubAgents() {
    if (this.meta("subAgentsMigrationComplete")) return;
    const files = new Map<string, string>();
    for (const relative of LEGACY_SUB_AGENT_FILES) {
      const raw = await this.optional(relative);
      if (raw === null) continue;
      files.set(relative, raw);
      const hash = createHash("sha256").update(raw).digest("hex");
      const backup = `sub-agent/legacy-backups/${hash}.json`;
      await this.archive(backup, raw);
    }
    const legacy = decodeLegacySubAgents(files);
    this.atomic(() => {
      if (this.meta("subAgentsMigrationComplete")) return;
      this.subAgents.importLegacy(legacy.conversations, legacy.tasks);
      for (const issue of legacy.issues) this.issue(issue);
      for (const conversation of legacy.conversations)
        if (!this.row(conversation.sessionId)?.document_json)
          this.issue({
            source: `sub-agent/conversations.json#${conversation.conversationId}`,
            id: conversation.sessionId,
            message:
              "历史子对话引用的会话文件缺失，关系已保留，请从备份恢复会话",
          });
      this.setMeta("subAgentsMigrationComplete", true);
    });
  }
  private meta<K extends keyof RepositoryMetadata>(
    id: K
  ): RepositoryMetadata[K] | null {
    const row = this.database
      .prepare("SELECT value_json FROM metadata WHERE id=?")
      .get(id);
    return row
      ? (JSON.parse(String(row.value_json)) as RepositoryMetadata[K])
      : null;
  }
  private setMeta<K extends keyof RepositoryMetadata>(
    id: K,
    value: RepositoryMetadata[K]
  ) {
    this.database
      .prepare(
        "INSERT INTO metadata(id,value_json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json"
      )
      .run(id, JSON.stringify(value));
  }
  private validFolders(value: unknown): FavoriteFolder[] {
    if (!Array.isArray(value))
      fail("INVALID_FAVORITE_FOLDERS", "收藏夹配置需要列表");
    const ids = new Set<string>();
    for (const item of value) {
      assertArguments(item);
      identity(item.id);
      if (
        ids.has(item.id) ||
        typeof item.name !== "string" ||
        typeof item.createdAt !== "string" ||
        typeof item.updatedAt !== "string"
      )
        fail("INVALID_FAVORITE_FOLDERS", "收藏夹配置无效");
      ids.add(item.id);
    }
    return structuredClone(value) as FavoriteFolder[];
  }
  private async readLegacy(): Promise<LegacyIndex | null> {
    const candidates = [
      "llm-chat/sessions-index.json",
      "llm-chat/sessions-index.json.bak",
    ];
    // Previous atomic writers can leave a newer valid temporary index after a crash.
    const entries = await fs.readdir(this.safe("llm-chat"));
    candidates.push(
      ...entries
        .filter((name) => /^\.sessions-index\.json\.[^.]+\.tmp$/.test(name))
        .map((name) => "llm-chat/" + name)
    );
    const valid: { source: string; value: LegacyIndex; revision: number }[] =
      [];
    for (const relative of candidates) {
      const raw = await this.optional(relative);
      if (raw === null) continue;
      await this.backup({ id: "index", relative, raw });
      try {
        const value = JSON.parse(raw);
        if (
          !value ||
          !Array.isArray(value.sessions) ||
          value.sessions.some(
            (item: unknown) =>
              !item || typeof item !== "object" || Array.isArray(item)
          )
        )
          throw new Error("invalid index");
        valid.push({
          source: relative,
          value,
          revision: Number(value._persistence?.revision ?? 0),
        });
      } catch {
        this.issue({
          id: "index",
          source: relative,
          message: "历史会话索引无法读取，已保留原文并按会话文件恢复",
        });
      }
    }
    const primary = valid.find((item) => item.source === candidates[0]);
    return (
      primary?.value ??
      valid.sort((a, b) => b.revision - a.revision)[0]?.value ??
      null
    );
  }
  private async readLegacyTombstones(): Promise<Set<string>> {
    const dir = this.safe("llm-chat/sessions-tombstones");
    const entries = await fs
      .readdir(dir, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    const ids = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5);
      try {
        identity(id);
      } catch {
        continue;
      }
      ids.add(id); // An unreadable deletion marker still blocks automatic revival.
      const relative = "llm-chat/sessions-tombstones/" + entry.name;
      try {
        if (!entry.isFile() || entry.isSymbolicLink())
          throw new Error("redirected deletion marker");
        const raw = await this.optional(relative);
        if (raw !== null) await this.backup({ id, relative, raw });
        const value = JSON.parse(raw ?? "null");
        if (
          value?.sessionId !== id ||
          value?._persistence?.revision !== Number.MAX_SAFE_INTEGER
        )
          throw new Error("invalid deletion marker");
      } catch {
        this.issue({
          id,
          source: relative,
          message:
            "历史删除标记无法读取，已保留删除状态；恢复内容请显式导入备份",
        });
      }
    }
    return ids;
  }
  private async readSources(): Promise<Source[]> {
    const dir = this.safe("llm-chat/sessions");
    const entries = await fs
      .readdir(dir, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    const sources: Source[] = [];
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5),
        relative = "llm-chat/sessions/" + entry.name;
      try {
        identity(id);
        if (!entry.isFile() || entry.isSymbolicLink())
          throw new Error("redirected source");
        const raw = (await this.optional(relative))!;
        const source: Source = { id, relative, raw };
        try {
          const value = JSON.parse(raw);
          if (value.id !== id) throw new Error("identity mismatch");
          source.document = normalizePortableDocument(value, true);
        } catch {
          source.error = "历史会话内容或消息树无效，原文已保留";
        }
        sources.push(source);
      } catch {
        this.issue({
          id,
          source: relative,
          message: "历史会话路径无法安全读取，请检查文件",
        });
      }
    }
    return sources;
  }
  private async archive(relative: string, raw: string) {
    const previous = await this.optional(relative);
    if (previous !== null) {
      if (previous !== raw)
        fail(
          "LEGACY_BACKUP_CONFLICT",
          "历史数据备份内容异常，请检查备份目录后重启"
        );
      return;
    }
    try {
      await writeAtomic(this.safe(relative), raw);
    } catch (error) {
      // A concurrent owner can publish the same content-addressed backup first.
      if ((await this.optional(relative)) !== raw) throw error;
    }
  }
  private async backup(source: Source) {
    const hash = createHash("sha256").update(source.raw).digest("hex");
    const relative = `llm-chat/session-backups/${hash}.json`;
    await this.archive(relative, source.raw);
    if (source.error) {
      const quarantine = `llm-chat/sessions-corrupt/${source.id}.${hash}.json`;
      await this.archive(quarantine, source.raw);
    }
  }
  private issue(issue: SessionRepositoryIssue) {
    this.database
      .prepare(
        "INSERT INTO issues(source,id,message) VALUES(?,?,?) ON CONFLICT(source) DO UPDATE SET id=excluded.id,message=excluded.message"
      )
      .run(issue.source, issue.id, issue.message);
  }
  private importSource(source: Source) {
    if (this.row(source.id)) return; // Includes tombstones.
    if (!source.document) {
      this.issue({
        id: source.id,
        source: source.relative,
        message: source.error!,
      });
      return;
    }
    this.put(source.document, 1, true);
    this.database
      .prepare("DELETE FROM issues WHERE source=?")
      .run(source.relative);
  }
  private row(id: string, metadataOnly = false) {
    const columns = metadataOnly
      ? "CASE WHEN s.document_json IS NULL THEN NULL ELSE 1 END AS document_json"
      : "s.document_json";
    return this.database
      .prepare(
        `SELECT s.id,COALESCE(h.revision,s.revision) AS revision,COALESCE(h.index_json,s.index_json) AS index_json,COALESCE(h.content_hash,s.content_hash) AS content_hash,${columns},b.body_hash FROM sessions s LEFT JOIN session_headers h ON h.id=s.id LEFT JOIN session_body_hashes b ON b.id=s.id WHERE s.id=?`
      )
      .get(id);
  }
  private putHeader(
    id: string,
    revision: number,
    index: unknown,
    hash: string,
    deleted = false
  ) {
    this.database
      .prepare(
        "INSERT INTO session_headers(id,revision,index_json,content_hash,deleted) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,index_json=excluded.index_json,content_hash=excluded.content_hash,deleted=excluded.deleted"
      )
      .run(id, revision, JSON.stringify(index), hash, deleted ? 1 : 0);
  }
  private put(
    document: SessionDocument,
    revision: number,
    replaceTrajectory = false,
    bodyHash = sessionBodyHash(document)
  ): SessionWriteReceipt {
    const { contextTrajectory, ...editable } = document;
    this.searchIndex.invalidate(document.id);
    const hash = sessionFingerprint(editable as SessionDocument, bodyHash),
      index = sessionIndex(document, revision);
    this.database
      .prepare(
        "INSERT INTO session_body_hashes(id,body_hash) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body_hash=excluded.body_hash"
      )
      .run(document.id, bodyHash);
    this.database
      .prepare(
        "INSERT INTO sessions(id,revision,index_json,document_json,content_hash) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,index_json=excluded.index_json,document_json=CASE WHEN ? AND json_type(sessions.document_json, '$.contextTrajectory')='array' THEN json_set(excluded.document_json, '$.contextTrajectory', json_extract(sessions.document_json, '$.contextTrajectory')) ELSE excluded.document_json END,content_hash=excluded.content_hash"
      )
      .run(
        document.id,
        revision,
        JSON.stringify(index),
        JSON.stringify(replaceTrajectory ? document : editable),
        hash,
        replaceTrajectory ? 0 : 1
      );
    this.putHeader(document.id, revision, index, hash);
    return { id: document.id, revision, deleted: false, contentHash: hash };
  }
  private accepted<T>(
    command: { operationId: string },
    kind: string,
    action: () => T
  ): T {
    return this.atomic(() => this.acceptedNow(command, kind, action));
  }
  private acceptedNow<T>(
    command: { operationId: string },
    kind: string,
    action: () => T
  ): T {
    if (
      typeof command.operationId !== "string" ||
      !command.operationId ||
      command.operationId.length > 128
    )
      fail("INVALID_SESSION_COMMAND", "会话操作标识无效");
    const hash = fingerprint({ kind, command });
    const previous = this.database
      .prepare("SELECT fingerprint,receipt_json FROM operations WHERE id=?")
      .get(command.operationId);
    if (previous) {
      if (previous.fingerprint !== hash)
        fail("SESSION_OPERATION_CONFLICT", "同一操作标识已用于其他会话操作");
      return JSON.parse(String(previous.receipt_json)) as T;
    }
    const receipt = action();
    this.database
      .prepare(
        "INSERT INTO operations(id,fingerprint,receipt_json) VALUES(?,?,?)"
      )
      .run(command.operationId, hash, JSON.stringify(receipt));
    return receipt;
  }

  private expected(
    id: string,
    revision: number | null,
    {
      create = false,
      restoreDeleted = false,
      metadataOnly = false,
      allowNewer = false,
    }: {
      create?: boolean;
      restoreDeleted?: boolean;
      metadataOnly?: boolean;
      allowNewer?: boolean;
    } = {}
  ) {
    identity(id);
    if (revision !== null && (!Number.isSafeInteger(revision) || revision < 1))
      fail("INVALID_SESSION_REVISION", "会话保存版本无效");
    const row = this.row(id, metadataOnly);
    if (create && revision === null && !row) return null;
    if (restoreDeleted && revision === null && row?.document_json === null)
      return row;
    if (!row || row.document_json === null)
      fail("SESSION_NOT_FOUND", "会话已删除或尚未保存，请重新加载");
    if (
      row.revision !== revision &&
      !(allowNewer && revision !== null && Number(row.revision) > revision)
    )
      fail("SESSION_REVISION_CONFLICT", "会话内容已变化，本次修改尚未保存");
    return row;
  }
  async list(): Promise<SessionCatalog> {
    await this.ensureInitialized();
    return this.atomic(() => {
      const folders = this.meta("folders")!;
      const navigation = this.subAgents.navigationNow();
      return {
        sessions: this.database
          .prepare(
            "SELECT index_json FROM session_headers WHERE deleted=0 ORDER BY coalesce(json_extract(index_json,'$.lastUserMessageAt'),json_extract(index_json,'$.createdAt')) DESC, id"
          )
          .all()
          .map((row) => {
            const index = JSON.parse(String(row.index_json));
            const subAgent = navigation.get(index.id);
            return subAgent ? { ...index, subAgent } : index;
          }),
        favoriteFolders: folders.folders,
        folderRevision: folders.revision,
        legacySelection: this.meta("legacySelection"),
        issues: this.diagnosticsNow(),
      };
    });
  }
  async get(id: string): Promise<SessionSnapshot | null> {
    identity(id);
    await this.ensureInitialized();
    const row = this.row(id);
    if (!row || row.document_json === null) return null;
    return this.snapshot(row);
  }
  async observeHead(id: string): Promise<SessionObservationHead | null> {
    identity(id);
    await this.ensureInitialized();
    const head = this.database
      .prepare(
        `SELECT h.revision, h.deleted, count(g.rowid) AS run_count,
                json_group_array(g.id) FILTER (
                  WHERE g.status IN ('queued', 'running', 'waitingApproval')
                ) AS active_ids
         FROM session_headers h
         LEFT JOIN chat_generations g ON g.session_id = h.id
         WHERE h.id = ?
         GROUP BY h.id`
      )
      .get(id);
    if (!head) return null;
    return {
      revision: Number(head.revision),
      deleted: Boolean(head.deleted),
      runCount: Number(head.run_count),
      activeRunIds: JSON.parse(String(head.active_ids)),
    };
  }
  /** Search reads only its versioned fields; reading a full editing snapshot stays independent. */
  getSearchDocument(id: string) {
    identity(id);
    return this.track(async () => {
      await this.ensureInitialized();
      return this.searchIndex.read(id);
    });
  }
  getSearchCandidates(
    query: string,
    mode: import("../../shared/runtime/chat-search").ChatSearchMatchMode
  ) {
    return this.track(async () => {
      await this.ensureInitialized();
      return this.searchIndex.candidates(query, mode);
    });
  }
  private snapshot(
    row: Record<string, string | number | null>
  ): SessionSnapshot {
    return this.projectSnapshot(
      documentFromRow(row),
      JSON.parse(String(row.index_json)),
      Number(row.revision),
      String(row.content_hash)
    );
  }
  private projectSnapshot(
    value: SessionDocument,
    index: SessionSnapshot["index"],
    revision: number,
    contentHash: string
  ): SessionSnapshot {
    const {
      name: _name,
      isFavorite: _favorite,
      favoriteFolderId: _folder,
      displayAgentId: _display,
      createdAt: _created,
      messageCount: _count,
      ...detail
    } = value;
    const leaves = Object.values(detail.nodes)
      .filter((node) => !node.childrenIds.length)
      .sort(
        (a, b) =>
          (Date.parse(b.updatedAt ?? b.timestamp ?? "") || 0) -
            (Date.parse(a.updatedAt ?? a.timestamp ?? "") || 0) ||
          b.id.localeCompare(a.id)
      );
    detail.activeLeafId = leaves[0]?.id ?? detail.rootNodeId;
    const subAgent = this.subAgents.sessionNavigationNow(value.id);
    return {
      index: subAgent ? { ...index, subAgent } : index,
      detail: { ...detail, repositoryRevision: revision },
      contentHash,
    };
  }
  /** Backend-owned append, committed against the latest tree and replayable after a lost receipt. */
  appendMessage(command: SubAgentAppendCommand) {
    return this.track(async () => {
      await this.ensureInitialized();
      return this.accepted(command, "backendAppend", () =>
        this.appendNode(command)
      );
    });
  }
  private appendNode(command: SubAgentAppendCommand) {
    identity(command.sessionId);
    identity(command.node.id);
    const row = this.row(command.sessionId);
    if (!row?.document_json) fail("SESSION_NOT_FOUND", "会话已删除");
    const session = documentFromRow(row);
    if (session.nodes[command.node.id])
      fail("SESSION_NODE_CONFLICT", "消息标识已被使用");
    const parent =
      command.node.parentId !== null
        ? session.nodes[command.node.parentId]
        : (Object.values(session.nodes)
            .filter((node) => !node.childrenIds.length)
            .sort(
              (a, b) =>
                (Date.parse(b.updatedAt ?? b.timestamp ?? "") || 0) -
                  (Date.parse(a.updatedAt ?? a.timestamp ?? "") || 0) ||
                b.id.localeCompare(a.id)
            )[0] ?? session.nodes[session.rootNodeId]);
    if (!parent) fail("INVALID_SESSION_TREE", "会话末尾消息缺失，请重新加载");
    session.nodes[command.node.id] = {
      ...structuredClone(command.node),
      timestamp: command.node.timestamp ?? new Date().toISOString(),
      parentId: parent.id,
      childrenIds: [],
    };
    parent.childrenIds.push(command.node.id);
    session.activeLeafId = command.node.id;
    session.updatedAt = command.node.timestamp ?? new Date().toISOString();
    resetTreeHistory(session);
    return this.put(normalizeDocument(session), Number(row.revision) + 1);
  }

  async mutateTree(
    command: SessionRepositoryRpc["sessions.mutateTree"]["params"]
  ): Promise<SessionRepositoryRpc["sessions.mutateTree"]["result"]> {
    assertArguments(command);
    assertArguments(command.mutation);
    const input = structuredClone(command);
    await this.ensureInitialized();
    const mutation = input.mutation;
    const updated =
      mutation.kind === "edit" || mutation.kind === "branchFromEdit"
        ? mutation.content
        : mutation.kind === "update"
          ? mutation.updates?.content
          : undefined;
    let agent: ChatAgent | null = null;
    if (
      this.getAgent &&
      updated &&
      /(?:agent-asset:\/\/|aio-asset:\/)/.test(
        typeof updated === "string" ? updated : JSON.stringify(updated)
      ) &&
      "nodeId" in mutation
    ) {
      const row = this.row(input.id);
      const source = row?.document_json
        ? documentFromRow(row).nodes[mutation.nodeId]
        : undefined;
      const author = messageAssetOwnerId(source?.metadata, source?.role);
      if (author) agent = await this.assetAuthor(author);
    }
    const assetLibraries =
      agent &&
      (await loadAssetLibraries(
        agent,
        (id) => this.assetAuthor(id),
        (typeof updated === "string"
          ? updated
          : (JSON.stringify(updated) ?? "")
        ).match(messageAssetPattern) ?? []
      ));
    let committed: SessionDocument | undefined;
    const receipt = this.accepted(input, "tree", () => {
      // Explicit body saves are applied to the current node. Undo records its
      // actual previous contents. Structural and history commands keep their CAS.
      const local = ["edit", "branchFromEdit", "branch"].includes(
        mutation.kind
      );
      const row = this.expected(input.id, input.expectedRevision, {
        allowNewer: local,
      })!;
      const document = documentFromRow(row);
      let targetNodeId: string | undefined;
      try {
        targetNodeId = applyTreeMutation(
          document,
          input.mutation,
          undefined,
          undefined,
          agent,
          assetLibraries ?? []
        );
      } catch (error) {
        if (error instanceof SessionTreeError) fail(error.code, error.message);
        fail(
          "INVALID_SESSION_HISTORY",
          "消息操作未完成，请保留当前内容并重新加载会话"
        );
      }
      const normalized = normalizeDocument(document);
      const bodyHash = sessionBodyHash(normalized);
      if (
        (row.body_hash
          ? sessionFingerprint(normalized, bodyHash)
          : fingerprint(normalized)) === row.content_hash
      )
        return {
          id: input.id,
          revision: Number(row.revision),
          contentHash: String(row.content_hash),
          deleted: false,
          targetNodeId,
        };
      normalized.updatedAt = new Date().toISOString();
      // This transaction already holds the current trajectory. Carry it forward
      // directly instead of asking SQLite to parse the previous document again.
      if (Array.isArray(document.contextTrajectory))
        normalized.contextTrajectory = document.contextTrajectory;
      committed = normalized;
      return {
        ...this.put(normalized, Number(row.revision) + 1, true, bodyHash),
        targetNodeId,
      };
    });
    // Receipts stay small and durable. A replay after a later edit never masquerades
    // that edit as this command's accepted projection.
    const snapshot = committed
      ? this.projectSnapshot(
          committed,
          sessionIndex(committed, receipt.revision),
          receipt.revision,
          receipt.contentHash
        )
      : await this.get(input.id);
    return {
      receipt,
      snapshot:
        snapshot?.index.repositoryRevision === receipt.revision
          ? snapshot
          : null,
    };
  }
  /** Internal enrichment command; only backend-calculated counts reach this boundary. */
  async applyTokenMetadata(
    command: SessionCommand & { counts: Record<string, number> },
    signal: AbortSignal
  ) {
    assertArguments(command);
    const input = structuredClone(command);
    await this.ensureInitialized();
    const receipt = this.accepted(input, "tokenMetadata", () => {
      signal.throwIfAborted();
      const row = this.expected(input.id, input.expectedRevision)!;
      if (
        this.database
          .prepare(
            "SELECT 1 FROM chat_generations WHERE session_id=? AND status IN ('queued','running','waitingApproval') LIMIT 1"
          )
          .get(input.id)
      )
        fail("SESSION_GENERATING", "会话正在生成，请完成后再统计 Token");
      const document = documentFromRow(row);
      for (const [id, count] of Object.entries(input.counts)) {
        const node = document.nodes[id];
        if (
          !node ||
          !["user", "assistant"].includes(node.role) ||
          !Number.isSafeInteger(count) ||
          count < 0
        )
          fail("INVALID_TOKEN_METADATA", "Token 统计结果无效，请重新计算");
        node.metadata = { ...node.metadata, contentTokens: count };
      }
      const normalized = normalizeDocument(document);
      if (
        (row.body_hash
          ? sessionFingerprint(normalized)
          : fingerprint(normalized)) === row.content_hash
      )
        return {
          id: input.id,
          revision: Number(row.revision),
          contentHash: String(row.content_hash),
          deleted: false,
        };
      return this.put(normalized, Number(row.revision) + 1);
    });
    const snapshot = await this.get(input.id);
    return snapshot?.index.repositoryRevision === receipt.revision
      ? snapshot
      : null;
  }
  /** One SQLite turn fixes both selected content and all saved versions for a portable export. */
  exportSessions(selected: SessionReference[]) {
    return this.track(async () => {
      await this.ensureInitialized();
      return this.atomic(() =>
        selected.map((reference) => {
          const row = this.expected(reference.id, reference.expectedRevision)!;
          return this.snapshot(row);
        })
      );
    });
  }
  /** Parse first, then commit the entire imported set and its operation receipt together. */
  importBatch(command: SessionImportBatch): Promise<SessionImportResult> {
    const input = structuredClone(command);
    const documents = input.sessions.map((value) =>
      normalizePortableDocument(value)
    );
    const seen = new Set<string>();
    for (const document of documents) {
      if (seen.has(document.id))
        fail("INVALID_SESSION_COMMAND", "导入会话标识重复，请检查原文件");
      seen.add(document.id);
    }
    return this.track(async () => {
      await this.ensureInitialized();
      return this.accepted(input, "import-batch", () => {
        const baseline = new Map(
          input.existing.map((item) => [item.id, item.expectedRevision])
        );
        const result: SessionImportResult = {
          ids: [],
          importedCount: 0,
          skippedCount: 0,
          renamedCount: 0,
          overwrittenCount: 0,
        };
        for (const [index, source] of documents.entries()) {
          const document = structuredClone(source);
          let previous = this.row(document.id);
          const exists = !!previous?.document_json;
          if (exists && input.strategy === "skip") {
            result.skippedCount++;
            continue;
          }
          if (exists && input.strategy === "keep") {
            let suffix = 0;
            do {
              document.id =
                "session-" +
                input.operationId +
                "-" +
                index +
                (suffix ? "-" + suffix : "");
              suffix++;
            } while (seen.has(document.id) || this.row(document.id));
            seen.add(document.id);
            document.name += " (导入副本)";
            previous = undefined;
            result.renamedCount++;
          } else if (exists) {
            if (baseline.get(document.id) !== previous!.revision)
              fail(
                "SESSION_REVISION_CONFLICT",
                "待覆盖的会话已变化，请重新加载列表后导入"
              );
            result.overwrittenCount++;
          } else if (
            input.strategy === "overwrite" &&
            baseline.has(document.id)
          ) {
            fail(
              "SESSION_REVISION_CONFLICT",
              "待覆盖的会话已删除，请重新加载列表后导入"
            );
          }
          // A foreign capture may carry epochs and transport revisions. Local ownership stays authoritative.
          this.snapshots.invalidateNow(document.id);
          if (previous?.document_json === null)
            this.database
              .prepare(
                "UPDATE request_snapshots SET revision=0,body_json=NULL WHERE id=?"
              )
              .run(document.id);
          this.put(document, Number(previous?.revision ?? 0) + 1, true);
          result.ids.push(document.id);
          result.importedCount++;
        }
        return result;
      });
    });
  }
  importSession(command: SessionWriteCommand) {
    return this.saveDocument(command, true);
  }
  save(command: SessionWriteCommand) {
    return this.saveDocument(command, false);
  }
  private async saveDocument(command: SessionWriteCommand, importing: boolean) {
    assertArguments(command);
    assertArguments(command.session);
    const input = structuredClone(command);
    let document = importing
      ? normalizePortableDocument(input.session)
      : normalizeDocument(input.session);
    await this.ensureInitialized();
    const libraries = new Map<string, ChatAgent | null>();
    const external = new Map<string, ChatAgent[]>();
    if (!importing && this.getAgent) {
      const needed = new Map<string, Set<string>>();
      for (const node of Object.values(document.nodes)) {
        const id = messageAssetOwnerId(node.metadata, node.role);
        if (!id || node.status !== "complete") continue;
        for (const ref of getMessageText(node).match(messageAssetPattern) ??
          []) {
          if (node.metadata?.assetBindings?.[ref]) continue;
          if (!needed.has(id)) needed.set(id, new Set());
          needed.get(id)!.add(ref);
        }
      }
      for (const [id, refs] of needed) {
        const author = await this.assetAuthor(id);
        libraries.set(id, author);
        if (author?.assetLibraries?.length)
          external.set(
            id,
            await loadAssetLibraries(author, (key) => this.assetAuthor(key), [
              ...refs,
            ])
          );
      }
    }
    return this.accepted(input, importing ? "importSession" : "save", () => {
      const previous = this.expected(document.id, input.expectedRevision, {
        create: true,
        restoreDeleted: importing,
      });
      const accepted =
        !importing && previous?.document_json
          ? (JSON.parse(String(previous.document_json)) as SessionDocument)
          : undefined;
      if (!importing && this.getAgent) {
        for (const node of Object.values(document.nodes)) {
          const ownerId = messageAssetOwnerId(node.metadata, node.role);
          if (node.status !== "complete" || !node.metadata || !ownerId)
            continue;
          const old = accepted?.nodes[node.id];
          if (
            !old?.metadata?.assetBindings &&
            !node.metadata.assetBindings &&
            !libraries.has(ownerId)
          )
            continue;
          if (
            old?.status === "complete" &&
            getMessageText(old) === getMessageText(node)
          ) {
            if (old.metadata?.assetBindings)
              node.metadata.assetBindings = old.metadata.assetBindings;
            continue;
          }
          bindMessageAssets(
            node,
            libraries.get(ownerId),
            old?.status === "complete" ? old : undefined,
            external.get(ownerId)
          );
        }
      }
      if (accepted) {
        document.history = accepted.history;
        document.historyIndex = accepted.historyIndex;
        document = normalizeDocument(document);
      }
      if (importing) this.snapshots.invalidateNow(document.id);
      if (
        (!importing ||
          !previous?.document_json ||
          fingerprint(
            JSON.parse(String(previous.document_json)).contextTrajectory ?? []
          ) === fingerprint(document.contextTrajectory ?? [])) &&
        previous?.document_json !== null &&
        previous?.content_hash ===
          (previous?.body_hash ? sessionFingerprint : fingerprint)(
            importing ? normalizeDocument(document) : document
          )
      )
        return {
          id: document.id,
          revision: Number(previous.revision),
          deleted: false,
          contentHash: String(previous.content_hash),
        };
      if (previous?.document_json === null) {
        this.database
          .prepare(
            "UPDATE request_snapshots SET revision=0,body_json=NULL WHERE id=?"
          )
          .run(document.id);
      }
      return this.put(document, Number(previous?.revision ?? 0) + 1, importing);
    });
  }
  async updateIndex(
    command: SessionRepositoryRpc["sessions.updateIndex"]["params"]
  ) {
    assertArguments(command);
    assertArguments(command.index);
    const input: SessionRepositoryRpc["sessions.updateIndex"]["params"] =
      structuredClone(command);
    await this.ensureInitialized();
    return this.accepted(input, "index", () => {
      const fields = input.fields;
      if (
        fields !== undefined &&
        (!Array.isArray(fields) ||
          !fields.length ||
          fields.some(
            (key) => !["name", "isFavorite", "favoriteFolderId"].includes(key)
          ))
      )
        fail("INVALID_SESSION", "会话列表字段无效");
      const previous = this.expected(input.id, input.expectedRevision, {
        metadataOnly: true,
        allowNewer: !!fields,
      })!;
      const base = fields
        ? { previousRevision: Number(previous.revision) }
        : {};
      if (input.index.id !== input.id)
        fail("INVALID_SESSION_ID", "会话标识不一致");
      if (
        typeof input.index.name !== "string" ||
        typeof input.index.updatedAt !== "string" ||
        (input.index.isFavorite !== undefined &&
          typeof input.index.isFavorite !== "boolean") ||
        (input.index.favoriteFolderId != null &&
          typeof input.index.favoriteFolderId !== "string") ||
        (input.index.displayAgentId != null &&
          typeof input.index.displayAgentId !== "string")
      )
        fail("INVALID_SESSION", "会话索引格式无效");
      const index = JSON.parse(String(previous.index_json));
      const before = fingerprint(sessionMetadata(index));
      for (const key of fields ?? SESSION_METADATA_FIELDS) {
        if (input.index[key] === undefined) delete index[key];
        else index[key] = input.index[key];
      }
      if (before === fingerprint(sessionMetadata(index)))
        return {
          ...base,
          id: input.id,
          revision: Number(previous.revision),
          deleted: false,
          contentHash: String(previous.content_hash),
        };
      if (fields) index.updatedAt = new Date().toISOString();
      // Old rows acquire the body fingerprint once; subsequent metadata edits read only small rows.
      const bodyHash =
        typeof previous.body_hash === "string"
          ? previous.body_hash
          : sessionBodyHash(documentFromRow(this.row(input.id)!));
      const revision = Number(previous.revision) + 1;
      index.repositoryRevision = revision;
      const hash = fingerprint({ bodyHash, metadata: sessionMetadata(index) });
      if (typeof previous.body_hash !== "string")
        this.database
          .prepare(
            "INSERT INTO session_body_hashes(id,body_hash) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body_hash=excluded.body_hash"
          )
          .run(input.id, bodyHash);
      this.putHeader(input.id, revision, index, hash);
      this.searchIndex.advanceMetadata(
        input.id,
        revision,
        JSON.parse(String(previous.index_json)).name !== index.name
      );
      return {
        ...base,
        id: input.id,
        revision,
        deleted: false,
        contentHash: hash,
      };
    });
  }
  async delete(command: SessionCommand) {
    assertArguments(command);
    const input = structuredClone(command);
    await this.ensureInitialized();
    return this.accepted(input, "delete", () => {
      const previous = this.expected(input.id, input.expectedRevision)!;
      const revision = Number(previous.revision) + 1;
      this.snapshots.invalidateNow(input.id);
      this.generations.interruptSessionNow(
        input.id,
        "会话已删除，本次生成已中断"
      );
      this.compressions.interruptSessionNow(
        input.id,
        "会话已删除，本次压缩已中断"
      );
      this.searchIndex.invalidate(input.id);
      this.database
        .prepare(
          "UPDATE sessions SET revision=?, document_json=NULL WHERE id=?"
        )
        .run(revision, input.id);
      this.putHeader(
        input.id,
        revision,
        JSON.parse(String(previous.index_json)),
        String(previous.content_hash),
        true
      );
      this.database
        .prepare(
          "INSERT INTO request_snapshots(id,revision,body_json) VALUES(?,0,NULL) ON CONFLICT(id) DO UPDATE SET body_json=NULL"
        )
        .run(input.id);
      return {
        id: input.id,
        revision,
        deleted: true,
        contentHash: String(previous.content_hash),
      };
    });
  }
  async saveFolders(
    command: SessionRepositoryRpc["sessions.saveFolders"]["params"]
  ) {
    assertArguments(command);
    const input = structuredClone(command);
    const folders = this.validFolders(input.folders);
    await this.ensureInitialized();
    return this.accepted(input, "folders", () => {
      const current = this.meta("folders")!;
      if (
        !Number.isSafeInteger(input.expectedRevision) ||
        input.expectedRevision !== current.revision
      )
        fail("SESSION_REVISION_CONFLICT", "收藏夹已更新，请重新加载后重试");
      const revision =
        fingerprint(folders) === fingerprint(current.folders)
          ? current.revision
          : current.revision + 1;
      this.setMeta("folders", { folders, revision });
      return { revision };
    });
  }
  materialize(id: string): Promise<string> {
    return this.track(() => this.materializeFile(id));
  }
  private async materializeFile(id: string): Promise<string> {
    const snapshot = await this.get(id);
    if (!snapshot) fail("SESSION_NOT_FOUND", "会话已删除或尚未保存");
    const filename = this.safe(`llm-chat/session-exports/${id}.json`);
    const raw = await this.optional(`llm-chat/session-exports/${id}.json`);
    const previous = this.database
      .prepare("SELECT * FROM exports WHERE id=?")
      .get(id);
    // Keep unimported external edits intact when the user opens the file again.
    if (
      raw !== null &&
      (!previous || fingerprint(raw) !== previous.content_hash)
    )
      return filename;
    const body = JSON.stringify(
      {
        ...snapshot.index,
        ...snapshot.detail,
        _repositoryRevision: snapshot.index.repositoryRevision,
      },
      null,
      2
    );
    await writeAtomic(filename, body);
    this.database
      .prepare(
        "INSERT INTO exports(id,revision,content_hash) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,content_hash=excluded.content_hash"
      )
      .run(id, snapshot.index.repositoryRevision!, fingerprint(body));
    return filename;
  }
  refreshFile(command: SessionCommand) {
    return this.track(() => this.refreshFileNow(command));
  }
  private async refreshFileNow(command: SessionCommand) {
    assertArguments(command);
    const input = structuredClone(command);
    identity(input.id);
    await this.ensureInitialized();
    // Read accepted receipt first: deleted/edited entities do not change a retry.
    const prior = this.database
      .prepare("SELECT fingerprint,receipt_json FROM operations WHERE id=?")
      .get(input.operationId);
    const key = fingerprint({ kind: "refresh", command: input });
    if (prior) {
      if (prior.fingerprint !== key)
        fail("SESSION_OPERATION_CONFLICT", "同一操作标识已用于其他会话操作");
      return JSON.parse(String(prior.receipt_json)) as SessionWriteReceipt;
    }
    // The legacy sessions directory is a migration source. Reload can import
    // only an editable export carrying the SQLite revision it was based on.
    const raw = await this.optional(
      `llm-chat/session-exports/${input.id}.json`
    );
    if (raw === null)
      fail("SESSION_FILE_MISSING", "会话编辑文件不存在，请先打开会话文件");
    let value: SessionDocument;
    try {
      value = JSON.parse(raw);
    } catch {
      fail("INVALID_SESSION_FILE", "会话文件无法解析，请修正 JSON 后重试");
    }
    if (
      (value as unknown as { _repositoryRevision?: unknown })
        ._repositoryRevision !== input.expectedRevision
    )
      fail("SESSION_REVISION_CONFLICT", "会话编辑文件来自旧版本，请先合并修改");
    const document = normalizeDocument(value!);
    if (document.id !== input.id)
      fail("INVALID_SESSION_ID", "会话文件标识不一致");
    await this.backup({ id: input.id, relative: "refresh", raw });
    return this.accepted(input, "refresh", () => {
      const previous = this.expected(input.id, input.expectedRevision)!;
      const receipt = this.put(document, Number(previous.revision) + 1);
      this.database
        .prepare("UPDATE exports SET content_hash=? WHERE id=?")
        .run(fingerprint(raw), input.id);
      return receipt;
    });
  }
  private snapshotFile(value: unknown, id: string): SessionRequestSnapshotFile {
    assertArguments(value);
    if (
      value.schemaVersion !== 1 ||
      value.sessionId !== id ||
      !Array.isArray(value.attempts) ||
      Buffer.byteLength(JSON.stringify(value), "utf8") >
        SNAPSHOT_LIMITS.sessionBytes
    )
      fail(
        "INVALID_REQUEST_SNAPSHOTS",
        "请求记录损坏或过大，请清空当前会话记录"
      );
    return structuredClone(value) as unknown as SessionRequestSnapshotFile;
  }
  async readSnapshotHistory(id: string) {
    // Header-only reads still migrate legacy files before we query the row index.
    const header = await this.readSnapshots(id, true);
    const row = this.database
      .prepare(
        "SELECT json_extract(document_json, '$.contextTrajectory') AS entries FROM sessions WHERE id=?"
      )
      .get(id);
    return {
      ...(header
        ? readSnapshotIndex(this.database, id)
        : { attempts: [], detailBytes: 0 }),
      entries: row?.entries
        ? (JSON.parse(String(row.entries)) as NonNullable<
            SessionDocument["contextTrajectory"]
          >)
        : [],
    };
  }
  readSnapshots(
    id: string,
    headerOnly = false
  ): Promise<SessionRequestSnapshotFile | null> {
    identity(id);
    return this.track(async () => {
      await this.ensureInitialized();
      if (
        !this.database
          .prepare(
            "SELECT 1 FROM sessions WHERE id=? AND document_json IS NOT NULL"
          )
          .get(id)
      )
        return null;
      let row = this.database
        .prepare("SELECT revision,body_json FROM request_snapshots WHERE id=?")
        .get(id);
      if (!row) {
        const raw = await this.optional(
          `llm-chat/request-snapshots/${id}.json`
        );
        if (
          raw === null ||
          !this.database
            .prepare(
              "SELECT 1 FROM sessions WHERE id=? AND document_json IS NOT NULL"
            )
            .get(id)
        )
          return null;
        const file = this.snapshotFile(JSON.parse(raw), id);
        const revision = file._persistence?.revision ?? 0;
        if (!Number.isSafeInteger(revision) || revision < 0)
          fail("INVALID_REQUEST_SNAPSHOTS", "请求记录版本无效");
        this.database
          .prepare(
            "INSERT OR IGNORE INTO request_snapshots(id,revision,body_json) VALUES(?,?,?)"
          )
          .run(id, revision, JSON.stringify(file));
        row = this.database
          .prepare(
            "SELECT revision,body_json FROM request_snapshots WHERE id=?"
          )
          .get(id);
      }
      if (!row) return null;
      if (row.body_json && JSON.parse(String(row.body_json)).attempts.length)
        this.atomic(() => migrateSnapshotRows(this.database, id));
      if (headerOnly) {
        const header = this.database
          .prepare(
            "SELECT revision,body_json FROM request_snapshots WHERE id=?"
          )
          .get(id)!;
        return header.body_json ? JSON.parse(String(header.body_json)) : null;
      }
      return readSnapshotRows(this.database, id);
    });
  }
  storageUsage(compact = false) {
    return this.track(async () => {
      await this.ensureInitialized();
      const { readDatabaseStorage, compactDatabase } =
        await import("../repository-archive/storage");
      const relative = "llm-chat/session-repository.sqlite";
      return compact
        ? compactDatabase(this.root, relative, this.database)
        : readDatabaseStorage(this.root, relative, this.database).then(
            (before) => ({ before, after: before })
          );
    });
  }
  prepareSnapshot(relative?: string) {
    return this.track(async () => {
      await this.ensureInitialized();
      return prepareRepositorySnapshot(
        this.root,
        relative ?? `llm-chat/session-transfer/${crypto.randomUUID()}.sqlite`,
        () => this.database
      );
    });
  }
  exportRepository(): Promise<string> {
    return this.track(async () => {
      const snapshot = await this.prepareSnapshot();
      try {
        snapshot.write();
        return snapshot.path;
      } catch (error) {
        await snapshot.dispose();
        throw error;
      }
    });
  }
  async fileImportReceipt(
    command: RepositoryFileRestoreCommand
  ): Promise<RepositoryFileRestoreReceipt | undefined> {
    await this.ensureInitialized();
    const prior = this.database
      .prepare("SELECT fingerprint,receipt_json FROM operations WHERE id=?")
      .get(command.operationId);
    if (!prior) return undefined;
    if (prior.fingerprint !== fingerprint({ kind: "import-files", command }))
      fail("SESSION_OPERATION_CONFLICT", "同一操作标识已用于其他会话操作");
    return JSON.parse(String(prior.receipt_json));
  }
  commitFileImport(
    command: RepositoryFileRestoreCommand,
    counts: { fileCount: number; mergedCount: number }
  ): Promise<RepositoryFileRestoreReceipt> {
    const input = structuredClone(command),
      receipt = structuredClone(counts);
    return this.track(async () => {
      await this.ensureInitialized();
      return this.accepted(input, "import-files", () => ({
        sessionCount: 0,
        taskCount: 0,
        ...receipt,
      }));
    });
  }
  async repositoryImportReceipt(
    command: SessionRepositoryRpc["sessions.importRepository"]["params"] & {
      tools?: string;
      domains?: import("../../shared/runtime/repository-archive").RepositoryDomainFiles;
      files?: string;
    }
  ): Promise<
    | {
        sessionCount: number;
        taskCount?: number;
        fileCount?: number;
        mergedCount?: number;
      }
    | undefined
  > {
    await this.ensureInitialized();
    const prior = this.database
      .prepare("SELECT fingerprint,receipt_json FROM operations WHERE id=?")
      .get(command.operationId);
    if (!prior) return undefined;
    if (prior.fingerprint !== fingerprint({ kind: "import", command }))
      fail("SESSION_OPERATION_CONFLICT", "同一操作标识已用于其他会话操作");
    return JSON.parse(String(prior.receipt_json));
  }
  importRepository(
    command: SessionRepositoryRpc["sessions.importRepository"]["params"],
    companion?: RepositoryRestoreCompanion,
    domains?: import("../../shared/runtime/repository-archive").RepositoryDomainFiles,
    files?: string,
    fileCounts?: { fileCount: number; mergedCount: number }
  ): Promise<{
    sessionCount: number;
    taskCount?: number;
    fileCount?: number;
    mergedCount?: number;
  }> {
    assertArguments(command);
    const input = structuredClone(command);
    const receiptInput = {
      ...input,
      ...(companion ? { tools: companion.relative } : {}),
      ...(domains ? { domains } : {}),
      ...(files ? { files } : {}),
    };
    return this.track(async () => {
      await this.ensureInitialized();
      const prior = this.database
        .prepare("SELECT fingerprint,receipt_json FROM operations WHERE id=?")
        .get(input.operationId);
      if (prior) {
        if (
          prior.fingerprint !==
          fingerprint({ kind: "import", command: receiptInput })
        )
          fail("SESSION_OPERATION_CONFLICT", "同一操作标识已用于其他会话操作");
        return JSON.parse(String(prior.receipt_json));
      }
      if (
        typeof input.merge !== "boolean" ||
        typeof input.relative !== "string" ||
        (!/^llm-chat\/session-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
          input.relative
        ) &&
          !isRepositoryInputPath(input.relative, "sessions"))
      )
        fail("INVALID_SESSION_ARCHIVE", "会话备份路径无效");
      const filename = this.safe(input.relative);
      const info = await fs.lstat(filename);
      if (!info.isFile() || info.isSymbolicLink() || !info.size)
        fail("INVALID_SESSION_ARCHIVE", "会话备份文件无效");
      // Native archive extraction writes an ordinary file in the confined staging
      // directory. SQLite attaches it only for reading the validated snapshot.
      const db = this.database;
      return restoreTransaction(db, filename, companion, (applyTools) => {
        if (
          ![1, 2, 3, 4].includes(
            Number(
              db.prepare("PRAGMA restored.user_version").get()?.user_version
            )
          ) ||
          db
            .prepare(
              "SELECT value_json FROM restored.metadata WHERE id='migrationComplete'"
            )
            .get()?.value_json !== "true"
        )
          fail("INVALID_SESSION_ARCHIVE", "会话备份格式无效或版本过新");
        const hasHeaders = !!db
          .prepare(
            "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='session_headers'"
          )
          .get();
        const rows = db
          .prepare(
            hasHeaders
              ? "SELECT s.id,COALESCE(h.revision,s.revision) AS revision,COALESCE(h.index_json,s.index_json) AS index_json,s.document_json,COALESCE(h.content_hash,s.content_hash) AS content_hash FROM restored.sessions s LEFT JOIN restored.session_headers h ON h.id=s.id"
              : "SELECT id,revision,index_json,document_json,content_hash FROM restored.sessions"
          )
          .all();
        const sessions = rows.map((row) => {
          identity(row.id);
          if (!Number.isSafeInteger(row.revision) || Number(row.revision) < 1)
            fail("INVALID_SESSION_ARCHIVE", "会话备份版本无效");
          if (row.document_json === null)
            return {
              id: row.id,
              revision: Number(row.revision),
              document: null,
            };
          const document = normalizePortableDocument(documentFromRow(row));
          if (document.id !== row.id)
            fail("INVALID_SESSION_ARCHIVE", "会话备份标识不一致");
          return { id: row.id, revision: Number(row.revision), document };
        });
        const folders = this.validFolders(
          JSON.parse(
            String(
              db
                .prepare(
                  "SELECT value_json FROM restored.metadata WHERE id='folders'"
                )
                .get()?.value_json
            )
          ).folders
        );
        const snapshotRows = db
          .prepare(
            "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='request_snapshots'"
          )
          .get()
          ? db
              .prepare(
                "SELECT id,revision,body_json FROM restored.request_snapshots"
              )
              .all()
          : [];
        const archivedSnapshotRows = !!db
          .prepare(
            "SELECT name FROM restored.sqlite_master WHERE type='table' AND name='request_snapshot_attempts'"
          )
          .get();
        for (const row of snapshotRows) {
          identity(row.id);
          if (!Number.isSafeInteger(row.revision) || Number(row.revision) < 0)
            fail("INVALID_SESSION_ARCHIVE", "请求记录备份版本无效");
          if (row.body_json)
            row.body_json = JSON.stringify(
              this.snapshotFile(
                readSnapshotRows(
                  db,
                  String(row.id),
                  "restored",
                  archivedSnapshotRows
                ),
                String(row.id)
              )
            );
        }
        const operations = db
          .prepare(
            "SELECT id,fingerprint,receipt_json FROM restored.operations"
          )
          .all();
        for (const operation of operations) {
          const receipt = JSON.parse(String(operation.receipt_json));
          if (
            typeof operation.id !== "string" ||
            !operation.id ||
            typeof operation.fingerprint !== "string" ||
            !/^[a-f0-9]{64}$/.test(operation.fingerprint) ||
            !receipt ||
            typeof receipt !== "object"
          )
            fail("INVALID_SESSION_ARCHIVE", "会话备份回执无效");
        }
        return this.accepted(receiptInput, "import", () => {
          const taskCount = applyTools?.();
          if (!input.merge) {
            this.snapshots.invalidateAllNow();
            this.searchIndex.invalidate();
            // Retain tombstones and receipts; restore advances each local entity
            // so an editor opened before restoration cannot overwrite it.
            db.exec(
              "UPDATE sessions SET revision=revision+1,document_json=NULL; UPDATE session_headers SET revision=revision+1,deleted=1; UPDATE request_snapshots SET revision=revision+1,body_json=NULL;"
            );
          }
          const importedIds = new Map<
            string,
            { sourceRevision: number; revision: number }
          >();
          for (const value of sessions) {
            const current = this.row(value.id);
            if (input.merge && current) continue;
            const revision =
              Math.max(Number(current?.revision ?? 0), value.revision) + 1;
            this.snapshots.invalidateNow(value.id);
            importedIds.set(value.id, {
              sourceRevision: value.revision,
              revision,
            });
            if (value.document) this.put(value.document, revision, true);
            else {
              this.searchIndex.invalidate(value.id);
              db.prepare(
                "INSERT INTO sessions(id,revision,index_json,document_json,content_hash) VALUES(?,?,?,NULL,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,document_json=NULL"
              ).run(value.id, revision, JSON.stringify({ id: value.id }), "");
              this.putHeader(
                String(value.id),
                revision,
                { id: value.id },
                "",
                true
              );
            }
          }
          for (const row of snapshotRows) {
            if (!importedIds.has(String(row.id))) continue;
            if (
              input.merge &&
              this.database
                .prepare("SELECT id FROM request_snapshots WHERE id=?")
                .get(row.id)
            )
              continue;
            const current = db
              .prepare("SELECT revision FROM request_snapshots WHERE id=?")
              .get(row.id);
            const revision =
              Math.max(Number(current?.revision ?? 0), Number(row.revision)) +
              1;
            let body: string | null = null;
            if (row.body_json && this.row(String(row.id))?.document_json) {
              const file = this.snapshotFile(
                JSON.parse(String(row.body_json)),
                String(row.id)
              );
              file._persistence = { revision };
              body = JSON.stringify(file);
            }
            replaceSnapshotRows(
              db,
              String(row.id),
              body ? JSON.parse(body) : null,
              revision
            );
          }
          const currentFolders = this.meta("folders")!;
          const merged = input.merge
            ? [
                ...currentFolders.folders,
                ...folders.filter(
                  (folder) =>
                    !currentFolders.folders.some(
                      (current) => current.id === folder.id
                    )
                ),
              ]
            : folders;
          this.setMeta("folders", {
            revision: currentFolders.revision + 1,
            folders: merged,
          });
          const skippedGenerations = this.generations.importFromArchiveNow(
            importedIds,
            !input.merge
          );
          const skippedCompressions = this.compressions.importFromArchiveNow(
            importedIds,
            !input.merge
          );
          restoreSubAgentsNow(db, importedIds, !input.merge);
          this.subAgents.backfillNavigationNow();
          for (const operation of operations) {
            const current = db
              .prepare("SELECT fingerprint FROM operations WHERE id=?")
              .get(operation.id);
            // Merge preserves existing sessions. A skipped run must not leave a new orphan receipt.
            if (
              !current &&
              (skippedGenerations.has(String(operation.id)) ||
                skippedCompressions.has(String(operation.id)))
            )
              continue;
            if (current && current.fingerprint !== operation.fingerprint)
              fail(
                "SESSION_OPERATION_CONFLICT",
                "备份回执与当前保存记录冲突，请使用会话导入入口处理内容"
              );
            db.prepare(
              "INSERT OR IGNORE INTO operations(id,fingerprint,receipt_json) VALUES(?,?,?)"
            ).run(operation.id, operation.fingerprint, operation.receipt_json);
          }
          return {
            sessionCount: sessions.filter((value) => value.document).length,
            ...(taskCount === undefined ? {} : { taskCount }),
            ...fileCounts,
          };
        });
      });
    });
  }
  private diagnosticsNow(): SessionRepositoryIssue[] {
    return this.database
      .prepare("SELECT id,source,message FROM issues ORDER BY source")
      .all() as unknown as SessionRepositoryIssue[];
  }
  async diagnostics() {
    await this.ensureInitialized();
    return this.diagnosticsNow();
  }
  reconcile(): Promise<SessionCatalog> {
    return this.track(() => this.reconcileNow());
  }
  private async reconcileNow() {
    await this.ensureInitialized();
    const sources = await this.readSources();
    for (const source of sources)
      if (!this.row(source.id)) await this.backup(source);
    this.atomic(() => {
      for (const source of sources) this.importSource(source);
    });
    return this.list();
  }
  clearQuarantine() {
    return this.track(() => this.clearQuarantineNow());
  }
  private async clearQuarantineNow() {
    await this.ensureInitialized();
    const dir = this.safe("llm-chat/sessions-corrupt");
    const entries = await fs
      .readdir(dir, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    let count = 0;
    for (const entry of entries)
      if (
        entry.isFile() &&
        !entry.isSymbolicLink() &&
        entry.name !== "corruption-manifest.json"
      ) {
        await fs.unlink(this.safe("llm-chat/sessions-corrupt/" + entry.name));
        count++;
      }
    return count;
  }
  close(): Promise<void> {
    if (this.stopped) return this.stopped;
    this.closing = true;
    return (this.stopped = (async () => {
      await Promise.allSettled([...this.inFlight]);
      await this.initialized?.catch((error) =>
        logger.warn("会话仓储初始化未完成", error)
      );
      this.db?.close();
      this.db = undefined;
    })());
  }
}
