// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { inspectPrivateWorkspace } from "./retained-orphans";
import {
  createInputOrphanTable,
  inspectUnregisteredInputs,
  retainUnregisteredInput,
  reviewInputDirectory,
} from "./input-orphans";
import { parseRetainedInput, type RetainedInputRecord } from "./input-recovery";
import { lock } from "proper-lockfile";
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
import { owned, remaining, entriesMap } from "./retained-cleanup";
import { identity, stat, tree, limitsFor, type Entry } from "./retained-export";

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const LIMITS = limitsFor({ workspaceSource: "input" });
interface Record extends RepositoryInputLease {
  pid: number;
  backendPid: number;
  phase:
    "writing" | "sealed" | "released" | "interrupted" | "retained" | "complete";
  handoff?: RetainedInputRecord;
  handedOff?: boolean;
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
  private serial<T>(
    action: (db: SessionDatabase, guard: () => void) => Promise<T>
  ): Promise<T> {
    if (this.stopped)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "导入暂存服务正在退出")
      );
    const work = this.pending
      .catch(() => {})
      .then(async () => {
        const directory = await applicationPath(
          this.root,
          REPOSITORY_INPUT_ROOT
        );
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        let compromised: unknown;
        const release = await lock(directory, {
          realpath: false,
          stale: 30000,
          update: 5000,
          retries: 0,
          onCompromised(error) {
            compromised = error;
          },
        });
        const guard = () => {
          if (compromised) throw compromised;
        };
        let db: SessionDatabase | undefined;
        try {
          const filename = await applicationPath(
            this.root,
            REPOSITORY_INPUT_ROOT + "/journal.sqlite"
          );
          for (const suffix of ["-wal", "-shm", "-journal"])
            await applicationPath(
              this.root,
              REPOSITORY_INPUT_ROOT + "/journal.sqlite" + suffix
            );
          db = await openSessionDatabase(filename);
          db.exec(
            "CREATE TABLE IF NOT EXISTS inputs(operation_id TEXT PRIMARY KEY, record TEXT NOT NULL)"
          );
          createInputOrphanTable(db);
          guard();
          return await action(db, guard);
        } finally {
          try {
            db?.close(true);
          } finally {
            await release();
          }
        }
      });
    this.pending = work;
    return work;
  }
  private parse(value: unknown): Record {
    let record: Record;
    try {
      record = JSON.parse(String(value));
    } catch {
      fail("导入暂存记录已损坏，请保留应用数据目录并检查");
    }
    if (
      !record ||
      !UUID.test(record.operationId) ||
      !UUID.test(record.owner) ||
      record.directory !== REPOSITORY_INPUT_ROOT + "/" + record.operationId ||
      ![record.pid, record.backendPid].every(
        (pid) => Number.isSafeInteger(pid) && pid > 0
      ) ||
      ![
        "writing",
        "sealed",
        "released",
        "interrupted",
        "retained",
        "complete",
      ].includes(record.phase) ||
      !Number.isSafeInteger(record.startedAt) ||
      record.startedAt < 0 ||
      (record.completedAt !== undefined &&
        (!Number.isSafeInteger(record.completedAt) ||
          record.completedAt < 0)) ||
      typeof record.parentIdentity !== "string" ||
      !/^\[\d+,\d+\]$/.test(record.parentIdentity) ||
      (record.identity !== undefined && !/^\[\d+,\d+\]$/.test(record.identity))
    )
      fail("导入暂存记录已损坏，请保留应用数据目录并检查");
    if (record.handoff) {
      parseRetainedInput(this.root, record.handoff);
      if (
        record.phase !== "retained" ||
        record.handoff.sourceName !== record.operationId ||
        record.handoff.sourceIdentity !== record.identity ||
        record.handoff.parentIdentity !== record.parentIdentity
      )
        fail("导入暂存移交身份不一致，请保留现场并检查");
    }
    if (
      (record.phase === "retained" && !record.handoff) ||
      (record.handedOff !== undefined &&
        (typeof record.handedOff !== "boolean" || !record.handoff))
    )
      fail("导入暂存移交记录已损坏，请保留现场并检查");
    if (record.entries) {
      entriesMap(record.entries);
      if (
        record.entries.some((entry) =>
          entry.name ? !slot(entry.name) || entry.directory : !entry.directory
        )
      )
        fail("导入暂存清单已损坏，请保留现场并检查");
    }
    return record;
  }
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
  private takeBackend(record: Record) {
    if (record.backendPid !== process.pid && alive(record.backendPid))
      fail("原后台仍在处理此导入暂存，请等待结束后重试");
    record.backendPid = process.pid;
  }
  private save(db: SessionDatabase, record: Record, guard: () => void) {
    guard();
    db.prepare("UPDATE inputs SET record=? WHERE operation_id=?").run(
      JSON.stringify(record),
      record.operationId
    );
  }
  private async guardPath(record: Record) {
    const filename = await applicationPath(this.root, record.directory);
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
  async begin(
    operationId: string,
    pid: number,
    retained: RetainedInputRecord[] = []
  ): Promise<RepositoryInputLease> {
    if (
      !UUID.test(operationId) ||
      !Number.isSafeInteger(pid) ||
      pid < 1 ||
      !alive(pid)
    )
      fail("导入暂存所有者无效，请重新发起导入");
    return this.serial(async (db, guard) => {
      if (retained.some((record) => record.sourceName === operationId))
        fail("该导入目录已有保留记录，请重新发起导入");
      if (
        db
          .prepare("SELECT name FROM input_orphan_handoffs WHERE name=?")
          .get(operationId)
      )
        fail("该导入目录已有保留记录，请重新发起导入");
      const previous = db
        .prepare("SELECT record FROM inputs WHERE operation_id=?")
        .get(operationId);
      if (previous) {
        const record = this.parse(previous.record);
        if (record.pid !== pid || record.phase !== "writing")
          fail("该导入暂存已经受理，请沿原记录继续");
        this.takeBackend(record);
        if (!record.identity || !(await stat(await this.guardPath(record))))
          fail("原导入暂存路径已变化，请保留记录并重新发起导入");
        this.save(db, record, guard);
        return {
          operationId,
          owner: record.owner,
          directory: record.directory,
        };
      }
      const directory = REPOSITORY_INPUT_ROOT + "/" + operationId,
        filename = await applicationPath(this.root, directory);
      if (await stat(filename))
        fail("导入暂存路径已有内容，请保留该路径并重新发起导入");
      const record: Record = {
        operationId,
        directory,
        owner: randomUUID(),
        pid,
        backendPid: process.pid,
        phase: "writing",
        startedAt: Date.now(),
        parentIdentity: identity(await fs.lstat(path.dirname(filename))),
      };
      guard();
      db.prepare("INSERT INTO inputs VALUES(?,?)").run(
        operationId,
        JSON.stringify(record)
      );
      await fs.mkdir(filename, { mode: 0o700 });
      record.identity = identity(await fs.lstat(filename));
      this.save(db, record, guard);
      return { operationId, directory, owner: record.owner };
    });
  }
  async seal(lease: RepositoryInputLease): Promise<null> {
    return this.serial(async (db, guard) => {
      const record = this.read(db, lease.operationId);
      this.credential(record, lease);
      this.takeBackend(record);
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
      this.save(db, record, guard);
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
    return this.serial(async (db, guard) => {
      const record = this.read(db, command.operationId);
      this.takeBackend(record);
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
      this.save(db, record, guard);
    });
  }
  private async clean(db: SessionDatabase, record: Record, guard: () => void) {
    if (record.phase === "complete") return;
    if (!record.entries) {
      record.phase = "interrupted";
      record.problem =
        "导入尚未完成暂存核对，已保留工作文件，请先另存并检查该目录";
      this.save(db, record, guard);
      return;
    }
    const filename = await this.guardPath(record);
    const pending = await remaining(filename, record.entries, LIMITS);
    const removed = await removeOwnedEntries(
      owned(filename, pending),
      async () => {
        guard();
        await this.guardPath(record);
      }
    );
    if (!removed || (await stat(filename)))
      fail("导入暂存有新增或修改内容，已保留剩余文件，请检查该目录");
    record.phase = "complete";
    record.completedAt = Date.now();
    record.entries = [];
    delete record.problem;
    this.save(db, record, guard);
  }
  release(lease: RepositoryInputLease): Promise<null> {
    return this.serial(async (db, guard) => {
      const record = this.read(db, lease.operationId);
      this.credential(record, lease);
      if (record.phase === "complete" || record.phase === "retained")
        return null;
      this.takeBackend(record);
      if (record.phase !== "interrupted") record.phase = "released";
      this.save(db, record, guard);
      try {
        await this.clean(db, record, guard);
      } catch (error) {
        record.problem =
          error instanceof Error
            ? error.message
            : "导入暂存整理未完成，请检查该目录";
        this.save(db, record, guard);
        throw error;
      }
      return null;
    });
  }
  private canRetain(record: Record) {
    if (record.phase === "complete" || record.phase === "retained")
      return false;
    if (record.backendPid !== process.pid && alive(record.backendPid))
      return false;
    return (
      record.phase === "released" ||
      record.phase === "interrupted" ||
      (!alive(record.pid) && !alive(record.backendPid))
    );
  }
  /** Durable two-ledger handoff: a failed registration always keeps the source out of automatic cleanup. */
  retain(
    operationId: string,
    token: string,
    register: (record: RetainedInputRecord) => Promise<void>,
    retained: RetainedInputRecord[] = []
  ) {
    return this.serial(async (db, guard) => {
      if (typeof operationId !== "string" || !UUID.test(operationId))
        fail("导入暂存身份无效，请刷新后重新确认");
      if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
        fail("请刷新导入暂存后重新确认");
      if (
        !db
          .prepare("SELECT operation_id FROM inputs WHERE operation_id=?")
          .get(operationId)
      )
        return retainUnregisteredInput(
          this.root,
          db,
          operationId,
          token,
          retained,
          register,
          guard
        );
      const record = this.read(db, operationId);
      if (!record.handoff) {
        if (!this.canRetain(record))
          fail("导入仍由宿主或后台持有，请等待收尾后刷新");
        await this.guardPath(record);
        const handoff = await reviewInputDirectory(
          this.root,
          record.operationId,
          token
        );
        await this.guardPath(record);
        record.handoff = handoff;
        record.phase = "retained";
        this.save(db, record, guard);
      }
      if (record.handoff.reviewToken !== token)
        fail("该导入已有移交记录，请刷新后继续原记录");
      await register(record.handoff);
      record.handedOff = true;
      record.entries = [];
      delete record.problem;
      this.save(db, record, guard);
    });
  }
  sweep() {
    return this.serial(async (db, guard) => {
      for (const row of db
        .prepare(
          "SELECT record FROM inputs WHERE json_extract(record,'$.phase') NOT IN ('complete','retained')"
        )
        .all()) {
        const record = this.parse(row.record);
        if (
          record.phase !== "released" &&
          (alive(record.pid) || alive(record.backendPid))
        )
          continue;
        if (record.phase === "sealed") {
          record.phase = "released";
          this.save(db, record, guard);
        }
        try {
          await this.clean(db, record, guard);
        } catch (error) {
          record.problem =
            error instanceof Error
              ? error.message
              : "导入暂存整理未完成，请检查该目录";
          this.save(db, record, guard);
        }
      }
    });
  }
  status(retained: RetainedInputRecord[] = []): Promise<{
    inputOrphanCount?: number;
    inputOrphans?: import("../../shared/runtime/repository-archive").RepositoryOrphanInput[];
    inputOrphanProblem?: string;
    inputCount?: number;
    inputs?: RepositoryInputStatus[];
    inputProblem?: string;
  }> {
    return this.serial(async (db) => {
      const count = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM inputs WHERE json_extract(record,'$.phase')!='complete' AND COALESCE(json_extract(record,'$.handedOff'),0)!=1"
          )
          .get()!.n
      );
      const records = db
        .prepare(
          "SELECT record FROM inputs WHERE json_extract(record,'$.phase')!='complete' AND COALESCE(json_extract(record,'$.handedOff'),0)!=1 ORDER BY rowid DESC LIMIT 64"
        )
        .all();
      const inputs: RepositoryInputStatus[] = [];
      for (const row of records) {
        const record = this.parse(row.record);
        let review: { reviewToken?: string; reviewProblem?: string } = {};
        if (record.handoff)
          review = { reviewToken: record.handoff.reviewToken };
        else if (this.canRetain(record)) {
          try {
            await this.guardPath(record);
            const inspected = await inspectPrivateWorkspace(
              this.root,
              record.directory
            );
            review = {
              reviewToken: inspected.reviewToken,
              reviewProblem: inspected.problem,
            };
          } catch (error) {
            review = {
              reviewProblem:
                error instanceof Error
                  ? error.message
                  : "导入暂存暂时无法核对，请刷新后重试",
            };
          }
        }
        inputs.push({
          ...review,
          operationId: record.operationId,
          directory: path.join(this.root, ...record.directory.split("/")),
          phase: record.phase,
          startedAt: record.startedAt,
          problem: record.problem,
        });
      }
      return {
        ...(count ? { inputCount: count, inputs } : {}),
        ...(await inspectUnregisteredInputs(this.root, db, retained)),
      };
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
  }
}
