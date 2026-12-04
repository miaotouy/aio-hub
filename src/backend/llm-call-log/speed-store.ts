// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SqliteDatabase, SqliteValue } from "../sqlite";
import type { CallAttempt } from "../../shared/runtime/call-logs";
import {
  speedReadings,
  type SpeedAttempt,
  type SpeedCall,
  type SpeedDetail,
  type SpeedMetric,
  type SpeedMetrics,
  type SpeedModel,
  type SpeedOverview,
  type SpeedSelection,
  type SpeedTask,
  type SpeedToolStep,
} from "../../shared/runtime/speed-statistics";

export const speedSchema = `
CREATE TABLE IF NOT EXISTS speed_tasks (
  id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS speed_tasks_time ON speed_tasks(started_at DESC);
CREATE INDEX IF NOT EXISTS ai_calls_task ON ai_calls(task_id);
CREATE INDEX IF NOT EXISTS ai_attempts_time ON ai_call_attempts(started_at DESC);
CREATE TABLE IF NOT EXISTS speed_tools (
  task_id TEXT NOT NULL REFERENCES speed_tasks(id) ON DELETE CASCADE,
  id TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY (task_id, id)
);
`;
const recentLimit = 30;
type Range = { from: number; to: number };
const modelKey = ({ target }: SpeedAttempt) =>
  JSON.stringify(
    target.modelIdentity
      ? ["identity", ...target.modelIdentity]
      : ["route", target.profileId, target.modelId]
  );
const channelKey = ({ target }: SpeedAttempt) => target.profileId;
const sourceKey = (task: SpeedTask) =>
  JSON.stringify(
    task.agentId ? ["agent", task.agentId] : ["module", task.moduleId]
  );

function metric(values: Array<number | null | undefined>): SpeedMetric {
  const sorted = values
    .filter((n): n is number => n != null)
    .sort((a, b) => a - b);
  const samples = sorted.length;
  const middle = Math.floor(samples / 2);
  return {
    samples,
    median: !samples
      ? null
      : samples % 2
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2,
  };
}
function summarize(attempts: SpeedAttempt[]): SpeedMetrics {
  const samples = attempts.filter(({ status }) => status === "succeeded");
  const metrics = samples.map(speedReadings);
  return {
    samples: samples.length,
    firstOutput: metric(metrics.map(({ firstOutputMs }) => firstOutputMs)),
    generation: metric(
      metrics.map(({ generation, exclusion }) =>
        exclusion ? null : generation
      )
    ),
    requestRate: metric(metrics.map(({ requestRate }) => requestRate)),
    duration: metric(samples.map(({ durationMs }) => durationMs)),
  };
}
function group<T>(values: Iterable<T>, key: (value: T) => string) {
  const map = new Map<string, T[]>();
  for (const value of values) {
    const k = key(value);
    const list = map.get(k);
    if (list) list.push(value);
    else map.set(k, [value]);
  }
  return map;
}
// Older logs and attempts that failed before transport handoff carry no speed sample.
const observed = `a.http_count > 0 AND json_type(a.summary, '$.speed') = 'object'
  AND json_extract(c.summary, '$.operation') = 'chat'`;
