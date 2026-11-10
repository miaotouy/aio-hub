// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { applicationPath } from "../../background-runtime/host/application-files";
import { withinPath } from "../../background-runtime/host/file-security";
import { openSessionDatabase, type SessionDatabase } from "../chat/database";
import { ToolRecoveryError, ToolRuntimeError } from "../tools/types";
import {
  FILE_RECOVERY_METHODS,
  isDirectoryCreationMethod,
} from "../../shared/runtime/file-recovery";
import type { JsonValue } from "../../shared/runtime/tools";
import { recoverReplacement, verifyPreparedReplacement } from "./transfer";
import { recoverDirectoryCreation } from "./directory";
import { parseOrphanWorkspace } from "../repository-archive/retained-orphans";
import {
  parseRetainedInput,
  registerRetainedInput,
  type RetainedInputRecord,
} from "../repository-archive/input-recovery";

import {
  parseLegacyTransfer,
  inspectLegacyTransfers,
  retainLegacyTransfer,
  assertLegacyTransferOpen,
} from "../repository-archive/legacy-transfers";

export const FILE_REPLACEMENT_ROOT = "backend/file-replacements";
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export type ReplacementPhase =
  | "preparing"
  | "staging"
  | "displacing"
  | "publishing"
  | "committed"
  | "restoring"
  | "restored"
  | "settled";
export type ReplacementBucket =
  "staged" | "published" | "previous" | "container" | "rollback" | "parents";
export interface ReplacementInfo {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  atimeMs: number;
  mode: number;
  directory: boolean;
}
export interface ReplacementParentPlan {
  anchorPath: string;
  anchor: ReplacementInfo;
  paths: string[];
}
export interface ReplacementRecord {
  id: string;
  taskId: string;
  owner: string;
  pid: number;
  method: string;
  hadTarget: boolean;
  source: string;
  target: string;
  stage: string;
  directory: string;
  parent: ReplacementInfo;
  parentCreation?: ReplacementParentPlan;
  phase: ReplacementPhase;
  /** Last physical recovery checkpoint; retained when a report settles. */
  recoveryPhase?: Exclude<ReplacementPhase, "settled">;
  /** The physical owner drained and closed, even if its host process remains alive. */
  released?: boolean;
  report?: { code: string; message: string; details: JsonValue };
}
export interface ReplacementRecoveryReport {
  id: string;
  taskId: string;
  error: ToolRecoveryError;
}
export type ReplacementEntries = Record<
  ReplacementBucket,
  Map<string, ReplacementInfo>
>;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function invalid(): never {
  throw new ToolRuntimeError(
    "FILE_RECOVERY_JOURNAL_INVALID",
    "文件恢复记录已损坏，请保留现场并检查应用数据目录中的文件恢复日志"
  );
}
function validInfo(v: unknown): v is ReplacementInfo {
  return (
    object(v) &&
    typeof v.directory === "boolean" &&
    ["dev", "ino", "size", "mtimeMs", "ctimeMs", "atimeMs", "mode"].every(
      (k) => typeof v[k] === "number" && Number.isFinite(v[k])
    ) &&
    Number(v.ino) > 0 &&
    Number(v.dev) >= 0 &&
    Number(v.size) >= 0
  );
}
function parse(text: string): ReplacementRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid();
  }
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    !UUID.test(value.id) ||
    typeof value.owner !== "string" ||
    !UUID.test(value.owner) ||
    !Number.isSafeInteger(value.pid) ||
    Number(value.pid) < 1 ||
    typeof value.taskId !== "string" ||
    !value.taskId ||
    value.taskId.length > 128 ||
    !(FILE_RECOVERY_METHODS as readonly string[]).includes(
      String(value.method)
    ) ||
    !validInfo(value.parent) ||
    !value.parent.directory ||
    ![
      "preparing",
      "staging",
      "displacing",
      "publishing",
      "committed",
      "restoring",
      "restored",
      "settled",
    ].includes(String(value.phase))
  )
    invalid();
  for (const key of ["source", "target", "stage", "directory"])
    if (
      typeof value[key] !== "string" ||
      !path.isAbsolute(value[key] as string) ||
      path.normalize(value[key] as string) !== value[key] ||
      (value[key] as string).includes("\0")
    )
      invalid();
  // The original journal format covered replacement targets only.
  if (value.hadTarget === undefined) value.hadTarget = true;
  if (
    typeof value.hadTarget !== "boolean" ||
    (!value.hadTarget &&
      ["displacing", "restoring", "restored"].includes(String(value.phase)))
  )
    invalid();
  if (
    value.recoveryPhase !== undefined &&
    (value.recoveryPhase === "settled" ||
      ![
        "preparing",
        "staging",
        "displacing",
        "publishing",
        "committed",
        "restoring",
        "restored",
      ].includes(String(value.recoveryPhase)))
  )
    invalid();
  if (value.released !== undefined && typeof value.released !== "boolean")
    invalid();
  const record = value as unknown as ReplacementRecord;
  const directoryCreation = isDirectoryCreationMethod(record.method);
  if (
    directoryCreation &&
    (record.hadTarget ||
      !record.parentCreation ||
      !["preparing", "staging", "committed", "settled"].includes(record.phase))
  )
    invalid();
  const parent = path.dirname(record.target),
    base = "." + path.basename(record.target) + ".aio-" + record.id;
  if (
    parent === record.target ||
    (["copy_file", "move_file"].includes(record.method)
      ? withinPath(record.source, record.target) ||
        withinPath(record.target, record.source)
      : record.source !== record.target) ||
    record.stage !== path.join(parent, base + ".tmp") ||
    record.directory !== path.join(parent, base + ".previous")
  )
    invalid();
  if (record.parentCreation !== undefined) {
    const plan = record.parentCreation;
    if (
      !object(plan) ||
      typeof plan.anchorPath !== "string" ||
      !path.isAbsolute(plan.anchorPath) ||
      path.normalize(plan.anchorPath) !== plan.anchorPath ||
      plan.anchorPath.includes("\0") ||
      !validInfo(plan.anchor) ||
      !plan.anchor.directory ||
      !Array.isArray(plan.paths) ||
      !plan.paths.length ||
      plan.paths.length > 256 ||
      record.hadTarget ||
      plan.paths.some(
        (filename, index) =>
          typeof filename !== "string" ||
          path.normalize(filename) !== filename ||
          filename.includes("\0") ||
          filename === (index ? plan.paths[index - 1] : plan.anchorPath) ||
          path.dirname(filename) !==
            (index ? plan.paths[index - 1] : plan.anchorPath)
      ) ||
      (record.source !== record.target &&
        withinPath(record.source, plan.paths[0])) ||
      plan.paths[plan.paths.length - 1] !==
        (directoryCreation ? record.target : parent)
    )
      invalid();
  } else if (record.phase === "preparing") invalid();
  if (
    record.phase === "settled" &&
    (!object(record.report) ||
      typeof record.report.code !== "string" ||
      typeof record.report.message !== "string" ||
      record.report.details === undefined)
  )
    invalid();
  return record;
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function ownerAlive(record: ReplacementRecord) {
  return !record.released && alive(record.pid);
}

