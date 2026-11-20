// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { repositoryDomain } from "../repository-archive/domain";
import { prepareTranscriptionRestore } from "./transcription-archive";
import fs from "node:fs/promises";
import path from "node:path";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openSessionDatabase, type SessionDatabase } from "./database";
import type { TranscriptionConfig } from "../../shared/transcription/types";
import type {
  TranscriptionJobSnapshot,
  TranscriptionAssetInfo,
} from "../../shared/transcription/runtime";
export type {
  TranscriptionJobStatus,
  TranscriptionJobSnapshot,
} from "../../shared/transcription/runtime";
import { migrateLegacyTranscriptionTasks } from "../transcription/legacy";
export interface TranscriptionJob extends TranscriptionJobSnapshot {
  asset?: TranscriptionAssetInfo;
  legacyResultText?: string;
  resultReference?: import("../../background-runtime/host/transcription-result").TranscriptionResultReference;
  fingerprint: string;
  /** Hidden terminal receipts release their private execution configuration. */
  config?: TranscriptionConfig;
  overrideConfig?: Partial<TranscriptionConfig>;
  fallbackModelIdentifier?: string;
}
import {
  transcriptionJobTerminal,
  retainTranscriptionReceipt,
} from "../transcription/task-retention";
export { transcriptionJobTerminal } from "../transcription/task-retention";
import { deletionRecord } from "../transcription/deletion-records";
import type {
  TranscriptionResultDeletion,
  TranscriptionResultSnapshot,
} from "../../shared/transcription/results";
const FILE = "transcription/tasks.sqlite";
/** Private durable queue; it shares the repository's Bun/Node SQLite adapter, not session data. */
export class TranscriptionJournal {
  private db?: SessionDatabase;
  private opening?: Promise<void>;
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(private root: string) {}
  repositoryDomain(scope: <T>(action: () => Promise<T>) => Promise<T>) {
    return repositoryDomain(
      this.root,
      "transcription",
      () => this.ready(),
      (action) => scope(async () => action(await this.ready())),
      prepareTranscriptionRestore
    );
  }
  private async ready() {
    if (this.closing) throw Error("转写任务仓储正在退出");
    await (this.opening ??= (async () => {
      const filename = applicationPath(this.root, FILE);
      await fs.mkdir(path.dirname(filename), { recursive: true });

      this.db = await openSessionDatabase(filename);
      this.db
        .exec(`CREATE TABLE IF NOT EXISTS transcription_tasks (id TEXT PRIMARY KEY, operation_id TEXT UNIQUE NOT NULL, asset_id TEXT NOT NULL, status TEXT NOT NULL, body_json TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS transcription_active_asset ON transcription_tasks(asset_id) WHERE status IN ('queued','processing','retrying','publishingFailure','publishingSuccess');
        CREATE TABLE IF NOT EXISTS transcription_result_deletions(operation_id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, status TEXT NOT NULL, body_json TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS transcription_pending_deletion ON transcription_result_deletions(asset_id) WHERE status='pending';`);
      await migrateLegacyTranscriptionTasks(this.root, this.db);
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS transcription_visible_tasks ON transcription_tasks(asset_id) WHERE json_extract(body_json,'$.hiddenAt') IS NULL"
      );
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS transcription_visible_versions ON transcription_tasks(id, json_extract(body_json,'$.revision')) WHERE json_extract(body_json,'$.hiddenAt') IS NULL"
      );
      if (
        !this.db
          .prepare(
            "SELECT value FROM transcription_metadata WHERE key='hidden-receipts-v1'"
          )
          .get()
      ) {
        this.db.exec("BEGIN IMMEDIATE");
        try {
          this.db.exec(
            `UPDATE transcription_tasks SET body_json=json_remove(body_json,'$.config','$.fallbackModelIdentifier','$.resultReference') WHERE json_extract(body_json,'$.hiddenAt') > 0 AND status IN ('completed','error','cancelled','interrupted');`
          );
          this.db
            .prepare(
              "INSERT INTO transcription_metadata(key,value) VALUES('hidden-receipts-v1','1')"
            )
            .run();
          this.db.exec("COMMIT");
        } catch (error) {
          this.db.exec("ROLLBACK");
          throw error;
        }
      }
    })());

    return this.db!;
  }
  private run<T>(action: (db: SessionDatabase) => T): Promise<T> {
    const task = this.ready().then(action);
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    );
    return task;
  }
  private decode(row?: Record<string, unknown>): TranscriptionJob | undefined {
    if (!row) return;
    const job = JSON.parse(String(row.body_json)) as TranscriptionJob;
    if (!job.config && !(job.hiddenAt && transcriptionJobTerminal(job)))
      throw Error("转写任务缺少执行配置，原记录已保留，请检查数据目录");
    return job;
  }
  get(id: string) {
    return this.run((db) =>
      this.decode(
        db
          .prepare("SELECT body_json FROM transcription_tasks WHERE id=?")
          .get(id)
      )
    );
  }
  operation(id: string) {
    return this.run((db) =>
      this.decode(
        db
          .prepare(
            "SELECT body_json FROM transcription_tasks WHERE operation_id=?"
          )
          .get(id)
      )
    );
  }
  activeAsset(assetId: string) {
    return this.run((db) =>
      this.decode(
        db
          .prepare(
            "SELECT body_json FROM transcription_tasks WHERE asset_id=? AND status IN ('queued','processing','retrying','publishingFailure','publishingSuccess')"
          )
          .get(assetId)
      )
    );
  }
  visibleVersions() {
    return this.run((db) =>
      db
        .prepare(
          "SELECT id, json_extract(body_json,'$.revision') AS revision FROM transcription_tasks INDEXED BY transcription_visible_versions WHERE json_extract(body_json,'$.hiddenAt') IS NULL ORDER BY rowid DESC"
        )
        .all()
        .map((row) => [row.id, row.revision])
    );
  }
  list() {
    return this.run((db) =>
      db
        .prepare(
          "SELECT body_json FROM transcription_tasks WHERE json_extract(body_json,'$.hiddenAt') IS NULL ORDER BY rowid"
        )
        .all()
        .map((row) => this.decode(row)!)
    );
  }
  accept(job: TranscriptionJob): Promise<TranscriptionJob> {
    return this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const prior = this.decode(
          db
            .prepare(
              "SELECT body_json FROM transcription_tasks WHERE operation_id=?"
            )
            .get(job.operationId)
        );
        if (prior) {
          if (prior.fingerprint !== job.fingerprint)
            throw Error("转写操作标识已用于其他请求");
          db.exec("COMMIT");
          return prior;
        }
        const active = db
          .prepare(
            "SELECT id FROM transcription_tasks WHERE asset_id=? AND status IN ('queued','processing','retrying','publishingFailure','publishingSuccess')"
          )
          .get(job.assetId);
        if (active) throw Error("该资产已有转写任务，请等待或取消当前任务");
        const text = JSON.stringify(job);
        const usage = db
          .prepare(
            "SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(body_json AS BLOB))),0) AS bytes FROM transcription_tasks WHERE json_extract(body_json,'$.hiddenAt') IS NULL"
          )
          .get()!;
        if (
          Number(usage.count) >= 2000 ||
          Number(usage.bytes) + Buffer.byteLength(text) > 32 * 1024 * 1024 ||
          Buffer.byteLength(text) > 1024 * 1024
        )
          throw Error("转写任务记录已满，请清理完成的记录后重试");
        db.prepare(
          "INSERT INTO transcription_tasks(id,operation_id,asset_id,status,body_json) VALUES(?,?,?,?,?)"
        ).run(job.id, job.operationId, job.assetId, job.status, text);
        db.exec("COMMIT");
        return structuredClone(job);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }
  save(job: TranscriptionJob): Promise<TranscriptionJob> {
    return this.run((db) => {
      const previous = this.decode(
        db
          .prepare("SELECT body_json FROM transcription_tasks WHERE id=?")
          .get(job.id)
      );
      if (!previous || previous.revision !== job.revision)
        throw Error("转写任务记录已变化，请重新读取");
      const next = { ...job, revision: job.revision + 1 },
        text = JSON.stringify(next);
      if (Buffer.byteLength(text) > 1024 * 1024)
        throw Error("转写任务记录过大");
      db.prepare(
        "UPDATE transcription_tasks SET status=?,body_json=? WHERE id=?"
      ).run(next.status, text, next.id);
      return structuredClone(next);
    });
  }
  async hideAsset(assetId: string) {
    const ids = await this.run((db) =>
      db
        .prepare(
          "SELECT id FROM transcription_tasks WHERE asset_id=? AND json_extract(body_json,'$.hiddenAt') IS NULL"
        )
        .all(assetId)
        .map((row) => String(row.id))
    );
    await this.hide(ids);
  }
  hide(ids: readonly string[]) {
    return this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const jobs = ids.map((id) => {
          const job = this.decode(
            db
              .prepare("SELECT body_json FROM transcription_tasks WHERE id=?")
              .get(id)
          );
          if (!job) throw Error("转写任务不存在");
          if (!transcriptionJobTerminal(job))
            throw Error("请先等待任务结束，再清理记录");
          return job;
        });
        for (const job of jobs) {
          if (job.hiddenAt) continue;
          const next = {
            ...job,
            hiddenAt: Date.now(),
            revision: job.revision + 1,
          };
          db.prepare(
            "UPDATE transcription_tasks SET body_json=? WHERE id=?"
          ).run(JSON.stringify(retainTranscriptionReceipt(next)), job.id);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }
  private decodeDeletion(row: Record<string, unknown>) {
    const record = deletionRecord(JSON.parse(String(row.body_json)));
    if (
      row.operation_id !== record.command.operationId ||
      row.asset_id !== record.command.assetId ||
      row.status !== record.status
    )
      throw Error("转写删除记录损坏，原记录已保留，请检查数据目录");
    return record;
  }
  pendingDeletions() {
    return this.run((db) =>
      db
        .prepare(
          "SELECT * FROM transcription_result_deletions WHERE status='pending' ORDER BY rowid"
        )
        .all()
        .map((row) => this.decodeDeletion(row))
    );
  }
  deletion(operationId: string) {
    return this.run((db) => {
      const row = db
        .prepare(
          "SELECT * FROM transcription_result_deletions WHERE operation_id=?"
        )
        .get(operationId);
      return row ? this.decodeDeletion(row) : undefined;
    });
  }
  acceptDeletion(record: TranscriptionResultDeletion) {
    return this.run((db) => {
      const count = db
        .prepare(
          "SELECT COUNT(*) AS count FROM transcription_result_deletions WHERE status='pending'"
        )
        .get()!;
      if (Number(count.count) >= 32)
        throw Error("待确认的转写删除过多，请先重试已有删除");
      db.prepare(
        "INSERT INTO transcription_result_deletions(operation_id,asset_id,status,body_json) VALUES(?,?,?,?)"
      ).run(
        record.command.operationId,
        record.command.assetId,
        record.status,
        JSON.stringify(record)
      );
    });
  }
  completeDeletion(
    record: TranscriptionResultDeletion,
    receipt: TranscriptionResultSnapshot
  ) {
    return this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const jobs = db
          .prepare(
            "SELECT body_json FROM transcription_tasks WHERE asset_id=? AND json_extract(body_json,'$.hiddenAt') IS NULL"
          )
          .all(record.command.assetId)
          .map((row) => this.decode(row)!);
        if (jobs.some((job) => !transcriptionJobTerminal(job)))
          throw Error("转写删除仍在等待执行排空");
        const put = db.prepare(
          "UPDATE transcription_tasks SET body_json=? WHERE id=?"
        );
        for (const job of jobs)
          if (!job.hiddenAt)
            put.run(
              JSON.stringify(
                retainTranscriptionReceipt({
                  ...job,
                  hiddenAt: Date.now(),
                  revision: job.revision + 1,
                })
              ),
              job.id
            );
        const completed = { ...record, status: "completed" as const, receipt };
        db.prepare(
          "UPDATE transcription_result_deletions SET status='completed',body_json=? WHERE operation_id=? AND status='pending'"
        ).run(JSON.stringify(completed), record.command.operationId);
        db.exec("COMMIT");
        return completed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }
  async close() {
    this.closing = true;
    await Promise.allSettled(this.pending);
    await this.opening?.catch(() => {});
    this.db?.close();
    this.db = undefined;
  }
}