function projectAttempt(attempt: CallAttempt): SpeedAttempt {
  const {
    startedAt,
    target,
    status,
    streaming,
    durationMs,
    firstOutputMs,
    speed,
    retryAction,
    usage,
  } = attempt;
  return {
    startedAt,
    target,
    status,
    streaming,
    durationMs,
    firstOutputMs,
    speed,
    retryAction,
    usage: usage && {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      reasoning: usage.reasoning,
      reportedFields:
        typeof usage.reportedFields?.candidatesTokenCount === "number"
          ? { candidatesTokenCount: usage.reportedFields.candidatesTokenCount }
          : undefined,
    },
  };
}
function* calls(
  db: SqliteDatabase,
  where: string,
  params: SqliteValue[],
  newest = false
): Generator<SpeedCall> {
  for (const row of db
    .prepare(
      `SELECT a.summary AS attempt, c.call_id, c.purpose,
    json_extract(c.summary, '$.context.agentName') AS agent_name
    FROM ai_call_attempts a JOIN ai_calls c USING(call_id) JOIN speed_tasks t ON t.id = c.task_id
    WHERE c.source_kind = 'business' AND ${observed} AND ${where}
    ORDER BY a.started_at ${newest ? "DESC" : "ASC"}, a.rowid ${newest ? "DESC" : "ASC"}`
    )
    .all(...params)) {
    const attempt = JSON.parse(row.attempt as string) as CallAttempt;
    yield {
      id: `${row.call_id}:${attempt.attemptIndex}`,
      purpose: row.purpose as string | undefined,
      agentName: row.agent_name as string | undefined,
      attempt: projectAttempt(attempt),
    };
  }
}
function tasks(db: SqliteDatabase, { from, to }: Range) {
  return db
    .prepare(
      `SELECT t.summary, t.status,
    (SELECT count(*) FROM ai_calls c JOIN ai_call_attempts a USING(call_id)
      WHERE c.task_id = t.id AND c.source_kind = 'business' AND ${observed}) AS calls
    FROM speed_tasks t WHERE t.started_at >= ? AND t.started_at < ?
    ORDER BY t.started_at DESC`
    )
    .all(from, to)
    .map((row) => ({
      ...(JSON.parse(row.summary as string) as SpeedTask),
      status: row.status as SpeedTask["status"],
      calls: Number(row.calls),
    }));
}
export function speedOverview(db: SqliteDatabase, range: Range): SpeedOverview {
  const attempts = Array.from(
    calls(
      db,
      "a.started_at >= ? AND a.started_at < ? AND a.status = 'succeeded'",
      [range.from, range.to],
      true
    ),
    (row) => row.attempt
  );
  const models: SpeedModel[] = Array.from(
    group(attempts, modelKey),
    ([key, rows]) => {
      const target = rows[0].target;
      return {
        key,
        target,
        name: target.modelName ?? target.modelId ?? "—",
        channelHint: target.modelIdentity
          ? undefined
          : (target.profileName ?? target.profileId),
        ...summarize(rows),
        channels: Array.from(group(rows, channelKey), ([key, channel]) => ({
          key,
          name: channel[0].target.profileName ?? channel[0].target.profileId,
          routeModel: channel.every(
            ({ target }) => target.modelId === channel[0].target.modelId
          )
            ? channel[0].target.modelId
            : undefined,
          ...summarize(channel),
        })).sort((a, b) => b.samples - a.samples),
      };
    }
  ).sort((a, b) => b.samples - a.samples);
  const sources = Array.from(
    group(tasks(db, range), sourceKey),
    ([key, rows]) => ({
      key,
      moduleId: rows[0].moduleId,
      agentName: rows[0].agentName,
      tasks: rows.length,
      duration: metric(rows.map((row) => row.durationMs)),
      calls: metric(
        rows.filter((row) => row.status !== "running").map((row) => row.calls)
      ),
    })
  ).sort((a, b) => b.tasks - a.tasks);
  return { models, sources };
}
export function speedDetail(
  db: SqliteDatabase,
  range: Range,
  selection: SpeedSelection
): SpeedDetail {
  switch (selection.kind) {
    case "channel": {
      const recent: SpeedCall[] = [];
      for (const call of calls(
        db,
        "a.profile_id = ? AND a.started_at >= ? AND a.started_at < ?",
        [selection.channel, range.from, range.to],
        true
      )) {
        if (modelKey(call.attempt) !== selection.model) continue;
        recent.push(call);
        if (recent.length === recentLimit) break;
      }
      return { kind: "channel", calls: recent };
    }
    case "source":
      return {
        kind: "source",
        tasks: tasks(db, range)
          .filter((task) => sourceKey(task) === selection.source)
          .slice(0, recentLimit),
      };
    case "task": {
      const row = db
        .prepare(
          "SELECT summary, status FROM speed_tasks WHERE id = ? AND started_at >= ? AND started_at < ?"
        )
        .get(selection.id, range.from, range.to);
      if (!row) return null;
      return {
        kind: "task",
        task: {
          ...(JSON.parse(row.summary as string) as SpeedTask),
          status: row.status as SpeedTask["status"],
        },
        calls: [...calls(db, "c.task_id = ?", [selection.id])],
        tools: db
          .prepare("SELECT summary FROM speed_tools WHERE task_id = ?")
          .all(selection.id)
          .map((row) => JSON.parse(row.summary as string) as SpeedToolStep),
      };
    }
  }
}