export interface RepositoryReplacementOptions {
  /** Private journal namespace; separate from user tool task recovery. */
  directory: string;
  /** Durable database commit witness, shared by every file in one restore. */
  committed(operationId: string): Promise<boolean>;
}

/** Local-only operation journal. Each filesystem checkpoint writes bounded rows, never a whole growing tree. */
export class FileReplacementJournals {
  private owner = randomUUID();
  private db?: SessionDatabase;
  private opening?: Promise<SessionDatabase>;
  private recovering?: Promise<ReplacementRecoveryReport[]>;
  constructor(
    private root: string,
    private repository?: RepositoryReplacementOptions,
    private namespace = FILE_REPLACEMENT_ROOT
  ) {}
  private get directory() {
    return this.repository?.directory ?? this.namespace;
  }
  private get maximum() {
    return this.repository ? 20000 : 1024;
  }
  get acceptsPrepared() {
    return !!this.repository;
  }
  private database() {
    return (this.opening ??= (async () => {
      const relative = this.directory + "/journal.sqlite";
      const filename = await applicationPath(this.root, relative);
      for (const suffix of ["-wal", "-shm", "-journal"])
        await applicationPath(this.root, relative + suffix);
      await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
      const db = await openSessionDatabase(filename);
      try {
        await fs.chmod(filename, 0o600);
        db.exec(`CREATE TABLE IF NOT EXISTS replacements(id TEXT PRIMARY KEY, record TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS replacement_entries(operation_id TEXT NOT NULL REFERENCES replacements(id) ON DELETE CASCADE, bucket TEXT NOT NULL, path TEXT NOT NULL, info TEXT NOT NULL, PRIMARY KEY(operation_id,bucket,path));`);
        if (this.repository)
          db.exec(`
          CREATE TABLE IF NOT EXISTS retained_recovery_decisions(review TEXT PRIMARY KEY, retained_at INTEGER NOT NULL, inspection TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS retained_replacements(id TEXT PRIMARY KEY, review TEXT NOT NULL REFERENCES retained_recovery_decisions(review), record TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS retained_replacement_entries(operation_id TEXT NOT NULL REFERENCES retained_replacements(id), bucket TEXT NOT NULL, path TEXT NOT NULL, info TEXT NOT NULL, PRIMARY KEY(operation_id,bucket,path));
          CREATE TABLE IF NOT EXISTS retained_recovery_exports(operation_id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES retained_replacements(id), record TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS retained_recovery_cleanup(site_id TEXT PRIMARY KEY REFERENCES retained_replacements(id), operation_id TEXT NOT NULL REFERENCES retained_recovery_exports(operation_id), record TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS retained_recovery_workspace_cleanup(operation_id TEXT PRIMARY KEY REFERENCES retained_recovery_exports(operation_id), record TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS retained_recovery_storage(site_id TEXT PRIMARY KEY REFERENCES retained_replacements(id), record TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS retained_recovery_exports_site ON retained_recovery_exports(site_id);
          CREATE INDEX IF NOT EXISTS retained_replacements_review ON retained_replacements(review);
          CREATE INDEX IF NOT EXISTS retained_replacements_task ON retained_replacements(json_extract(record,'$.taskId'));
        `);
        return (this.db = db);
      } catch (error) {
        db.close();
        throw error;
      }
    })());
  }
  private transaction<T>(db: SessionDatabase, action: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  }
  private checkAvailable(
    db: SessionDatabase,
    paths: string[],
    taskId?: string
  ) {
    if (this.repository && taskId) {
      const other = db
        .prepare(
          "SELECT id FROM replacements WHERE json_extract(record,'$.phase')!='settled' AND (json_extract(record,'$.owner')!=? OR json_extract(record,'$.taskId')!=?) LIMIT 1"
        )
        .get(this.owner, taskId);
      if (other)
        throw new ToolRuntimeError(
          "FILE_TRANSFER_ACTIVE",
          "其他配置文件恢复仍未收尾，请等待完成后重试"
        );
      return;
    }
    for (const row of db.prepare("SELECT record FROM replacements").all()) {
      const other = parse(String(row.record));
      if (
        other.phase !== "settled" &&
        paths.some((filename) =>
          [
            other.source,
            other.target,
            other.stage,
            other.directory,
            ...(other.parentCreation?.paths.slice(0, 1) ?? []),
          ].some(
            (owned) =>
              withinPath(filename, owned) || withinPath(owned, filename)
          )
        )
      )
        throw new ToolRuntimeError(
          "FILE_TRANSFER_ACTIVE",
          "操作路径仍由另一个文件任务持有，请等待原任务结束后重试"
        );
    }
  }
  async assertAvailable(paths: string[], taskId?: string) {
    await this.recover();
    this.checkAvailable(await this.database(), paths, taskId);
  }
  async begin(
    input: Pick<
      ReplacementRecord,
      | "taskId"
      | "method"
      | "source"
      | "target"
      | "parent"
      | "hadTarget"
      | "parentCreation"
    >,
    previous: Iterable<[string, ReplacementInfo]> = []
  ) {
    await this.recover();
    const managed = await applicationPath(this.root, this.directory);
    if (
      [
        input.source,
        input.target,
        ...(input.parentCreation?.paths.slice(0, 1) ?? []),
      ].some(
        (filename) =>
          withinPath(filename, managed) || withinPath(managed, filename)
      )
    )
      throw new ToolRuntimeError(
        "FILE_PATH_CONFLICT",
        "操作路径与应用文件恢复目录重叠，请选择独立的工作目录"
      );
    const db = await this.database(),
      id = randomUUID(),
      base = "." + path.basename(input.target) + ".aio-" + id;
    const record: ReplacementRecord = {
      ...input,
      id,
      owner: this.owner,
      pid: process.pid,
      phase: input.parentCreation ? "preparing" : "staging",
      stage: path.join(path.dirname(input.target), base + ".tmp"),
      directory: path.join(path.dirname(input.target), base + ".previous"),
    };
    parse(JSON.stringify(record));
    const operation = new ReplacementOperation(record, db);
    this.transaction(db, () => {
      if (
        Number(
          db.prepare("SELECT COUNT(*) AS count FROM replacements").get()?.count
        ) >= this.maximum
      )
        throw new ToolRuntimeError(
          "FILE_RECOVERY_PENDING",
          "文件恢复记录较多，请先处理待恢复任务后重试"
        );
      this.checkAvailable(
        db,
        [
          input.source,
          input.target,
          ...(input.parentCreation?.paths.slice(0, 1) ?? []),
        ],
        input.taskId
      );
      db.prepare("INSERT INTO replacements VALUES(?,?)").run(
        id,
        JSON.stringify(record)
      );
      for (const [filename, info] of previous) {
        if (!record.hadTarget || !withinPath(filename, record.target))
          invalid();
        operation.remember(
          "previous",
          path.join(
            record.directory,
            "previous",
            path.relative(record.target, filename)
          ),
          info
        );
      }
    });
    return operation;
  }
  private entries(
    db: SessionDatabase,
    record: ReplacementRecord
  ): ReplacementEntries {
    const entries: ReplacementEntries = {
      staged: new Map(),
      published: new Map(),
      previous: new Map(),
      container: new Map(),
      rollback: new Map(),
      parents: new Map(),
    };
    for (const row of db
      .prepare(
        "SELECT bucket,path,info FROM replacement_entries WHERE operation_id=? ORDER BY length(path),path"
      )
      .all(record.id)) {
      const bucket = String(row.bucket) as ReplacementBucket,
        filename = String(row.path);
      if (!Object.prototype.hasOwnProperty.call(entries, bucket)) invalid();
      const root =
        bucket === "staged"
          ? record.stage
          : bucket === "previous"
            ? path.join(record.directory, "previous")
            : bucket === "container"
              ? record.directory
              : record.target;
      if (
        path.normalize(filename) !== filename ||
        (bucket === "parents"
          ? !record.parentCreation?.paths.includes(filename)
          : !withinPath(filename, root)) ||
        (bucket === "container" && filename !== root)
      )
        invalid();
      let info: unknown;
      try {
        info = JSON.parse(String(row.info));
      } catch {
        invalid();
      }
      if (
        (isDirectoryCreationMethod(record.method) && bucket !== "parents") ||
        !validInfo(info) ||
        (bucket === "parents" && !info.directory)
      )
        invalid();
      entries[bucket].set(filename, info);
    }
    return entries;
  }
  recover(retryPrepared = false): Promise<ReplacementRecoveryReport[]> {
    if (retryPrepared && !this.repository)
      throw new Error("此文件日志未配置数据库提交见证");
    return (this.recovering ??= (async () => {
      const db = await this.database(),
        reports: ReplacementRecoveryReport[] = [];
      const rows = db
        .prepare(
          this.repository
            ? "SELECT id,record FROM replacements ORDER BY rowid DESC"
            : "SELECT id,record FROM replacements ORDER BY id"
        )
        .all();
      if (rows.length > this.maximum) invalid();
      for (const row of rows) {
        const claimed = this.transaction(db, () => {
          const current = db
            .prepare("SELECT record FROM replacements WHERE id=?")
            .get(String(row.id));
          if (!current) return;
          const record = parse(String(current.record));
          if (record.id !== row.id) invalid();
          if (
            this.repository &&
            !retryPrepared &&
            record.phase === "settled" &&
            record.owner !== this.owner &&
            ownerAlive(record)
          )
            return record;
          const retry =
            retryPrepared && record.report?.code !== "FILE_TRANSFER_RECOVERED";
          if (retry && record.owner !== this.owner && ownerAlive(record))
            return;
          if (
            record.phase !== "settled" &&
            ownerAlive(record) &&
            !(retry && record.owner === this.owner)
          )
            return;
          // Old settled records have no trustworthy physical checkpoint. Keep their evidence for manual review.
          if (retry && record.phase === "settled" && record.recoveryPhase) {
            // Validate checkpoint-specific path and parent constraints before making it active again.
            parse(JSON.stringify({ ...record, phase: record.recoveryPhase }));
            record.phase = record.recoveryPhase;
          }
          record.owner = this.owner;
          record.pid = process.pid;
          delete record.released;
          db.prepare("UPDATE replacements SET record=? WHERE id=?").run(
            JSON.stringify(record),
            record.id
          );
          return record;
        });
        if (!claimed) continue;
        const operation = new ReplacementOperation(claimed, db);
        if (claimed.phase !== "settled") {
          if (this.repository) {
            try {
              await this.decide(operation);
            } catch (failure) {
              // No filesystem work has started; leave a failed witness lookup reclaimable.
              const previous = parse(String(row.record));
              Object.assign(operation.record, previous);
              db.prepare("UPDATE replacements SET record=? WHERE id=?").run(
                JSON.stringify(operation.record),
                claimed.id
              );
              throw failure;
            }
          }
          let error: ToolRecoveryError;
          try {
            error = await (
              isDirectoryCreationMethod(claimed.method)
                ? recoverDirectoryCreation
                : recoverReplacement
            )(operation, this.entries(db, claimed));
          } catch (failure) {
            error = new ToolRecoveryError(
              "FILE_TRANSFER_RECOVERY_REQUIRED",
              isDirectoryCreationMethod(claimed.method)
                ? `目录创建中断后的现场已保留，请检查目录 ${claimed.target} 及创建路径`
                : `文件操作中断后的现场已保留，请检查目标 ${claimed.target}、暂存 ${claimed.stage} 与旧内容保护区 ${claimed.directory}`,
              {
                sourcePath: claimed.source,
                targetPath: claimed.target,
                ...(!isDirectoryCreationMethod(claimed.method)
                  ? { stagePath: claimed.stage, backupPath: claimed.directory }
                  : {}),
                ...(claimed.parentCreation
                  ? { parentPaths: claimed.parentCreation.paths }
                  : {}),
                reason:
                  failure instanceof Error ? failure.message : String(failure),
              }
            );
          }
          operation.settle(error);
        }
        const report = operation.record.report!;
        reports.push({
          id: claimed.id,
          taskId: claimed.taskId,
          error: new ToolRecoveryError(
            report.code,
            report.message,
            report.details
          ),
        });
      }
      return reports;
    })());
  }
  /** Refresh recovery after acquiring the repository-wide restore lock. */
  refreshPreparedRecovery(retry = false): Promise<ReplacementRecoveryReport[]> {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    this.recovering = undefined;
    return this.recover(retry);
  }
  /** Diagnostic projection only; never claim another owner's records or touch retained files. */
  async inspectPreparedRecovery() {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    const db = await this.database();
    const rows = db
      .prepare("SELECT record FROM replacements ORDER BY rowid DESC")
      .all();
    if (rows.length > this.maximum) invalid();
    return rows.map((row) => {
      const record = parse(String(row.record));
      return {
        targetPath: record.target,
        stagePath: record.stage,
        backupPath: record.directory,
        message:
          record.report?.message ?? "配置发布尚未完成，请检查保留的文件现场",
        reason:
          object(record.report?.details) &&
          typeof record.report.details.reason === "string"
            ? record.report.details.reason
            : undefined,
        retryable:
          (record.phase !== "settled" || !!record.recoveryPhase) &&
          (record.owner === this.owner || !ownerAlive(record)),
      };
    });
  }
  private recoveryRows(db: SessionDatabase) {
    const records = db
      .prepare("SELECT id,record FROM replacements ORDER BY id")
      .all();
    if (records.length > this.maximum) invalid();
    const entries = db
      .prepare(
        "SELECT operation_id,bucket,path,info FROM replacement_entries ORDER BY operation_id,bucket,path"
      )
      .all();
    return { records, entries };
  }
  /** Review only current ordinary targets. Before-images and staging remain at their original paths. */
  private async preservationReview(db: SessionDatabase) {
    const rows = this.recoveryRows(db);
    if (!rows.records.length) return;
    const records = rows.records.map((row) => {
      const record = parse(String(row.record));
      if (record.id !== row.id) invalid();
      this.entries(db, record);
      return record;
    });
    if (
      records.some(
        (record) => record.owner !== this.owner && ownerAlive(record)
      )
    )
      return;
    const targets = [];
    for (const record of records) {
      for (const filename of [record.target, record.stage, record.directory]) {
        const relative = path
          .relative(this.root, filename)
          .split(path.sep)
          .join("/");
        await applicationPath(this.root, relative);
      }
      const info = await fs
        .lstat(record.target)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
      if (info && (!info.isFile() || info.isSymbolicLink()))
        throw new ToolRuntimeError(
          "REPOSITORY_RECOVERY_TARGET_INVALID",
          "请先检查目标文件中的目录、链接或特殊文件，再刷新恢复检查"
        );
      const parent = await fs
        .lstat(path.dirname(record.target))
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
      targets.push([
        record.target,
        info
          ? [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]
          : null,
        parent ? [parent.dev, parent.ino] : null,
      ]);
    }
    const witnesses = [];
    for (const taskId of [
      ...new Set(records.map((record) => record.taskId)),
    ].sort())
      witnesses.push([taskId, await this.repository!.committed(taskId)]);
    const journal = JSON.stringify(rows);
    const inspection = JSON.stringify({ journal, targets, witnesses });
    return {
      journal,
      inspection,
      token: createHash("sha256").update(inspection).digest("hex"),
    };
  }
  async reviewPreparedRecovery() {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    try {
      return {
        reviewToken: (await this.preservationReview(await this.database()))
          ?.token,
      };
    } catch (error) {
      return {
        reviewProblem:
          error instanceof ToolRuntimeError
            ? error.message
            : "当前文件或提交记录暂时无法核对，请检查目标路径与数据目录后刷新",
      };
    }
  }
  /** Atomically transfer all records and entry provenance to retained ownership; no retained file is removed. */
  async preservePreparedRecovery(token: string, allowNew = true) {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请刷新恢复检查后重新确认"
      );
    const db = await this.database();
    if (
      db
        .prepare(
          "SELECT review FROM retained_recovery_decisions WHERE review=?"
        )
        .get(token)
    )
      return;
    if (!allowNew)
      throw new ToolRuntimeError(
        "REPOSITORY_RECOVERY_RESTART_REQUIRED",
        "请先重启应用，再处理配置恢复现场"
      );
    const review = await this.preservationReview(db);
    if (!review || review.token !== token)
      throw new ToolRuntimeError(
        "REPOSITORY_RECOVERY_REVIEW_CHANGED",
        "恢复现场已变化或仍由其他后台持有，请刷新检查后重新确认"
      );
    this.transaction(db, () => {
      if (JSON.stringify(this.recoveryRows(db)) !== review.journal)
        throw new ToolRuntimeError(
          "REPOSITORY_RECOVERY_REVIEW_CHANGED",
          "恢复记录已变化，请刷新检查后重新确认"
        );
      db.prepare("INSERT INTO retained_recovery_decisions VALUES(?,?,?)").run(
        token,
        Date.now(),
        review.inspection
      );
      db.prepare(
        "INSERT INTO retained_replacements SELECT id,?,record FROM replacements"
      ).run(token);
      db.exec(
        "INSERT INTO retained_replacement_entries SELECT * FROM replacement_entries; DELETE FROM replacements;"
      );
    });
    this.recovering = undefined;
  }
  async assertPreparedTaskOpen(taskId: string) {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    if (
      (await this.database())
        .prepare(
          "SELECT id FROM retained_replacements WHERE json_extract(record,'$.taskId')=? LIMIT 1"
        )
        .get(taskId)
    )
      throw new ToolRuntimeError(
        "REPOSITORY_RECOVERY_MANUALLY_RESOLVED",
        "该次导入已由人工采纳当前文件，请重新选择配置包开始新的导入"
      );
  }
  private retainedRecord(text: string) {
    const record = JSON.parse(text);
    if (record?.kind === "legacy-transfer")
      return parseLegacyTransfer(this.root, record);
    if (record?.kind === "import-input")
      return parseRetainedInput(this.root, record);
    return record?.kind === "orphan-workspace"
      ? parseOrphanWorkspace(this.root, record)
      : parse(text);
  }
  async legacyTransfers() {
    return inspectLegacyTransfers(this.root, await this.database());
  }
  async retainLegacyTransfer(name: string, token: string, guard: () => void) {
    return retainLegacyTransfer(
      this.root,
      await this.database(),
      name,
      token,
      guard
    );
  }
  async assertLegacyTransferOpen(
    command:
      | import("../../shared/runtime/repository-archive").RepositoryRestoreCommand
      | import("../../shared/runtime/repository-archive").RepositoryFileRestoreCommand
  ) {
    return assertLegacyTransferOpen(this.root, await this.database(), command);
  }
  async retainedInputs() {
    const db = await this.database();
    return db
      .prepare(
        "SELECT record FROM retained_replacements WHERE json_extract(record,'$.kind')='import-input'"
      )
      .all()
      .map((row) =>
        parseRetainedInput(this.root, JSON.parse(String(row.record)))
      );
  }
  async retainInput(record: RetainedInputRecord, guard: () => void) {
    return registerRetainedInput(
      this.root,
      await this.database(),
      record,
      guard
    );
  }
  async inspectOrphanWorkspaces() {
    const { inspectOrphanWorkspaces } =
      await import("../repository-archive/retained-orphans");
    return inspectOrphanWorkspaces(this.root, await this.database());
  }
  async retainOrphanWorkspace(name: string, token: string, guard: () => void) {
    const { retainOrphanWorkspace } =
      await import("../repository-archive/retained-orphans");
    return retainOrphanWorkspace(
      this.root,
      await this.database(),
      name,
      token,
      guard
    );
  }
  async inspectRetainedRecovery() {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    const db = await this.database();
    const projection = (complete: boolean) => {
      const where = complete
        ? "json_extract(c.record,'$.phase')='complete'"
        : "(c.site_id IS NULL OR json_extract(c.record,'$.phase')!='complete')";
      const from =
        "FROM retained_replacements r JOIN retained_recovery_decisions d ON d.review=r.review LEFT JOIN retained_recovery_cleanup c ON c.site_id=r.id LEFT JOIN retained_recovery_storage s ON s.site_id=r.id WHERE " +
        where;
      const count = Number(
        db.prepare("SELECT COUNT(*) AS count " + from).get()!.count
      );
      const sites = db
        .prepare(
          "SELECT r.id,r.record,d.retained_at,c.record AS cleanup,s.record AS storage " +
            from +
            " ORDER BY COALESCE(json_extract(c.record,'$.completedAt'),d.retained_at) DESC,r.id LIMIT 64"
        )
        .all()
        .map((row) => {
          const record = this.retainedRecord(String(row.record));
          const cleanup = row.cleanup
            ? JSON.parse(String(row.cleanup))
            : undefined;
          const storage = row.storage
            ? JSON.parse(String(row.storage))
            : undefined;
          return {
            siteId: record.id,
            ...("kind" in record ? { kind: record.kind } : {}),
            ...(storage
              ? {
                  storage: {
                    phase: storage.phase,
                    startedAt: storage.startedAt,
                    completedAt: storage.completedAt,
                    completedWorkspaces: storage.completedWorkspaces,
                    totalWorkspaces: storage.plans.length,
                    directory: storage.directory,
                  },
                }
              : {}),
            ...retainedExportProjection(db, record.id),
            ...(cleanup
              ? {
                  cleanup: {
                    operationId: cleanup.operationId,
                    phase: cleanup.phase,
                    startedAt: cleanup.startedAt,
                    ...(cleanup.completedAt
                      ? { completedAt: cleanup.completedAt }
                      : { rescuePath: cleanup.bundlePath }),
                  },
                }
              : {}),
            targetPath: record.target,
            stagePath: record.stage,
            backupPath: record.directory,
            retainedAt: Number(row.retained_at),
          };
        });
      return { count, sites };
    };
    const active = projection(false),
      completed = projection(true);
    return {
      retainedCount: active.count,
      retained: active.sites,
      completedCount: completed.count,
      completed: completed.sites,
    };
  }
  private async retainedSite(siteId: string) {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    const db = await this.database();
    const row = db
      .prepare(
        "SELECT record,retained_at FROM retained_replacements r JOIN retained_recovery_decisions d ON d.review=r.review WHERE r.id=?"
      )
      .get(siteId);
    if (!row)
      throw new ToolRuntimeError(
        "REPOSITORY_RECOVERY_NOT_FOUND",
        "保留现场已变化，请刷新后重试"
      );
    const record = this.retainedRecord(String(row.record));
    if (record.id !== siteId) invalid();
    const entries = db
      .prepare(
        "SELECT bucket,path,info FROM retained_replacement_entries WHERE operation_id=? ORDER BY bucket,path"
      )
      .all(siteId);
    return {
      db,
      site: { record, entries, retainedAt: Number(row.retained_at) },
    };
  }
  async exportRetainedRecovery(
    siteId: string,
    operationId: string,
    directory: string,
    guard: () => void
  ) {
    const { db, site } = await this.retainedSite(siteId);
    const { exportRetainedRecovery } =
      await import("../repository-archive/retained-export");
    return exportRetainedRecovery(
      this.root,
      db,
      site,
      operationId,
      directory,
      guard
    );
  }
  async finishRetainedRecovery(
    siteId: string,
    operationId: string,
    guard: () => void
  ) {
    const { db, site } = await this.retainedSite(siteId);
    const { finishRetainedRecovery } =
      await import("../repository-archive/retained-cleanup");
    return finishRetainedRecovery(this.root, db, site, operationId, guard);
  }
  private async decide(operation: ReplacementOperation) {
    const committed = await this.repository!.committed(operation.record.taskId);
    if (committed) {
      if (!["publishing", "committed"].includes(operation.record.phase))
        throw new Error("数据库已提交，文件发布记录需要人工确认");
      operation.phase("committed");
    } else if (operation.record.phase === "committed") {
      throw new Error("文件提交记录与数据库回执不一致，请保留现场");
    }
  }
  /** An unclaimed workspace has no authority to replay side effects on its former external targets. */
  async assertPrivateQuiescent() {
    if (this.repository || this.namespace === FILE_REPLACEMENT_ROOT)
      throw new Error("此入口仅用于私有传输日志");
    const relative = this.namespace + "/journal.sqlite";
    const temporary = await fs.mkdtemp(
      path.join(os.tmpdir(), "aio-orphan-journal-")
    );
    let db: SessionDatabase | undefined;
    try {
      const snapshots: { relative: string; version: string | null }[] = [];
      const stamp = (info: Awaited<ReturnType<typeof fs.lstat>>) =>
        JSON.stringify([
          info.dev,
          info.ino,
          info.size,
          info.mtimeMs,
          info.ctimeMs,
          info.mode,
        ]);
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        const filename = await applicationPath(this.root, relative + suffix);
        const info = await fs
          .lstat(filename)
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          });
        snapshots.push({
          relative: relative + suffix,
          version: info ? stamp(info) : null,
        });
        if (info) {
          if (
            !info.isFile() ||
            info.isSymbolicLink() ||
            info.size > 2 * 1024 ** 3
          )
            invalid();
          // Rebuild the WAL index in the disposable copy. Opening the original can create sidecars even in read-only mode.
          if (suffix !== "-shm")
            await fs.copyFile(
              filename,
              path.join(temporary, "journal.sqlite" + suffix)
            );
        }
      }
      db = await openSessionDatabase(path.join(temporary, "journal.sqlite"), {
        readonly: true,
      });
      for (const snapshot of snapshots) {
        const filename = await applicationPath(this.root, snapshot.relative);
        const info = await fs
          .lstat(filename)
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
          });
        if ((info ? stamp(info) : null) !== snapshot.version)
          throw new ToolRuntimeError(
            "FILE_CHANGED",
            "私有传输日志在检查期间发生变化，请刷新后重试"
          );
      }
      if (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type IN ('table','trigger','view') AND name NOT IN ('replacements','replacement_entries') LIMIT 1"
          )
          .get()
      )
        throw new ToolRuntimeError(
          "FILE_RECOVERY_JOURNAL_INVALID",
          "私有传输日志包含额外内容，请保留工作目录并检查"
        );
      const records = db.prepare("SELECT id,record FROM replacements").all();
      const ids = new Set<string>();
      for (const row of records) {
        const record = parse(String(row.record));
        if (record.id !== row.id) invalid();
        ids.add(record.id);
        if (ownerAlive(record))
          throw new ToolRuntimeError(
            "FILE_TRANSFER_ACTIVE",
            "工作目录仍由文件传输持有，请等待原后台结束后重试"
          );
      }
      if (
        db
          .prepare("SELECT operation_id FROM replacement_entries")
          .all()
          .some((row) => !ids.has(String(row.operation_id)))
      )
        throw new ToolRuntimeError(
          "FILE_RECOVERY_JOURNAL_INVALID",
          "私有传输日志包含无归属条目，请保留工作目录并检查"
        );
    } finally {
      try {
        db?.close(true);
      } finally {
        await fs.rm(temporary, { recursive: true, force: true });
      }
    }
  }
  /** Private workspace owners drain before their closed journal can be transferred. */
  async assertPrivateIdle() {
    if (this.repository || this.namespace === FILE_REPLACEMENT_ROOT)
      throw new Error("此入口仅用于私有传输日志");
    for (const report of await this.recover()) {
      if (report.error.code !== "FILE_TRANSFER_RECOVERED") throw report.error;
      await this.acknowledge(report.id);
    }
    const db = await this.database();
    if (db.prepare("SELECT id FROM replacements LIMIT 1").get())
      throw new ToolRuntimeError(
        "FILE_TRANSFER_ACTIVE",
        "工作目录仍由文件传输持有，请等待原后台结束后重试"
      );
    if (
      db
        .prepare("SELECT operation_id FROM replacement_entries LIMIT 1")
        .get() ||
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type IN ('table','trigger','view') AND name NOT IN ('replacements','replacement_entries') LIMIT 1"
        )
        .get()
    )
      throw new ToolRuntimeError(
        "FILE_RECOVERY_JOURNAL_INVALID",
        "私有传输日志包含额外内容，请保留工作目录并检查"
      );
  }
  async tidyRetainedRecovery(siteId: string, guard: () => void) {
    const { db, site } = await this.retainedSite(siteId);
    const { tidyRetainedRecovery } =
      await import("../repository-archive/retained-storage");
    return tidyRetainedRecovery(this.root, db, site, guard);
  }
  async assertPreparedIdle() {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    const db = await this.database();
    if (
      db
        .prepare(
          "SELECT id FROM replacements WHERE json_extract(record,'$.phase')!='settled' LIMIT 1"
        )
        .get()
    )
      throw new ToolRuntimeError(
        "REPOSITORY_RESTORING",
        "配置文件仍由其他后台持有，请等待原后台结束后重试"
      );
  }
  async verifyPrepared(taskId: string) {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    const db = await this.database();
    for (const row of db
      .prepare(
        "SELECT record FROM replacements WHERE json_extract(record,'$.taskId')=? ORDER BY rowid"
      )
      .all(taskId)) {
      const record = parse(String(row.record));
      if (record.owner !== this.owner)
        throw new Error("文件恢复仍由其他后台持有");
      await verifyPreparedReplacement(
        new ReplacementOperation(record, db),
        this.entries(db, record)
      );
    }
  }
  /** Complete a live restore in reverse publication order using its durable database witness. */
  async finishPrepared(taskId: string): Promise<ReplacementRecoveryReport[]> {
    if (!this.repository) throw new Error("此文件日志未配置数据库提交见证");
    const db = await this.database(),
      reports: ReplacementRecoveryReport[] = [];
    const rows = db
      .prepare(
        "SELECT record FROM replacements WHERE json_extract(record,'$.taskId')=? ORDER BY rowid DESC"
      )
      .all(taskId);
    for (const row of rows) {
      const record = parse(String(row.record));
      if (record.owner !== this.owner)
        throw new Error("文件恢复仍由其他后台持有");
      const operation = new ReplacementOperation(record, db);
      if (record.phase !== "settled") {
        // A witness read failure leaves both published files and before-images intact.
        await this.decide(operation);
        try {
          operation.settle(
            await recoverReplacement(operation, this.entries(db, record))
          );
        } catch (failure) {
          operation.settle(
            new ToolRecoveryError(
              "FILE_TRANSFER_RECOVERY_REQUIRED",
              `配置文件恢复仍需处理，请检查目标 ${record.target} 及旧内容保护区 ${record.directory}`,
              {
                targetPath: record.target,
                stagePath: record.stage,
                backupPath: record.directory,
                reason:
                  failure instanceof Error ? failure.message : String(failure),
              }
            )
          );
        }
      }
      const report = operation.record.report!;
      reports.push({
        id: record.id,
        taskId,
        error: new ToolRecoveryError(
          report.code,
          report.message,
          report.details
        ),
      });
    }
    return reports;
  }
  /** User review consumes settled reports only; active recovery and external files are untouched. */
  async acknowledgeTask(taskId: string) {
    const db = await this.database();
    db.prepare(
      "DELETE FROM replacements WHERE json_extract(record,'$.taskId')=? AND json_extract(record,'$.phase')='settled'"
    ).run(taskId);
  }
  async acknowledge(id: string) {
    const db = await this.database();
    // An acknowledged report has already reached its durable task receipt.
    db.prepare(
      "DELETE FROM replacements WHERE id=? AND json_extract(record,'$.phase')='settled'"
    ).run(id);
  }
  async close() {
    await this.opening?.catch(() => {});
    const db = this.db;
    try {
      if (db && (this.repository || this.namespace !== FILE_REPLACEMENT_ROOT))
        this.transaction(db, () => {
          db.prepare(
            "UPDATE replacements SET record=json_set(record,'$.released',json('true')) WHERE json_extract(record,'$.owner')=?"
          ).run(this.owner);
        });
    } finally {
      db?.close(true);
      this.db = undefined;
      this.opening = undefined;
    }
  }
}

