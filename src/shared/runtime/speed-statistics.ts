// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { CallAttempt, CallStatus } from "./call-logs";

export interface SpeedTask {
  id: string;
  moduleId: string;
  agentId?: string;
  agentName?: string;
  startedAt: number;
  durationMs?: number;
  status: CallStatus;
}
export interface SpeedToolStep {
  id: string;
  name: string;
  offsetMs: number;
  durationMs: number;
  status: CallStatus;
}
export type SpeedAttempt = Pick<
  CallAttempt,
  | "startedAt"
  | "target"
  | "status"
  | "streaming"
  | "durationMs"
  | "firstOutputMs"
  | "speed"
  | "retryAction"
> & {
  usage?: Pick<
    NonNullable<CallAttempt["usage"]>,
    "input" | "output" | "cacheRead" | "reasoning" | "reportedFields"
  >;
};
export interface SpeedCall {
  id: string;
  purpose?: string;
  agentName?: string;
  attempt: SpeedAttempt;
}
export interface SpeedMetric {
  median: number | null;
  samples: number;
}
export interface SpeedMetrics {
  samples: number;
  firstOutput: SpeedMetric;
  generation: SpeedMetric;
  requestRate: SpeedMetric;
  duration: SpeedMetric;
}
export interface SpeedModel extends SpeedMetrics {
  key: string;
  name: string;
  target: SpeedAttempt["target"];
  channelHint?: string;
  channels: Array<
    SpeedMetrics & { key: string; name: string; routeModel?: string }
  >;
}
export interface SpeedSource {
  key: string;
  moduleId: string;
  agentName?: string;
  tasks: number;
  duration: SpeedMetric;
  calls: SpeedMetric;
}
export interface SpeedOverview {
  models: SpeedModel[];
  sources: SpeedSource[];
}
export type SpeedSelection =
  | { kind: "channel"; model: string; channel: string }
  | { kind: "source"; source: string }
  | { kind: "task"; id: string };
export type SpeedDetail =
  | { kind: "channel"; calls: SpeedCall[] }
  | { kind: "source"; tasks: Array<SpeedTask & { calls: number }> }
  | {
      kind: "task";
      task: SpeedTask;
      calls: SpeedCall[];
      tools: SpeedToolStep[];
    }
  | null;

export function speedReadings(attempt: SpeedAttempt) {
  const usage = attempt.usage;
  const output = usage?.output ?? null;
  const reasoning = usage?.reasoning ?? null;
  const separate =
    typeof usage?.reportedFields?.candidatesTokenCount === "number";
  const observed = attempt.speed?.reasoningObserved;
  const duration = attempt.durationMs;
  const first = attempt.streaming ? attempt.firstOutputMs : undefined;
  const generationMs =
    first !== undefined && duration !== undefined
      ? duration - first
      : undefined;
  const totalOutput =
    output === null ? null : output + (separate ? (reasoning ?? 0) : 0);
  const tokens =
    output === null
      ? null
      : separate
        ? output + (observed ? (reasoning ?? 0) : 0)
        : observed
          ? output
          : reasoning !== null
            ? reasoning <= output
              ? output - reasoning
              : null
            : attempt.speed?.mayHideReasoning
              ? null
              : output;
  const success = attempt.status === "succeeded";
  const generation =
    success && tokens !== null && generationMs !== undefined && generationMs > 0
      ? (tokens * 1000) / generationMs
      : null;
  const exclusion =
    !success || generationMs === undefined || tokens === null
      ? null
      : generationMs < 500
        ? "short-duration"
        : tokens < 32
          ? "few-tokens"
          : null;
  return {
    firstOutputMs: first ?? null,
    generation,
    exclusion,
    tokens,
    totalOutput,
    requestRate:
      success && totalOutput !== null && duration !== undefined && duration > 0
        ? (totalOutput * 1000) / duration
        : null,
  };
}
