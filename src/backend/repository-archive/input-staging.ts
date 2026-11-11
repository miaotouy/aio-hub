// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import {
  REPOSITORY_INPUT_ROOT,
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryInputLease,
  type RepositoryInputStatus,
  type RepositoryRestoreCommand,
  type RepositoryFileRestoreCommand,
} from "../../shared/runtime/repository-archive";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import { ToolRuntimeError } from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/repository-archive/input-staging");
import { removeOwnedEntries } from "../file-operator/transfer";

import {
  INPUT_LIMITS,
  identity,
  stat,
  tree,
  entriesMap,
  remaining,
  owned,
  type Entry,
} from "./input-files";
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const LIMITS = INPUT_LIMITS;
interface Record extends RepositoryInputLease {
  pid: number;
  phase: "writing" | "sealed" | "released" | "interrupted" | "complete";
  startedAt: number;
  completedAt?: number;
  parentIdentity: string;
  identity?: string;
  entries?: Entry[];
  problem?: string;
}
function fail(message: string): never {
  throw new ToolRuntimeError("REPOSITORY_INPUT_RETAINED", message);
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
const slots = new Set([
  "sessions.sqlite",
  "tools.sqlite",
  "files.json",
  ...Object.keys(REPOSITORY_DOMAIN_PATHS).map((key) => key + ".sqlite"),
]);
function slot(name: string) {
  return slots.has(name) || /^(?:0|[1-9]\d{0,4})\.bin$/.test(name);
}
/** Native producers own extraction; the backend owns durable reservations, acceptance and version-checked cleanup. */
export class RepositoryImportStaging {
  private pending: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private timer?: ReturnType<typeof setInterval>;
  private started?: Promise<void>;
  constructor(private root: string) {}
  private read(db: SessionDatabase, id: string) {
    if (typeof id !== "string" || !UUID.test(id))
      fail("导入暂存身份无效，请重新选择配置包");
    const row = db
      .prepare("SELECT record FROM inputs WHERE operation_id=?")
      .get(id);
    if (!row) fail("导入暂存记录缺失，请重新选择配置包");
    const record = this.parse(row.record);
    if (record.operationId !== id) fail("导入暂存身份不一致，请保留现场并检查");
    return record;
  }
  private credential(record: Record, lease: RepositoryInputLease) {
    if (record.owner !== lease.owner || record.directory !== lease.directory)
      fail("导入暂存凭据不匹配，请保留现场并检查");
  }
  private async guardPath(record: Record) {
    const filename = applicationPath(this.root, record.directory);
    const parent = await fs.lstat(path.dirname(filename));
    if (identity(parent) !== record.parentIdentity)
      fail("导入暂存父目录已变化，请保留剩余文件并检查");
    const info = await stat(filename);
    if (
      info &&
      (!record.identity ||
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        identity(info) !== record.identity)
    )
      fail("导入暂存目录已被替换，请保留该路径并检查");
    return filename;
  }
  private db?: SessionDatabase;
  private opening?: Promise<SessionDatabase>;
  private active = new Map<string, number>();
  private database() {
    return (this.opening ??= (async () => {
      const directory = applicationPath(this.root, REPOSITORY_INPUT_ROOT);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const db = await openSessionDatabase(
        applicationPath(this.root, REPOSITORY_INPUT_ROOT + "/journal.sqlite")
      );
      try {
        db.exec(
          "CREATE TABLE IF NOT EXISTS inputs(operation_id TEXT PRIMARY KEY, record TEXT NOT NULL)"
        );
        return (this.db = db);
      } catch (error) {
        db.close(true);
        throw error;
      }
    })());
  }
  private serial<T>(action: (db: SessionDatabase) => Promise<T>): Promise<T> {
    if (this.stopped)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "导入暂存服务正在退出")
      );
    const work = this.pending
      .catch(() => {})
      .then(async () => action(await this.database()));
    this.pending = work;
    return work;
  }
  private parse(value: unknown): Record {
    let raw: Record;
    try {
      raw = JSON.parse(String(value));
    } catch {
      fail("导入暂存记录已损坏，请打开文件夹检查");
    }
    if (
      !raw ||
      !UUID.test(raw.operationId) ||
      !UUID.test(raw.owner) ||
      raw.directory !== REPOSITORY_INPUT_ROOT + "/" + raw.operationId ||
      !Number.isSafeInteger(raw.pid) ||
      raw.pid < 1 ||
      !["writing", "sealed", "released", "interrupted", "complete"].includes(
        raw.phase
      ) ||
      !Number.isSafeInteger(raw.startedAt) ||
      raw.startedAt < 0 ||
      typeof raw.parentIdentity !== "string" ||
      !/^\[\d+,\d+\]$/.test(raw.parentIdentity) ||
      (raw.identity !== undefined && !/^\[\d+,\d+\]$/.test(raw.identity))
    )
      fail("导入暂存记录已损坏，请打开文件夹检查");
    if (raw.entries) {
      entriesMap(raw.entries);
      if (
        raw.entries.some((e) =>
          e.name ? !slot(e.name) || e.directory : !e.directory
        )
      )
        fail("导入暂存清单已损坏，请打开文件夹检查");
    }
    return {
      operationId: raw.operationId,
      owner: raw.owner,
      directory: raw.directory,
      pid: raw.pid,
      phase: raw.phase,
      startedAt: raw.startedAt,
      parentIdentity: raw.parentIdentity,
      ...(raw.identity ? { identity: raw.identity } : {}),
      ...(raw.entries ? { entries: raw.entries } : {}),
      ...(raw.completedAt !== undefined
        ? { completedAt: raw.completedAt }
        : {}),
      ...(raw.problem ? { problem: raw.problem } : {}),
    };
  }
  private save(db: SessionDatabase, record: Record) {
    db.prepare("UPDATE inputs SET record=? WHERE operation_id=?").run(
      JSON.stringify(record),
      record.operationId
    );
  }
  /** The consumer reservation survives producer exit until the physical import promise drains. */
  async use<T>(
    command: RepositoryRestoreCommand | RepositoryFileRestoreCommand,
    action: () => Promise<T>
  ): Promise<T> {
    const paths = [
      command.files,
      ...("sessions" in command
        ? [
            command.sessions,
            command.tools,
            ...Object.values(command.domains ?? {}),
          ]
        : []),
    ];
    if (!paths.some((value) => value?.startsWith(REPOSITORY_INPUT_ROOT + "/")))
      return action();
    await this.serial(async () => {
      this.active.set(
        command.operationId,
        (this.active.get(command.operationId) ?? 0) + 1
      );
    });
    try {
      return await action();
    } finally {
      const count = this.active.get(command.operationId)! - 1;
      if (count) this.active.set(command.operationId, count);
      else this.active.delete(command.operationId);
    }
  }
  status(): Promise<RepositoryInputStatus[]> {
    return this.serial(async (db) => {
      const inputs: RepositoryInputStatus[] = [];
      for (const row of db
        .prepare(
          "SELECT record FROM inputs WHERE json_extract(record,'$.phase') IN ('writing','sealed','released','interrupted') ORDER BY rowid DESC"
        )
        .all()) {
        const record = this.parse(row.record);
        inputs.push({
          operationId: record.operationId,
          directory: applicationPath(this.root, record.directory),
          phase: record.phase as RepositoryInputStatus["phase"],
          startedAt: record.startedAt,
          active:
            this.active.has(record.operationId) ||
            ((record.phase === "writing" || record.phase === "sealed") &&
              alive(record.pid)),
          problem: record.problem,
        });
      }
      return inputs;
    });
  }
  async cleanup() {
    await this.sweep();
    return this.serial(async (db) => {
      db.exec("DROP TABLE IF EXISTS input_orphan_handoffs");
    });
  }
  async begin(operationId: string, pid: number): Promise<RepositoryInputLease> {
    if (
      !UUID.test(operationId) ||
      !Number.isSafeInteger(pid) ||
      pid < 1 ||
      !alive(pid)
    )
      fail("导入暂存所有者无效，请重新发起导入");
    return this.serial(async (db) => {
      const previous = db
        .prepare("SELECT record FROM inputs WHERE operation_id=?")
        .get(operationId);
      if (previous) {
        const record = this.parse(previous.record);
        if (record.pid !== pid || record.phase !== "writing")
          fail("该导入暂存已经受理，请沿原记录继续");
        if (!record.identity || !(await stat(await this.guardPath(record))))
          fail("原导入暂存路径已变化，请保留记录并重新发起导入");
        this.save(db, record);
        return {
          operationId,
          owner: record.owner,
          directory: record.directory,
        };
      }
      const directory = REPOSITORY_INPUT_ROOT + "/" + operationId,
        filename = applicationPath(this.root, directory);
      if (await stat(filename))
        fail("导入暂存路径已有内容，请保留该路径并重新发起导入");
      const record: Record = {
        operationId,
        directory,
        owner: randomUUID(),
        pid,
        phase: "writing",
        startedAt: Date.now(),
        parentIdentity: identity(await fs.lstat(path.dirname(filename))),
      };
      db.prepare("INSERT INTO inputs VALUES(?,?)").run(
        operationId,
        JSON.stringify(record)
      );
      await fs.mkdir(filename, { mode: 0o700 });
      record.identity = identity(await fs.lstat(filename));
      this.save(db, record);
      return { operationId, directory, owner: record.owner };
    });
  }
  async seal(lease: RepositoryInputLease): Promise<null> {
    return this.serial(async (db) => {
      const record = this.read(db, lease.operationId);
      this.credential(record, lease);
      if (record.phase !== "writing" && record.phase !== "sealed")
        fail("该导入暂存已结束，请重新发起导入");
      const filename = await this.guardPath(record),
        entries = await tree(filename, LIMITS);
      if (
        !entries.length ||
        entries.some((entry) =>
          entry.name ? entry.directory || !slot(entry.name) : !entry.directory
        ) ||
        !entries.some((entry) => entry.name === "files.json")
      )
        fail("导入暂存包含未知内容或缺少文件清单，请保留现场并检查");
      if (
        record.entries &&
        JSON.stringify(record.entries) !== JSON.stringify(entries)
      )
        fail("已受理的导入暂存有变化，请保留现场并重新导入");
      record.entries = entries;
      record.phase = "sealed";
      this.save(db, record);
      return null;
    });
  }
  async verify(
    command: RepositoryRestoreCommand | RepositoryFileRestoreCommand
  ): Promise<void> {
    const paths = [
      command.files,
      ...("sessions" in command
        ? [
            command.sessions,
            command.tools,
            ...Object.values(command.domains ?? {}),
          ]
        : []),
    ].filter((value): value is string => value !== undefined);
    if (!paths.some((value) => value.startsWith(REPOSITORY_INPUT_ROOT + "/")))
      return;
    return this.serial(async (db) => {
      const record = this.read(db, command.operationId);
      if (
        record.phase !== "sealed" ||
        !record.entries ||
        paths.some(
          (value) =>
            !value.startsWith(record.directory + "/") ||
            !slot(value.slice(record.directory.length + 1))
        )
      )
        fail("导入文件与已受理暂存不一致，请重新选择配置包");
      const filename = await this.guardPath(record);
      if ("sessions" in command) {
        if (
          command.sessions !== record.directory + "/sessions.sqlite" ||
          (command.tools !== undefined &&
            command.tools !== record.directory + "/tools.sqlite") ||
          Object.entries(command.domains ?? {}).some(
            ([key, value]) => value !== record.directory + "/" + key + ".sqlite"
          )
        )
          fail("导入数据库与已受理暂存不一致，请重新选择配置包");
      }
      const actual = await tree(filename, LIMITS);
      if (JSON.stringify(actual) !== JSON.stringify(record.entries))
        fail("导入暂存受理后已有变化，请保留现场并重新导入");
      this.save(db, record);
    });
  }
  private async clean(db: SessionDatabase, record: Record) {
    if (record.phase === "complete") return;
    if (!record.entries) {
      record.phase = "interrupted";
      record.problem = "导入暂存尚未核对，已保留工作文件，请打开文件夹检查";
      this.save(db, record);
      return;
    }
    const filename = await this.guardPath(record);
    const pending = await remaining(filename, record.entries, LIMITS);
    const removed = await removeOwnedEntries(
      owned(filename, pending),
      async () => {
        await this.guardPath(record);
      }
    );
    if (!removed || (await stat(filename)))
      fail("导入暂存有新增或修改内容，已保留剩余文件，请检查该目录");
    record.phase = "complete";
    record.completedAt = Date.now();
    record.entries = [];
    delete record.problem;
    this.save(db, record);
  }
  release(lease: RepositoryInputLease): Promise<null> {
    return this.serial(async (db) => {
      const record = this.read(db, lease.operationId);
      this.credential(record, lease);
      if (this.active.has(record.operationId))
        fail("导入仍在处理此暂存，请等待完成后重试");
      if (record.phase === "complete") return null;
      if (record.phase !== "interrupted") record.phase = "released";
      this.save(db, record);
      try {
        await this.clean(db, record);
      } catch (error) {
        record.problem =
          error instanceof Error
            ? error.message
            : "导入暂存整理未完成，请检查该目录";
        this.save(db, record);
        throw error;
      }
      return null;
    });
  }
  sweep() {
    return this.serial(async (db) => {
      for (const row of db
        .prepare(
          "SELECT record FROM inputs WHERE json_extract(record,'$.phase') IN ('writing','sealed','released','interrupted')"
        )
        .all()) {
        const record = this.parse(row.record);
        if (
          this.active.has(record.operationId) ||
          (record.phase !== "released" &&
            record.phase !== "interrupted" &&
            alive(record.pid))
        )
          continue;
        if (record.phase === "sealed") {
          record.phase = "released";
          this.save(db, record);
        }
        try {
          await this.clean(db, record);
        } catch (error) {
          record.problem =
            error instanceof Error
              ? error.message
              : "导入暂存整理未完成，请检查该目录";
          this.save(db, record);
        }
      }
    });
  }
  initialize(): Promise<void> {
    return (this.started ??= this.start());
  }
  private async start() {
    await this.sweep();
    if (this.stopped) return;
    this.timer = setInterval(() => {
      void this.sweep().catch((error) =>
        logger.warn("导入暂存检查未完成，将稍后重试", error)
      );
    }, 60000);
    this.timer.unref?.();
  }
  async close() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.pending.catch(() => {});
    this.db?.close(true);
    this.db = undefined;
  }
}
