// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { applicationPath } from "../../background-runtime/host/application-files";
import { openDatabase, type SqliteDatabase, type SqliteValue } from "../sqlite";
import { createModuleLogger } from "../logging";
import { prepareSelectedFile } from "../file-operator/selected-output";
import { ToolRuntimeError } from "../tools/types";
import {
  usageKeys,
  type CallLogPort,
} from "../../llm-apis/execution/callObservation";
import {
  callLogRankingDimensions,
  callLogRankingMetrics,
  callStatuses,
  retentionDays,
  type CallAttempt,
  type CallLogCursor,
  type CallLogDetail,
  type CallLogFacets,
  type CallLogFilter,
  type CallLogHealth,
  type CallLogPage,
  type CallLogRanking,
  type CallLogRankingDimension,
  type CallLogRankingMetric,
  type CallLogSettings,
  type CallLogStats,
  type CallRecord,
  type CallStatus,
  type UsageTotals,
} from "../../shared/runtime/call-logs";

import { speedSchema, speedOverview, speedDetail } from "./speed-store";
import type {
  SpeedSelection,
  SpeedTask,
  SpeedToolStep,
} from "../../shared/runtime/speed-statistics";

const day = 86_400_000;
const hour = day / 24;
const pageSize = 50;
const logger = createModuleLogger("backend/llm-call-log");
const schema = `
CREATE TABLE IF NOT EXISTS ai_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT UNIQUE NOT NULL,
  request_id TEXT, task_id TEXT, tool_id TEXT, purpose TEXT, source_kind TEXT NOT NULL,
  session_id TEXT, model_id TEXT, model_name TEXT,
  started_at INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_calls_time ON ai_calls(started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS ai_calls_tool ON ai_calls(tool_id, started_at DESC);
CREATE INDEX IF NOT EXISTS ai_calls_status ON ai_calls(status, started_at DESC);
CREATE INDEX IF NOT EXISTS ai_calls_session ON ai_calls(session_id, started_at DESC);
CREATE TABLE IF NOT EXISTS ai_call_attempts (
  call_id TEXT NOT NULL REFERENCES ai_calls(call_id) ON DELETE CASCADE,
  attempt_index INTEGER NOT NULL, profile_id TEXT NOT NULL, profile_name TEXT,
  started_at INTEGER NOT NULL, status TEXT NOT NULL, duration_ms INTEGER, http_count INTEGER NOT NULL,
  usage_status TEXT, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
  cache_read INTEGER, cache_write INTEGER, reasoning INTEGER, summary TEXT NOT NULL,
  PRIMARY KEY (call_id, attempt_index)
);
CREATE INDEX IF NOT EXISTS ai_attempts_profile ON ai_call_attempts(profile_id, started_at DESC);
CREATE TABLE IF NOT EXISTS call_log_preferences (
  id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, retention_days INTEGER NOT NULL
);
INSERT OR IGNORE INTO call_log_preferences VALUES (1, 1, 30);
${speedSchema}
`;
const filters = {
  sourceKind: "source_kind",
  toolId: "tool_id",
  modelId: "model_id",
  status: "status",
  purpose: "purpose",
  sessionId: "session_id",
  taskId: "task_id",
  requestId: "request_id",
} as const;
const usageColumns = {
  input: "input_tokens",
  output: "output_tokens",
  total: "total_tokens",
  cacheRead: "cache_read",
  cacheWrite: "cache_write",
  reasoning: "reasoning",
} as const;
const usageSql = usageKeys
  .map((key) => `SUM(${usageColumns[key]}) AS ${key}`)
  .join(", ");
const badInput = () =>
  new ToolRuntimeError(
    "CALL_LOG_INVALID_REQUEST",
    "日志查询参数无效，请检查筛选后重试"
  );