function retainedExportProjection(db: SessionDatabase, siteId: string) {
  const row = db
    .prepare(
      "SELECT record FROM retained_recovery_exports WHERE site_id=? AND json_extract(record,'$.workspaceSource') IS NULL ORDER BY (operation_id=(SELECT operation_id FROM retained_recovery_cleanup WHERE site_id=?)) DESC,rowid DESC LIMIT 1"
    )
    .get(siteId, siteId);
  if (!row) return {};
  const saved = JSON.parse(String(row.record));
  return {
    export: {
      operationId: saved.operationId,
      directory: saved.directory,
      destinationPath: saved.destinationPath,
      acceptedAt: saved.acceptedAt,
      ...(saved.verifiedAt ? { verifiedAt: saved.verifiedAt } : {}),
    },
  };
}

export class ReplacementOperation {
  constructor(
    readonly record: ReplacementRecord,
    private db: SessionDatabase
  ) {}
  parentsReady(parent: ReplacementInfo) {
    if (
      this.record.phase !== "preparing" ||
      !validInfo(parent) ||
      !parent.directory
    )
      invalid();
    const next: ReplacementRecord = {
      ...this.record,
      parent,
      phase: "staging",
    };
    this.db
      .prepare("UPDATE replacements SET record=? WHERE id=?")
      .run(JSON.stringify(next), next.id);
    Object.assign(this.record, next);
  }
  phase(value: ReplacementPhase) {
    const next = { ...this.record, phase: value };
    this.db
      .prepare("UPDATE replacements SET record=? WHERE id=?")
      .run(JSON.stringify(next), next.id);
    Object.assign(this.record, next);
  }
  remember(bucket: ReplacementBucket, filename: string, info: ReplacementInfo) {
    this.db
      .prepare(
        "INSERT INTO replacement_entries VALUES(?,?,?,?) ON CONFLICT(operation_id,bucket,path) DO UPDATE SET info=excluded.info"
      )
      .run(this.record.id, bucket, filename, JSON.stringify(info));
  }
  snapshot(
    bucket: ReplacementBucket,
    entries: Iterable<[string, ReplacementInfo]>
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [filename, info] of entries)
        this.remember(bucket, filename, info);
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  }
  forget(bucket: ReplacementBucket, filename: string) {
    this.db
      .prepare(
        "DELETE FROM replacement_entries WHERE operation_id=? AND bucket=? AND path=?"
      )
      .run(this.record.id, bucket, filename);
  }
  settle(error: ToolRecoveryError) {
    const next: ReplacementRecord = {
      ...this.record,
      phase: "settled",
      recoveryPhase:
        this.record.phase === "settled"
          ? this.record.recoveryPhase
          : this.record.phase,
      report: {
        code: error.code,
        message: error.message,
        details: error.details ?? null,
      },
    };
    this.db
      .prepare("UPDATE replacements SET record=? WHERE id=?")
      .run(JSON.stringify(next), next.id);
    Object.assign(this.record, next);
  }
  finish() {
    this.db.prepare("DELETE FROM replacements WHERE id=?").run(this.record.id);
  }
}
