// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import type {
  StoredToolTask,
  ToolRuntimeState,
  ToolRuntimeStorage,
} from "./storage";

const LEGACY = "backend/tool-runtime.json";
const BACKUP = "backend/tool-runtime.legacy-backup.json";
const DATABASE = "backend/tool-runtime.sqlite";
const MAX_LEGACY_BYTES = 32 * 1024 * 1024;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS tool_runtime_state(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,settings_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_tasks(id TEXT PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,ordinal INTEGER NOT NULL,fingerprint TEXT NOT NULL,snapshot_json TEXT NOT NULL,admission_json TEXT);
CREATE TABLE IF NOT EXISTS tool_results(task_id TEXT PRIMARY KEY REFERENCES tool_tasks(id) ON DELETE CASCADE,result_json TEXT NOT NULL);
`;

/** Receipts and results commit together without sharing the legacy JSON size ceiling. */
export class NodeToolRuntimeStorage implements ToolRuntimeStorage {
  private db?: SessionDatabase;
  private opening?: Promise<SessionDatabase>;
  private legacy?: Buffer;
  constructor(private root: string) {}

  private database(): Promise<SessionDatabase> {
    return (this.opening ??= (async () => {
      const target = await applicationPath(this.root, DATABASE);
      for (const suffix of ["-wal", "-shm", "-journal"])
        await applicationPath(this.root, DATABASE + suffix);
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
  private async readLegacy(): Promise<unknown> {
    const target = await applicationPath(this.root, LEGACY);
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
      await applicationPath(this.root, LEGACY);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, size)
      );
      const value: unknown = JSON.parse(text);
      this.legacy = Buffer.from(buffer.subarray(0, size));
      return value;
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
    if (!state) return this.readLegacy();
    if (state.version !== 1) throw new Error("工具运行记录版本无效");
    const tasks = db
      .prepare(
        `SELECT t.*,r.result_json FROM tool_tasks t LEFT JOIN tool_results r ON r.task_id=t.id ORDER BY t.ordinal`
      )
      .all();
    return {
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
  async write(state: ToolRuntimeState, taskIds?: readonly string[]) {
    const db = await this.database();
    // Runtime validates the legacy document before its first commit. Preserve the exact source first.
    if (this.legacy !== undefined) {
      const backup = await applicationPath(this.root, BACKUP);
      try {
        await fs.writeFile(backup, this.legacy, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!(await fs.readFile(backup)).equals(this.legacy))
          throw new Error("工具运行记录迁移备份已存在且内容不同，请先检查备份");
      }
    }
    // Legacy imports always capture every record, including already-terminal tasks.
    const replace = taskIds === undefined || this.legacy !== undefined;
    const selected = replace ? undefined : new Set(taskIds);
    const put = db.prepare(
      `INSERT INTO tool_tasks(id,operation_id,ordinal,fingerprint,snapshot_json,admission_json) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET operation_id=excluded.operation_id,ordinal=excluded.ordinal,fingerprint=excluded.fingerprint,snapshot_json=excluded.snapshot_json,admission_json=excluded.admission_json`
    );
    const result = db.prepare(
      `INSERT INTO tool_results(task_id,result_json) VALUES(?,?) ON CONFLICT(task_id) DO UPDATE SET result_json=excluded.result_json`
    );
    const removeResult = db.prepare("DELETE FROM tool_results WHERE task_id=?");
    db.exec("BEGIN IMMEDIATE");
    try {
      if (replace) db.exec("DELETE FROM tool_tasks");
      db.prepare(
        "INSERT INTO tool_runtime_state(id,version,settings_json) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,settings_json=excluded.settings_json"
      ).run(state.version, JSON.stringify(state.settings));
      state.tasks.forEach((record: StoredToolTask, ordinal) => {
        if (selected && !selected.has(record.snapshot.id)) return;
        const { result: value, ...snapshot } = record.snapshot;
        put.run(
          snapshot.id,
          snapshot.operationId,
          ordinal,
          record.fingerprint,
          JSON.stringify(snapshot),
          record.admission ? JSON.stringify(record.admission) : null
        );
        if (value === undefined) removeResult.run(snapshot.id);
        else result.run(snapshot.id, JSON.stringify(value));
      });
      db.exec("COMMIT");
      this.legacy = undefined;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // SQLite can roll a transaction back itself on disk exhaustion.
      }
      throw error;
    }
  }
  async close() {
    await this.opening?.catch(() => {});
    this.db?.close();
    this.db = undefined;
    this.opening = undefined;
  }
}