const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw badInput();
  return value as Record<string, unknown>;
}
function range(value: unknown): Pick<CallLogFilter, "from" | "to"> {
  const { from, to } = object(value);
  if (
    !integer(from) ||
    !integer(to) ||
    (from as number) >= (to as number) ||
    (to as number) > 8.64e15
  )
    throw badInput();
  return { from: from as number, to: to as number };
}
function filter(value: unknown): CallLogFilter {
  const fields = object(value);
  const result = range(fields) as CallLogFilter;
  for (const key of [...Object.keys(filters), "profileId"] as Array<
    Exclude<keyof CallLogFilter, "from" | "to">
  >) {
    const value = fields[key];
    if (value === undefined) continue;
    if (
      typeof value !== "string" ||
      !value ||
      value.length > (key === "modelId" ? 512 : 160)
    )
      throw badInput();
    if (key === "status" && !callStatuses.includes(value as CallStatus))
      throw badInput();
    if (key === "sourceKind" && value !== "business" && value !== "diagnostic")
      throw badInput();
    Object.assign(result, { [key]: value });
  }
  return result;
}
function selection(query: CallLogFilter, upperId: number) {
  const where = ["c.started_at >= ?", "c.started_at < ?", "c.id <= ?"];
  const params: SqliteValue[] = [query.from, query.to, upperId];
  for (const [key, column] of Object.entries(filters) as Array<
    [keyof typeof filters, string]
  >) {
    if (query[key] !== undefined) {
      where.push(`c.${column} = ?`);
      params.push(query[key]!);
    }
  }
  if (query.profileId) {
    where.push(
      "EXISTS (SELECT 1 FROM ai_call_attempts a WHERE a.call_id = c.call_id AND a.profile_id = ?)"
    );
    params.push(query.profileId);
  }
  return { where, params };
}
function aggregateSelection(query: CallLogFilter, upperId: number) {
  const { where, params } = selection(query, upperId);
  const calls = `WITH calls AS (SELECT c.* FROM ai_calls c WHERE ${where.join(" AND ")})`;
  const attempts = `${calls}, attempts AS (
    SELECT a.*, c.started_at AS call_start, c.model_id, c.model_name, c.tool_id
    FROM ai_call_attempts a JOIN calls c USING(call_id)
    ${query.profileId ? "WHERE a.profile_id = ?" : ""}
  )`;
  return {
    calls,
    attempts,
    params,
    attemptParams: query.profileId ? [...params, query.profileId] : params,
  };
}
function view(row: Record<string, SqliteValue>): CallRecord {
  return {
    ...(JSON.parse(String(row.summary)) as CallRecord),
    id: Number(row.id),
    status: row.status as CallStatus,
  };
}
function writeAttempt(db: SqliteDatabase, callId: string, a: CallAttempt) {
  db.prepare(
    `INSERT OR REPLACE INTO ai_call_attempts SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM ai_calls WHERE call_id = ? AND status = 'running')`
  ).run(
    callId,
    a.attemptIndex,
    a.target.profileId,
    a.target.profileName ?? null,
    a.startedAt,
    a.status,
    a.durationMs ?? null,
    a.httpRequestCount,
    a.usage?.status ?? null,
    ...usageKeys.map((key) => a.usage?.[key] ?? null),
    JSON.stringify(a),
    callId
  );
}
function transaction(db: SqliteDatabase, work: () => void) {
  db.exec("BEGIN");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export class CallLogService implements CallLogPort {
  private db?: SqliteDatabase;
  private queue = Promise.resolve();
  private readonly timer: ReturnType<typeof setInterval>;
  private settings: CallLogSettings = { enabled: true, retentionDays: 30 };
  private saveWarning = false;
  private pendingSettings = 0;
  private readonly exportLifetime = new AbortController();
  constructor(private root: string) {
    this.write(() => {});
    this.timer = setInterval(() => this.write((db) => this.prune(db)), day);
    this.timer.unref?.();
  }
  private async open(): Promise<SqliteDatabase> {
    if (this.db) return this.db;
    const file = applicationPath(this.root, "llm-runtime/call-logs.sqlite");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const db = await openDatabase(file);
    try {
      db.exec(schema);
      const row = db
        .prepare(
          "SELECT enabled, retention_days FROM call_log_preferences WHERE id = 1"
        )
        .get()!;
      this.settings = {
        enabled: row.enabled === 1,
        retentionDays: row.retention_days as CallLogSettings["retentionDays"],
      };
      db.exec(
        "UPDATE ai_calls SET status = 'interrupted' WHERE status = 'running'"
      );
      db.exec(
        "UPDATE speed_tasks SET status = 'interrupted' WHERE status = 'running'"
      );
      this.prune(db);
      this.db = db;
      return db;
    } catch (error) {
      db.close(true);
      throw error;
    }
  }
  private prune(db: SqliteDatabase) {
    db.prepare(
      "DELETE FROM ai_calls WHERE status <> 'running' AND started_at < ?"
    ).run(Date.now() - this.settings.retentionDays * day);
    db.prepare(
      "DELETE FROM speed_tasks WHERE status <> 'running' AND started_at < ?"
    ).run(Date.now() - this.settings.retentionDays * day);
  }
  private run<T>(work: (db: SqliteDatabase) => T): Promise<T> {
    const operation = this.queue.then(async () => work(await this.open()));
    this.queue = operation.then(
      () => {},
      () => {}
    );
    return operation;
  }
  private write(work: (db: SqliteDatabase) => void) {
    void this.run((db) => {
      work(db);
      this.saveWarning = false;
    }).catch((error) => this.warn(error));
  }
  private warn(error: unknown) {
    if (!this.saveWarning)
      logger.warn(
        "AI 调用日志存储异常",
        error instanceof Error ? { name: error.name } : undefined
      );
    this.saveWarning = true;
  }
  start(record: CallRecord) {
    if (this.db && !this.settings.enabled && !this.pendingSettings)
      return false;
    const initial = { ...record };
    this.write((db) => {
      if (!this.settings.enabled) return;
      const c = initial.context;
      db.prepare(
        "INSERT INTO ai_calls(call_id,request_id,task_id,tool_id,purpose,source_kind,session_id,model_id,model_name,started_at,status,summary) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
      ).run(
        initial.callId,
        initial.requestId ?? null,
        c.taskId ?? null,
        c.toolId ?? null,
        c.purpose ?? null,
        c.sourceKind,
        c.sessionId ?? null,
        initial.requested.modelId ?? null,
        initial.requested.modelName ?? null,
        initial.startedAt,
        initial.status,
        JSON.stringify(initial)
      );
    });
    return true;
  }
  save(record: CallRecord, lastAttempt?: CallAttempt) {
    this.write((db) =>
      transaction(db, () => {
        if (lastAttempt) writeAttempt(db, record.callId, lastAttempt);
        db.prepare(
          "UPDATE ai_calls SET status = ?, summary = ? WHERE call_id = ? AND status = 'running'"
        ).run(record.status, JSON.stringify(record), record.callId);
      })
    );
  }
  startSpeedTask(task: SpeedTask) {
    if (this.db && !this.settings.enabled && !this.pendingSettings) return;
    this.write((db) => {
      if (this.settings.enabled)
        db.prepare("INSERT OR IGNORE INTO speed_tasks VALUES (?,?,?,?)").run(
          task.id,
          task.startedAt,
          task.status,
          JSON.stringify(task)
        );
    });
  }
  finishSpeedTask(task: SpeedTask) {
    this.write((db) => {
      db.prepare(
        "UPDATE speed_tasks SET status = ?, summary = ? WHERE id = ? AND status = 'running'"
      ).run(task.status, JSON.stringify(task), task.id);
    });
  }
  recordSpeedTool(taskId: string, step: SpeedToolStep) {
    this.write((db) => {
      db.prepare(
        `INSERT OR IGNORE INTO speed_tools SELECT ?,?,? WHERE EXISTS
        (SELECT 1 FROM speed_tasks WHERE id = ?)`
      ).run(taskId, step.id, JSON.stringify(step), taskId);
    });
  }
  speedOverview(raw: unknown) {
    const time = range(object(raw).range);
    return this.run((db) => {
      this.prune(db);
      return speedOverview(db, time);
    });
  }
  speedDetail(raw: unknown) {
    const input = object(raw);
    const time = range(input.range);
    const s = object(input.selection);
    const key = (field: string) =>
      typeof s[field] === "string" &&
      s[field].length > 0 &&
      s[field].length <= 2048;
    if (
      !(s.kind === "channel" && key("model") && key("channel")) &&
      !(s.kind === "source" && key("source")) &&
      !(s.kind === "task" && key("id"))
    )
      throw badInput();
    return this.run((db) =>
      speedDetail(db, time, s as unknown as SpeedSelection)
    );
  }
  private upper(db: SqliteDatabase, value: unknown): number {
    if (value === undefined)
      return Number(
        db.prepare("SELECT coalesce(max(id),0) AS id FROM ai_calls").get()!.id
      );
    if (!integer(value)) throw badInput();
    return value as number;
  }
  private page(
    db: SqliteDatabase,
    query: CallLogFilter,
    upperId: number,
    cursor?: CallLogCursor,
    size = pageSize
  ): CallLogPage {
    const { where, params } = selection(query, upperId);
    if (cursor) {
      where.push("(c.started_at,c.id) < (?,?)");
      params.push(cursor.startedAt, cursor.id);
    }
    const rows = db
      .prepare(
        `SELECT c.id,c.status,c.summary FROM ai_calls c WHERE ${where.join(" AND ")} ORDER BY c.started_at DESC, c.id DESC LIMIT ?`
      )
      .all(...params, size + 1)
      .map(view);
    const hasNext = rows.length > size;
    if (hasNext) rows.pop();
    const last = rows[rows.length - 1];
    return {
      rows,
      upperId,
      next:
        hasNext && last
          ? { startedAt: last.startedAt, id: last.id }
          : undefined,
    };
  }
  list(raw: unknown) {
    const input = object(raw);
    const query = filter(input.filter);
    const cursor =
      input.cursor === undefined ? undefined : object(input.cursor);
    if (
      cursor &&
      (!integer(cursor.startedAt) ||
        !integer(cursor.id) ||
        input.upperId === undefined)
    )
      throw badInput();
    return this.run((db) =>
      this.page(
        db,
        query,
        this.upper(db, input.upperId),
        cursor as CallLogCursor | undefined
      )
    );
  }
  private attempts(db: SqliteDatabase, callId: string): CallAttempt[] {
    return db
      .prepare(
        "SELECT summary FROM ai_call_attempts WHERE call_id = ? ORDER BY attempt_index"
      )
      .all(callId)
      .map(({ summary }) => JSON.parse(String(summary)) as CallAttempt);
  }
  get(raw: unknown): Promise<CallLogDetail | null> {
    const { callId } = object(raw);
    if (typeof callId !== "string" || !/^[0-9a-f-]{36}$/i.test(callId))
      throw badInput();
    return this.run((db) => {
      const row = db
        .prepare("SELECT id,status,summary FROM ai_calls WHERE call_id = ?")
        .get(callId);
      return row
        ? {
            call: view(row),
            attempts: this.attempts(db, callId),
          }
        : null;
    });
  }
  stats(raw: unknown): Promise<CallLogStats> {
    const input = object(raw);
    const query = filter(input.filter);
    return this.run((db) => {
      const { calls, attempts, params, attemptParams } = aggregateSelection(
        query,
        this.upper(db, input.upperId)
      );
      const counts = Object.fromEntries(
        callStatuses.map((status) => [status, 0])
      ) as CallLogStats["counts"];
      for (const row of db
        .prepare(
          `${calls} SELECT status,count(*) AS n FROM calls GROUP BY status`
        )
        .all(...params))
        counts[row.status as CallStatus] = Number(row.n);
      const totals = db
        .prepare(
          `${attempts} SELECT ${usageSql},
        count(CASE WHEN status<>'running' AND http_count>0 THEN 1 END) AS completed,
        count(CASE WHEN status<>'running' AND http_count>0 AND usage_status='reported' THEN 1 END) AS reported,
        count(input_tokens) AS cache_base,
        count(CASE WHEN cache_read <= input_tokens THEN 1 END) AS cache_comparable,
        sum(CASE WHEN cache_read <= input_tokens THEN input_tokens END) AS cache_input,
        sum(CASE WHEN cache_read <= input_tokens THEN cache_read END) AS cache_hit
        FROM attempts`
        )
        .get(...attemptParams)!;
      const usage = Object.fromEntries(
        usageKeys.map((key) => [key, totals[key] as number | null])
      ) as unknown as UsageTotals;
      const channels = db
        .prepare(
          `${attempts} SELECT profile_id AS id, max(profile_name) AS label, count(*) AS count,
        count(CASE WHEN status='succeeded' THEN 1 END) AS succeeded, count(CASE WHEN status='failed' THEN 1 END) AS failed,
        count(CASE WHEN status='cancelled' THEN 1 END) AS cancelled, count(CASE WHEN status='interrupted' THEN 1 END) AS interrupted,
        count(CASE WHEN status='running' THEN 1 END) AS running, avg(duration_ms) AS avgDurationMs
        FROM attempts GROUP BY profile_id ORDER BY count DESC, id LIMIT 50`
        )
        .all(...attemptParams) as unknown as CallLogStats["channels"];
      const groups = (
        key: "tool_id" | "model_id",
        label: "NULL" | "max(model_name)"
      ) =>
        db
          .prepare(
            `${calls} SELECT ${key} AS id, ${label} AS label, count(*) AS count FROM calls WHERE ${key} IS NOT NULL GROUP BY ${key} ORDER BY count DESC, id LIMIT 12`
          )
          .all(...params) as unknown as CallLogStats["tools"];
      const span = query.to - query.from;
      const width = span <= day * 2 ? hour : Math.ceil(span / day / 31) * day;
      const base = Math.floor(query.from / width) * width;
      const bucket = (field: string) =>
        `CAST((${field} - ${base}) / ${width} AS INTEGER)`;
      const activity = new Map(
        db
          .prepare(
            `${calls} SELECT ${bucket("started_at")} AS b,count(*) AS n FROM calls GROUP BY b`
          )
          .all(...params)
          .map((r) => [Number(r.b), Number(r.n)])
      );
      const tokens = new Map(
        db
          .prepare(
            `${attempts} SELECT ${bucket("call_start")} AS b,sum(input_tokens) AS input,sum(output_tokens) AS output FROM attempts GROUP BY b`
          )
          .all(...attemptParams)
          .map((r) => [Number(r.b), r])
      );
      const trend = Array.from(
        { length: Math.ceil((query.to - base) / width) },
        (_, b) => ({
          from: Math.max(query.from, base + b * width),
          to: Math.min(query.to, base + (b + 1) * width),
          calls: activity.get(b) ?? 0,
          input: (tokens.get(b)?.input ?? null) as number | null,
          output: (tokens.get(b)?.output ?? null) as number | null,
        })
      );
      return {
        counts,
        usage,
        channels,
        tools: groups("tool_id", "NULL"),
        models: groups("model_id", "max(model_name)"),
        trend,
        completedHttpAttempts: Number(totals.completed),
        reportedAttempts: Number(totals.reported),
        cache: {
          input: totals.cache_input as number | null,
          read: totals.cache_hit as number | null,
          comparable: Number(totals.cache_comparable),
          knownInput: Number(totals.cache_base),
        },
      };
    });
  }
  rankings(raw: unknown): Promise<CallLogRanking> {
    const input = object(raw);
    const query = filter(input.filter);
    const dimension = input.dimension as CallLogRankingDimension;
    const metric = input.metric as CallLogRankingMetric;
    if (
      !callLogRankingDimensions.includes(dimension) ||
      !callLogRankingMetrics.includes(metric)
    )
      throw badInput();
    const { key, label } = {
      modelId: { key: "model_id", label: "max(model_name)" },
      toolId: { key: "tool_id", label: "NULL" },
      profileId: { key: "profile_id", label: "max(profile_name)" },
    }[dimension];
    const usesAttempts = metric === "tokens" || dimension === "profileId";
    // Prefer the canonical total; if it is absent, count only the known components.
    const value =
      metric === "count"
        ? "count(*)"
        : `SUM(COALESCE(total_tokens,
      CASE WHEN input_tokens IS NOT NULL OR output_tokens IS NOT NULL
        THEN COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) END))`;
    return this.run((db) => {
      const { calls, attempts, params, attemptParams } = aggregateSelection(
        query,
        this.upper(db, input.upperId)
      );
      const result = db
        .prepare(
          `
        ${usesAttempts ? attempts : calls}, grouped AS (
          SELECT ${key} AS id, ${label} AS label, ${value} AS value
          FROM ${usesAttempts ? "attempts" : "calls"}
          GROUP BY ${key} HAVING value IS NOT NULL
        )
        SELECT *, SUM(value) OVER () AS total FROM grouped
        ORDER BY value DESC, id LIMIT 20
      `
        )
        .all(...(usesAttempts ? attemptParams : params));
      return {
        rows: result.map((row) => ({
          id: row.id as string | null,
          label: row.label as string | null,
          value: Number(row.value),
        })),
        total: result.length ? Number(result[0].total) : null,
      };
    });
  }
  facets(raw: unknown): Promise<CallLogFacets> {
    const input = object(raw);
    const { from, to, sourceKind } = filter(input.filter);
    return this.run((db) => {
      const { where, params } = selection(
        { from, to, sourceKind },
        this.upper(db, input.upperId)
      );
      const base = `WITH calls AS (SELECT c.* FROM ai_calls c WHERE ${where.join(" AND ")})`;
      const group = (statement: string) =>
        db
          .prepare(`${base} ${statement}`)
          .all(...params)
          .map((row) => ({
            id: String(row.id),
            label: row.label == null ? undefined : String(row.label),
          }));
      return {
        tools: group(
          "SELECT tool_id AS id FROM calls WHERE tool_id IS NOT NULL GROUP BY tool_id ORDER BY tool_id"
        ),
        models: group(
          "SELECT model_id AS id,max(model_name) AS label FROM calls WHERE model_id IS NOT NULL GROUP BY model_id ORDER BY model_id"
        ),
        channels: group(
          "SELECT profile_id AS id,max(profile_name) AS label FROM ai_call_attempts JOIN calls USING(call_id) GROUP BY profile_id ORDER BY profile_id"
        ),
        purposes: group(
          "SELECT purpose AS id FROM calls WHERE purpose IS NOT NULL GROUP BY purpose ORDER BY purpose"
        ).map(({ id }) => id),
      };
    });
  }
  async getSettings(): Promise<CallLogHealth> {
    await this.run(() => {}).catch((error) => this.warn(error));
    return { settings: { ...this.settings }, saveWarning: this.saveWarning };
  }
  updateSettings(raw: unknown): Promise<CallLogHealth> {
    const next = object(raw);
    if (
      typeof next.enabled !== "boolean" ||
      !retentionDays.includes(
        next.retentionDays as CallLogSettings["retentionDays"]
      )
    )
      throw badInput();
    const settings = next as unknown as CallLogSettings;
    ++this.pendingSettings;
    return this.run((db) => {
      db.prepare(
        "UPDATE call_log_preferences SET enabled=?,retention_days=? WHERE id=1"
      ).run(+settings.enabled, settings.retentionDays);
      this.settings = {
        enabled: settings.enabled,
        retentionDays: settings.retentionDays,
      };
      this.prune(db);
      this.saveWarning = false;
      return { settings: this.settings, saveWarning: false };
    }).finally(() => --this.pendingSettings);
  }
  clear(raw: unknown) {
    const input = object(raw);
    const time = input.range === undefined ? undefined : range(input.range);
    return this.run((db) => {
      if (time)
        db.prepare(
          "DELETE FROM ai_calls WHERE status <> 'running' AND started_at >= ? AND started_at < ?"
        ).run(time.from, time.to);
      else db.exec("DELETE FROM ai_calls WHERE status <> 'running'");
      const deleted = Number(db.prepare("SELECT changes() AS n").get()!.n);
      if (time)
        db.prepare(
          "DELETE FROM speed_tasks WHERE status <> 'running' AND started_at >= ? AND started_at < ?"
        ).run(time.from, time.to);
      else db.exec("DELETE FROM speed_tasks WHERE status <> 'running'");
      return { deleted };
    });
  }
  async export(raw: unknown) {
    const input = object(raw);
    const json = input.format === "json";
    if (input.format !== undefined && !json && input.format !== "csv")
      throw badInput();
    const single = input.callId !== undefined;
    if (single && !json) throw badInput();
    const query = single ? undefined : filter(input.filter);
    if (
      typeof input.destination !== "string" ||
      !(json ? /\.json$/i : /\.csv$/i).test(input.destination)
    )
      throw badInput();
    const signal = this.exportLifetime.signal;
    const detail = single ? await this.get({ callId: input.callId }) : null;
    if (single && !detail)
      throw new ToolRuntimeError("CALL_LOG_NOT_FOUND", "这条调用记录已被清理");
    const upperId = await this.run((db) => this.upper(db, input.upperId));
    const selected = await prepareSelectedFile(
      this.root,
      input.destination,
      256 * 1024 * 1024,
      { signal }
    );
    let count = 0;
    const service = this;
    async function* chunks() {
      if (detail) {
        count = 1;
        yield Buffer.from(JSON.stringify([detail], null, 2));
        return;
      }
      if (!query) throw badInput();
      if (json) yield Buffer.from("[\n");
      else
        yield Buffer.from(
          "\ufeff" +
            csv([
              "时间",
              "状态",
              "来源",
              "用途",
              "请求渠道",
              "请求模型",
              "最后尝试渠道",
              "最后尝试模型",
              "操作",
              "耗时毫秒",
              "首输出毫秒",
              "尝试数",
              "已报告输入 Token",
              "已报告输出 Token",
              "调用 ID",
              "请求 ID",
              "任务 ID",
            ])
        );
      let cursor: CallLogCursor | undefined;
      do {
        signal.throwIfAborted();
        const { page, details } = await service.run((db) => {
          const page = service.page(db, query, upperId, cursor, 400);
          const details = json
            ? page.rows.map((call) => ({
                call,
                attempts: service.attempts(db, call.callId),
              }))
            : undefined;
          return { page, details };
        });
        cursor = page.next;
        if (details) {
          for (const detail of details) {
            yield Buffer.from(
              (count++ ? ",\n" : "") + JSON.stringify(detail, null, 2)
            );
          }
          continue;
        }
        count += page.rows.length;
        yield Buffer.from(
          page.rows
            .map((c) =>
              csv([
                new Date(c.startedAt).toISOString(),
                c.status,
                c.context.toolId,
                c.context.purpose,
                c.requested.profileName ?? c.requested.profileId,
                c.requested.modelName ?? c.requested.modelId,
                c.lastTarget?.profileName ?? c.lastTarget?.profileId,
                c.lastTarget?.modelName ?? c.lastTarget?.modelId,
                c.operation,
                c.durationMs,
                c.firstOutputMs,
                c.attemptCount,
                c.usage?.input,
                c.usage?.output,
                c.callId,
                c.requestId,
                c.context.taskId,
              ])
            )
            .join("")
        );
      } while (cursor);
      if (json) yield Buffer.from("\n]\n");
    }
    await selected.publish(chunks());
    return { count };
  }
  stopExports() {
    this.exportLifetime.abort();
  }
  async shutdown() {
    clearInterval(this.timer);
    this.stopExports();
    await this.queue;
    this.db?.close(true);
  }
}
function csv(values: Array<string | number | null | undefined>) {
  return (
    values
      .map((value) => {
        if (typeof value !== "string") return String(value ?? "");
        const text = /^(?:\s*[=+\-@\uff1d\uff0b\uff0d\uff20]|[\t\r\n])/.test(
          value
        )
          ? "'" + value
          : value;
        return '"' + text.replace(/"/g, '""') + '"';
      })
      .join(",") + "\r\n"
  );
}
