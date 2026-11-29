// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isRepositoryInputPath } from "../../shared/runtime/repository-archive";

import fs from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import {
  importLegacyAsyncTasks,
  LEGACY_ASYNC_FILE,
  LEGACY_ASYNC_BACKUP,
} from "./legacy-async";
import { writeAtomic } from "../../background-runtime/host/application-files";
import { prepareRepositorySnapshot } from "../repository-archive/snapshot";
import path from "node:path";
import { prepareToolRestore } from "./repository-restore";
import { ToolRuntimeError } from "./types";
import type { RepositoryRestoreCompanion } from "../repository-archive/restore";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import type {
  ToolTaskHistoryQuery,
  ToolTaskHistoryPage,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import { taskHistoryQuery } from "./task-history";
import type {
  StoredToolTask,
  ToolRuntimeState,
  ToolRuntimeStorage,
  ChatTaskHistoryScope,
} from "./storage";

const LEGACY = "backend/tool-runtime.json";
const BACKUP = "backend/tool-runtime.legacy-backup.json";
const DATABASE = "backend/tool-runtime.sqlite";
const MAX_LEGACY_BYTES = 32 * 1024 * 1024;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS tool_legacy_imports(source TEXT PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_runtime_state(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,settings_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_tasks(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,ordinal INTEGER NOT NULL,fingerprint TEXT NOT NULL,snapshot_json TEXT NOT NULL,admission_json TEXT);
CREATE TABLE IF NOT EXISTS tool_results(task_id TEXT PRIMARY KEY REFERENCES tool_tasks(id) ON DELETE CASCADE,result_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_archives(task_id TEXT PRIMARY KEY REFERENCES tool_tasks(id) ON DELETE CASCADE,archived_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tool_task_order ON tool_tasks(ordinal);
CREATE INDEX IF NOT EXISTS tool_task_history ON tool_tasks(json_extract(snapshot_json,'$.createdAt') DESC,id DESC);
CREATE INDEX IF NOT EXISTS tool_task_domain ON tool_tasks(json_extract(snapshot_json,'$.toolId'));
CREATE INDEX IF NOT EXISTS tool_task_generation ON tool_tasks(json_extract(snapshot_json,'$.owner.generationId'));
`;

/** Receipts and results commit together without sharing the legacy JSON size ceiling. */
export class NodeToolRuntimeStorage implements ToolRuntimeStorage {
  private db?: SessionDatabase;
  private opening?: Promise<SessionDatabase>;
  private legacy?: Buffer;
  private asyncLegacy?: { bytes: Buffer; records: StoredToolTask[] };
  constructor(private root: string) {}

  private database(): Promise<SessionDatabase> {
    return (this.opening ??= (async () => {
      const target = applicationPath(this.root, DATABASE);

      await fs.mkdir(path.dirname(target), { recursive: true });
      const db = await openSessionDatabase(target);
      try {
        await fs.chmod(target, 0o600);
        db.exec(SCHEMA);
        return (this.db = db);
      } catch (error) {
        db.close();
        throw error;
      }
    })());
  }
  private async readSource(
    relative: string
  ): Promise<{ value: unknown; bytes: Buffer } | undefined> {
    const target = applicationPath(this.root, relative);
    let file;
    try {
      file = await fs.open(target, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_LEGACY_BYTES)
        throw new Error("工具运行记录文件大小无效");
      const buffer = Buffer.alloc(
        Math.min(info.size + 1, MAX_LEGACY_BYTES + 1)
      );
      let size = 0;
      while (size < buffer.length) {
        const read = await file.read(buffer, size, buffer.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      if (size > info.size || size > MAX_LEGACY_BYTES)
        throw new Error("工具运行记录在读取时发生变化");

      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, size)
      );
      const value: unknown = JSON.parse(text);
      return { value, bytes: Buffer.from(buffer.subarray(0, size)) };
    } finally {
      await file.close();
    }
  }
  async read(): Promise<unknown> {
    const db = await this.database();
    const state = db
      .prepare(
        "SELECT version,settings_json FROM tool_runtime_state WHERE id=1"
      )
      .get();
    let base: unknown;
    if (!state) {
      const legacy = await this.readSource(LEGACY);
      if (legacy) {
        this.legacy = legacy.bytes;
        base = legacy.value;
      }
    } else {
      if (state.version !== 1) throw new Error("工具运行记录版本无效");
      const tasks = db
        .prepare(
          `SELECT t.*,r.result_json FROM tool_tasks t LEFT JOIN tool_results r ON r.task_id=t.id WHERE NOT EXISTS(SELECT 1 FROM tool_archives a WHERE a.task_id=t.id) ORDER BY t.ordinal,t.id`
        )
        .all();
      base = {
        version: 1,
        settings: JSON.parse(String(state.settings_json)),
        tasks: tasks.map((row) => {
          const snapshot = JSON.parse(String(row.snapshot_json));
          if (row.result_json !== null)
            snapshot.result = JSON.parse(String(row.result_json));
          return {
            fingerprint: row.fingerprint,
            snapshot,
            ...(row.admission_json === null
              ? {}
              : { admission: JSON.parse(String(row.admission_json)) }),
          };
        }),
      };
    }
    {
      const source = await this.readSource(LEGACY_ASYNC_FILE);
      const hash =
        source && createHash("sha256").update(source.bytes).digest("hex");
      const imported = db
        .prepare("SELECT hash FROM tool_legacy_imports WHERE source=?")
        .get(LEGACY_ASYNC_FILE);
      if (source && imported?.hash !== hash) {
        const records = importLegacyAsyncTasks(source.value);
        const value = (base ?? {
          version: 1,
          settings: { revision: 0, tools: {} },
          tasks: [],
        }) as ToolRuntimeState;
        if (!Array.isArray(value.tasks))
          throw new ToolRuntimeError("INVALID_STORAGE", "工具运行记录格式无效");
        const fresh: StoredToolTask[] = [];
        for (const record of records) {
          const current =
            value.tasks.find(
              (r) =>
                r.snapshot?.id === record.snapshot.id ||
                r.snapshot?.operationId === record.snapshot.operationId
            ) ??
            (await this.findTask({ id: record.snapshot.id })) ??
            (await this.findTask({ operationId: record.snapshot.operationId }));
          if (current) {
            if (
              current.snapshot.id !== record.snapshot.id ||
              current.snapshot.operationId !== record.snapshot.operationId ||
              current.fingerprint !== record.fingerprint
            )
              throw new ToolRuntimeError(
                "LEGACY_TASK_CONFLICT",
                "旧异步任务标识与后台记录冲突，原文件已保留，请检查后重新启动"
              );
          } else fresh.push(record);
        }
        this.asyncLegacy = { bytes: source.bytes, records: fresh };
        base = { ...value, tasks: [...value.tasks, ...fresh] };
      }
    }
    return base;
  }
  async write(state: ToolRuntimeState, taskIds?: readonly string[]) {
    const db = await this.database();
    // Runtime validates the legacy document before its first commit. Preserve the exact source first.
    if (this.legacy !== undefined) {
      const backup = applicationPath(this.root, BACKUP);
      try {
        await fs.writeFile(backup, this.legacy, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!(await fs.readFile(backup)).equals(this.legacy))
          throw new Error("工具运行记录迁移备份已存在且内容不同，请先检查备份");
      }
    }
    if (this.asyncLegacy) {
      const backup = applicationPath(
        this.root,
        LEGACY_ASYNC_BACKUP +
          createHash("sha256").update(this.asyncLegacy.bytes).digest("hex") +
          ".json"
      );
      let bytes: Buffer | undefined;
      try {
        bytes = await fs.readFile(backup);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      }
      if (bytes && !bytes.equals(this.asyncLegacy.bytes))
        throw new ToolRuntimeError(
          "LEGACY_TASK_BACKUP_CONFLICT",
          "旧异步任务备份内容不同，请检查后重新启动"
        );
      if (!bytes) await writeAtomic(backup, this.asyncLegacy.bytes, 0o600);
      const current = await this.readSource(LEGACY_ASYNC_FILE);
      if (!current || !current.bytes.equals(this.asyncLegacy.bytes))
        throw new ToolRuntimeError(
          "LEGACY_TASK_CHANGED",
          "旧异步任务在迁移时发生变化，请重新启动"
        );
    }
    // Legacy imports always capture every record, including already-terminal tasks.
    const replace = taskIds === undefined || this.legacy !== undefined;
    const selected = replace
      ? undefined
      : new Set([
          ...(taskIds ?? []),
          ...(this.asyncLegacy?.records.map((r) => r.snapshot.id) ?? []),
        ]);
    const put = db.prepare(
      `INSERT INTO tool_tasks(id,operation_id,ordinal,fingerprint,snapshot_json,admission_json) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET operation_id=excluded.operation_id,fingerprint=excluded.fingerprint,snapshot_json=excluded.snapshot_json,admission_json=excluded.admission_json`
    );
    const result = db.prepare(
      `INSERT INTO tool_results(task_id,result_json) VALUES(?,?) ON CONFLICT(task_id) DO UPDATE SET result_json=excluded.result_json`
    );
    const removeResult = db.prepare("DELETE FROM tool_results WHERE task_id=?");
    db.exec("BEGIN IMMEDIATE");
    try {
      if (replace)
        db.exec(
          "DELETE FROM tool_tasks WHERE id NOT IN (SELECT task_id FROM tool_archives)"
        );
      db.prepare(
        "INSERT INTO tool_runtime_state(id,version,settings_json) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,settings_json=excluded.settings_json"
      ).run(state.version, JSON.stringify(state.settings));
      // Stable acceptance order survives hot eviction and keeps historical audit cursors meaningful.
      let ordinal =
        Number(
          db
            .prepare(
              "SELECT COALESCE(MAX(ordinal),-1) AS ordinal FROM tool_tasks"
            )
            .get()?.ordinal
        ) + 1;
      state.tasks.forEach((record: StoredToolTask) => {
        if (selected && !selected.has(record.snapshot.id)) return;
        const { result: value, ...snapshot } = record.snapshot;
        put.run(
          snapshot.id,
          snapshot.operationId,
          ordinal++,
          record.fingerprint,
          JSON.stringify(snapshot),
          record.admission ? JSON.stringify(record.admission) : null
        );
        if (value === undefined) removeResult.run(snapshot.id);
        else result.run(snapshot.id, JSON.stringify(value));
      });
      if (this.asyncLegacy)
        db.prepare(
          "INSERT INTO tool_legacy_imports(source,hash) VALUES(?,?) ON CONFLICT(source) DO UPDATE SET hash=excluded.hash"
        ).run(
          LEGACY_ASYNC_FILE,
          createHash("sha256").update(this.asyncLegacy.bytes).digest("hex")
        );
      db.exec("COMMIT");
      this.legacy = undefined;
      this.asyncLegacy = undefined;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // SQLite can roll a transaction back itself on disk exhaustion.
      }
      throw error;
    }
  }
  async findTask(
    key: { id: string } | { operationId: string }
  ): Promise<StoredToolTask | undefined> {
    const db = await this.database();
    const row = db
      .prepare(
        "SELECT t.*,r.result_json FROM tool_tasks t LEFT JOIN tool_results r ON r.task_id=t.id WHERE " +
          ("id" in key ? "t.id=?" : "t.operation_id=?")
      )
      .get("id" in key ? key.id : key.operationId);
    if (!row) return undefined;
    const snapshot = JSON.parse(String(row.snapshot_json));
    if (row.result_json !== null)
      snapshot.result = JSON.parse(String(row.result_json));
    return {
      fingerprint: String(row.fingerprint),
      snapshot,
      ...(row.admission_json === null
        ? {}
        : { admission: JSON.parse(String(row.admission_json)) }),
    };
  }
  async history(
    input: ToolTaskHistoryQuery,
    scope?: ChatTaskHistoryScope
  ): Promise<ToolTaskHistoryPage> {
    const query = taskHistoryQuery(input);
    const db = await this.database();
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (query.toolId) {
      where.push("json_extract(snapshot_json,'$.toolId')=?");
      values.push(query.toolId);
    }
    if (scope) {
      where.push(
        "json_extract(snapshot_json,'$.owner.sessionId')=?",
        "json_extract(snapshot_json,'$.agent.id')=?",
        `json_extract(snapshot_json,'$.method') IN (${scope.methods.map(() => "?").join(",")})`
      );
      values.push(scope.sessionId, scope.agentId, ...scope.methods);
    }
    if (query.before) {
      where.push(
        "(json_extract(snapshot_json,'$.createdAt') < ? OR (json_extract(snapshot_json,'$.createdAt') = ? AND id < ?))"
      );
      values.push(
        query.before.createdAt,
        query.before.createdAt,
        query.before.id
      );
    }
    const rows = db
      .prepare(
        "SELECT snapshot_json" +
          (scope ? ",r.result_json -> '$.assetIds' AS asset_ids" : "") +
          " FROM tool_tasks t" +
          (scope ? " LEFT JOIN tool_results r ON r.task_id=t.id" : "") +
          (where.length ? " WHERE " + where.join(" AND ") : "") +
          " ORDER BY json_extract(snapshot_json,'$.createdAt') DESC,id DESC LIMIT ?"
      )
      .all(...values, query.limit + 1);
    const more = rows.length > query.limit;
    const tasks = rows.slice(0, query.limit).map((row) => {
      const task = JSON.parse(String(row.snapshot_json)) as ToolTaskSnapshot;
      if (typeof row.asset_ids === "string") {
        const assetIds: unknown = JSON.parse(row.asset_ids);
        if (Array.isArray(assetIds)) task.result = { assetIds };
      }
      return task;
    });
    const last = tasks[tasks.length - 1];
    return {
      tasks,
      ...(more && last
        ? { next: { createdAt: last.createdAt, id: last.id } }
        : {}),
    };
  }
  async project(filter: {
    toolId?: string;
    generationId?: string;
    results?: boolean;
    includeId?: string;
  }): Promise<ToolTaskSnapshot[]> {
    const db = await this.database();
    const where: string[] = [];
    const values: string[] = [];
    if (filter.toolId) {
      where.push(
        filter.includeId
          ? "(json_extract(t.snapshot_json,'$.toolId')=? OR t.id=?)"
          : "json_extract(t.snapshot_json,'$.toolId')=?"
      );
      values.push(filter.toolId);
      if (filter.includeId) values.push(filter.includeId);
    }
    if (filter.generationId) {
      where.push("json_extract(t.snapshot_json,'$.owner.generationId')=?");
      values.push(filter.generationId);
    }
    if (filter.results && filter.toolId) values.unshift(filter.toolId);
    return db
      .prepare(
        "SELECT t.snapshot_json" +
          (filter.results ? ",r.result_json" : "") +
          " FROM tool_tasks t" +
          (filter.results
            ? " LEFT JOIN tool_results r ON r.task_id=t.id" +
              (filter.toolId
                ? " AND json_extract(t.snapshot_json,'$.toolId')=?"
                : "")
            : "") +
          (where.length ? " WHERE " + where.join(" AND ") : "") +
          " ORDER BY t.ordinal,t.id"
      )
      .all(...values)
      .map((row) => {
        const task = JSON.parse(String(row.snapshot_json));
        if (filter.results && row.result_json !== null)
          task.result = JSON.parse(String(row.result_json));
        return task;
      });
  }
  async archive(ids: readonly string[], at: number): Promise<void> {
    if (!ids.length) return;
    const db = await this.database();
    const read = db.prepare("SELECT snapshot_json FROM tool_tasks WHERE id=?");
    const put = db.prepare(
      "INSERT OR IGNORE INTO tool_archives(task_id,archived_at) VALUES(?,?)"
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const id of ids) {
        const row = read.get(id);
        if (
          !row ||
          !["completed", "failed", "cancelled", "interrupted"].includes(
            JSON.parse(String(row.snapshot_json)).status
          )
        )
          throw new Error("仅可归档已完成的工具任务");
        put.run(id, at);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  }
  async clearResult(
    id: string,
    at: number,
    check: (record: StoredToolTask) => void
  ) {
    const db = await this.database();
    db.exec("BEGIN IMMEDIATE");
    try {
      // Do not read the result body: clearing cold multi-megabyte results remains a metadata-sized operation.
      const row = db.prepare("SELECT * FROM tool_tasks WHERE id=?").get(id);
      if (!row) throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
      const record: StoredToolTask = {
        fingerprint: String(row.fingerprint),
        snapshot: JSON.parse(String(row.snapshot_json)),
        ...(row.admission_json === null
          ? {}
          : { admission: JSON.parse(String(row.admission_json)) }),
      };
      if (
        record.snapshot.id !== id ||
        record.snapshot.operationId !== row.operation_id
      )
        throw new ToolRuntimeError(
          "INVALID_STORAGE",
          "工具任务记录与回执不匹配"
        );
      check(record);
      if (
        !["completed", "failed", "cancelled", "interrupted"].includes(
          record.snapshot.status
        )
      )
        throw new ToolRuntimeError(
          "TASK_RESULT_IN_USE",
          "任务执行尚未结束，请稍后重试"
        );
      const changed =
        record.snapshot.resultClearedAt === undefined &&
        !!db.prepare("SELECT 1 FROM tool_results WHERE task_id=?").get(id);
      if (changed) {
        const timestamp = Math.max(at, record.snapshot.updatedAt);
        if (!Number.isSafeInteger(timestamp))
          throw new ToolRuntimeError("INVALID_STORAGE", "工具任务时间记录无效");
        record.snapshot = { ...record.snapshot, resultClearedAt: timestamp };
        delete record.snapshot.result;
        db.prepare("UPDATE tool_tasks SET snapshot_json=? WHERE id=?").run(
          JSON.stringify(record.snapshot),
          id
        );
        db.prepare("DELETE FROM tool_results WHERE task_id=?").run(id);
      }
      db.exec("COMMIT");
      return { record, changed };
    } catch (failure) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw failure;
    }
  }
  async storageUsage(compact: boolean) {
    const db = await this.database();
    const { readDatabaseStorage, compactDatabase } =
      await import("../repository-archive/storage");
    return compact
      ? compactDatabase(this.root, DATABASE, db)
      : readDatabaseStorage(this.root, DATABASE, db).then((before) => ({
          before,
          after: before,
        }));
  }
  async prepareSnapshot(relative?: string) {
    const db = await this.database();
    return prepareRepositorySnapshot(
      this.root,
      relative ?? `backend/tool-transfer/${randomUUID()}.sqlite`,
      () => {
        if (this.db !== db) throw new Error("工具数据库已关闭，请重新导出配置");
        return db;
      }
    );
  }
  async withRestore<T>(
    relative: string,
    merge: boolean,
    validate: (value: ToolRuntimeState) => void,
    action: (companion: RepositoryRestoreCompanion) => Promise<T>
  ): Promise<T> {
    if (
      !/^backend\/tool-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(relative) &&
      !isRepositoryInputPath(relative, "tools")
    )
      throw new Error("工具任务备份路径无效");
    const source = applicationPath(this.root, relative);

    const info = await fs.lstat(source);
    if (!info.isFile() || info.isSymbolicLink() || !info.size)
      throw new Error("工具任务备份文件无效");
    const target = applicationPath(this.root, DATABASE);
    // Switch through the owning connection before Bun soft-closes its prepared statements.
    const db = await this.database();
    db.exec("PRAGMA journal_mode=DELETE");
    await this.close();
    try {
      return await action({
        relative,
        source,
        target,
        prepare: (db) => {
          try {
            return prepareToolRestore(db, merge, validate);
          } catch (cause) {
            if (cause instanceof ToolRuntimeError) throw cause;
            throw Object.assign(
              new ToolRuntimeError(
                "INVALID_TOOL_ARCHIVE",
                "工具任务备份格式无效，请重新选择配置包"
              ),
              { cause }
            );
          }
        },
      });
    } finally {
      await this.database();
    }
  }
  async close() {
    await this.opening?.catch(() => {});
    this.db?.close();
    this.db = undefined;
    this.opening = undefined;
  }
}
