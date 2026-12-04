// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmOperation } from "@aiohub/llm-core";

export const callStatuses = [
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
] as const;
export type CallStatus = (typeof callStatuses)[number];
export type CallOperation = LlmOperation | "models";
export const retentionDays = [7, 30, 90] as const;
export type CallSource = "business" | "diagnostic";
export interface CallContext {
  toolId?: string;
  purpose?: string;
  sessionId?: string;
  nodeId?: string;
  agentId?: string;
  agentName?: string;
  parentCallId?: string;
  taskId?: string;
  /** Runtime-only monotonic origin for task timeline placement. */
  speedTask?: { id: string; origin: number };
  sourceKind?: CallSource;
}
export type CallTaskContext = Omit<
  CallContext,
  "taskId" | "sourceKind" | "parentCallId" | "speedTask"
>;
export function callLogLabel(value: unknown, limit = 160): string | undefined {
  return typeof value === "string"
    ? value
        .replace(/[\x00-\x1f\x7f]/g, " ")
        .trim()
        .slice(0, limit) || undefined
    : undefined;
}
export function callTaskContext(value: unknown): CallTaskContext {
  if (!value || typeof value !== "object") return {};
  const result: CallTaskContext = {};
  for (const key of [
    "toolId",
    "purpose",
    "sessionId",
    "nodeId",
    "agentId",
    "agentName",
  ] as const) {
    const field = callLogLabel((value as Record<string, unknown>)[key]);
    if (field) result[key] = field;
  }
  return result;
}
export interface CallTarget {
  profileId: string;
  profileName?: string;
  modelId?: string;
  modelName?: string;
  /** Canonical identity and revision, present only for explicitly identified models. */
  modelIdentity?: [string, string?];
  mayHideReasoning?: boolean;
  providerType?: string;
  adapterId?: string;
}
export interface UsageTotals {
  input: number | null;
  output: number | null;
  total: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
}
export interface CallUsage extends UsageTotals {
  status: "reported" | "partial" | "missing";
  reportedFields?: Record<string, number>;
  estimated?: { input: number; output: number; total: number };
}
export interface CallRecord {
  id: number;
  callId: string;
  requestId?: string;
  context: CallContext & { sourceKind: CallSource };
  requested: CallTarget;
  lastTarget?: CallTarget;
  operation: CallOperation;
  configurationRevision?: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  firstOutputMs?: number;
  outputObserved: boolean;
  status: CallStatus;
  finishReason?: string;
  attemptCount: number;
  usage?: CallUsage;
  resultUsage?: CallUsage;
  errorCode?: string;
  errorMessage?: string;
}
export interface CallAttempt {
  attemptIndex: number;
  requestId?: string;
  target: CallTarget;
  status: CallStatus;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  streaming: boolean;
  httpRequestCount: number;
  speed?: {
    offsetMs: number;
    reasoningObserved: boolean;
    mayHideReasoning: boolean;
    reasoningEffort?: string;
  };
  httpStatus?: number;
  ttfbMs?: number;
  streamReadFailure?: {
    receivedBytes: number;
    silentMs?: number;
    code?: string;
  };
  firstOutputMs?: number;
  endpointOrigin?: string;
  upstreamRequestId?: string;
  upstreamTaskId?: string;
  reportedModel?: string;
  usage?: CallUsage;
  errorCode?: string;
  errorMessage?: string;
  retryAction?: "retry" | "stop";
  retryReason?: string;
  media?: {
    images?: number;
    videos?: number;
    audios?: number;
    audioSeconds?: number;
  };
}
export interface CallLogFilter {
  from: number;
  to: number;
  sourceKind?: CallSource;
  toolId?: string;
  modelId?: string;
  profileId?: string;
  status?: CallStatus;
  purpose?: string;
  sessionId?: string;
  taskId?: string;
  requestId?: string;
}
export interface CallLogQuery {
  filter: CallLogFilter;
  upperId?: number;
}
export interface CallLogCursor {
  startedAt: number;
  id: number;
}
export interface CallLogPage {
  rows: CallRecord[];
  upperId: number;
  next?: CallLogCursor;
}
export interface CallLogDetail {
  call: CallRecord;
  attempts: CallAttempt[];
}
export interface CallLogSettings {
  enabled: boolean;
  retentionDays: (typeof retentionDays)[number];
}
export interface CallLogHealth {
  settings: CallLogSettings;
  saveWarning: boolean;
}
export interface CallLogStats {
  counts: Record<CallStatus, number>;
  usage: UsageTotals;
  completedHttpAttempts: number;
  reportedAttempts: number;
  cache: {
    input: number | null;
    read: number | null;
    comparable: number;
    knownInput: number;
  };
  trend: Array<{
    from: number;
    to: number;
    calls: number;
    input: number | null;
    output: number | null;
  }>;
  tools: Array<{ id: string; label?: string; count: number }>;
  models: Array<{ id: string; label?: string; count: number }>;
  channels: Array<{
    id: string;
    label?: string;
    count: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    interrupted: number;
    running: number;
    avgDurationMs: number | null;
  }>;
}
export const callLogRankingDimensions = [
  "modelId",
  "toolId",
  "profileId",
] as const;
export const callLogRankingMetrics = ["tokens", "count"] as const;
export type CallLogRankingDimension = (typeof callLogRankingDimensions)[number];
export type CallLogRankingMetric = (typeof callLogRankingMetrics)[number];
export interface CallLogRankingQuery extends CallLogQuery {
  dimension: CallLogRankingDimension;
  metric: CallLogRankingMetric;
}
export interface CallLogRanking {
  rows: Array<{ id: string | null; label: string | null; value: number }>;
  total: number | null;
}
export interface CallLogFacets {
  tools: Array<{ id: string; label?: string }>;
  models: Array<{ id: string; label?: string }>;
  channels: Array<{ id: string; label?: string }>;
  purposes: string[];
}
export const callLogMethods = [
  "callLogs.speedOverview",
  "callLogs.speedDetail",
  "callLogs.list",
  "callLogs.get",
  "callLogs.stats",
  "callLogs.rankings",
  "callLogs.facets",
  "callLogs.getSettings",
  "callLogs.updateSettings",
  "callLogs.clear",
  "callLogs.export",
] as const;
