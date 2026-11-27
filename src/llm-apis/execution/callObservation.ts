// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  mergeTokenUsage,
  getModelIdentity,
  resolveModelExecution,
  type ChannelExecution,
  type TokenUsage,
  type TransportObserver,
} from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import {
  callLogLabel,
  callTaskContext,
  type CallAttempt,
  type CallContext,
  type CallOperation,
  type CallRecord,
  type CallTarget,
  type CallUsage,
  type UsageTotals,
} from "../../shared/runtime/call-logs";
import type {
  LlmRequestOptions,
  LlmResponse,
  MediaGenerationOptions,
} from "../types";
import type { EmbeddingResponse } from "../embedding-types";

export interface CallLogPort {
  start(record: CallRecord): boolean;
  save(record: CallRecord, lastAttempt?: CallAttempt): void;
}
export const usageKeys = [
  "input",
  "output",
  "total",
  "cacheRead",
  "cacheWrite",
  "reasoning",
] as const satisfies readonly (keyof UsageTotals)[];
const inputKey =
  /^(prompt_tokens|input_tokens|promptTokenCount|billed_units\.input_tokens)$/;
const outputKey = /^(completion_tokens|output_tokens|candidatesTokenCount)$/;
const totalKey = /^(total_tokens|totalTokenCount)$/;
const numeric = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const safeId = (v: unknown) =>
  typeof v === "string" && /^[a-zA-Z0-9._:-]{1,160}$/.test(v) ? v : undefined;

export function projectCallUsage(usage?: TokenUsage): CallUsage {
  const fields = Object.fromEntries(
    Object.entries(usage?.reportedUsageFields ?? {})
      .filter(
        ([key, value]) =>
          /^[a-zA-Z][\w.]{0,79}$/.test(key) && numeric(value) !== null
      )
      .slice(0, 48)
  );
  const has = (pattern: RegExp) =>
    Object.keys(fields).some((key) => pattern.test(key));
  const reported = usage?.providerUsageStatus === "reported";
  const input = reported || has(inputKey) ? numeric(usage?.promptTokens) : null;
  const output =
    reported || has(outputKey) ? numeric(usage?.completionTokens) : null;
  const cacheRead = numeric(usage?.promptTokensDetails?.cachedTokens);
  return {
    status: reported
      ? "reported"
      : Object.keys(fields).length
        ? "partial"
        : "missing",
    input,
    output,
    total:
      (input !== null && output !== null) || has(totalKey)
        ? numeric(usage?.totalTokens)
        : null,
    cacheRead,
    cacheWrite: numeric(usage?.promptTokensDetails?.cacheWriteTokens),
    reasoning: numeric(usage?.completionTokensDetails?.reasoningTokens),
    ...(Object.keys(fields).length ? { reportedFields: fields } : {}),
  };
}

function accumulateUsage(
  previous: TokenUsage | undefined,
  next: TokenUsage | undefined
) {
  if (!next || next.isLocalEstimated || next.providerUsageStatus === "missing")
    return previous;
  const merged = mergeTokenUsage(previous, next);
  // Preserve the decoder's canonical total when its report carries one, including zero.
  if (merged && previous) {
    const carriesTotal = (usage: TokenUsage) =>
      Object.keys(usage.reportedUsageFields ?? {}).some((key) =>
        totalKey.test(key)
      );
    if (carriesTotal(next)) merged.totalTokens = next.totalTokens;
    else if (carriesTotal(previous)) merged.totalTokens = previous.totalTokens;
  }
  return merged;
}

export function snapshotTarget(
  profileId: string,
  modelId: string | undefined,
  profile?: LlmProfile,
  operation?: CallOperation
): CallTarget {
  const model = profile?.models.find((item) => item.id === modelId);
  const identity = model && getModelIdentity(model);
  const base: CallTarget = {
    profileId: callLogLabel(profileId) ?? "",
    profileName: callLogLabel(profile?.name),
    modelId: callLogLabel(modelId, 512),
    modelName: callLogLabel(model?.name),
    modelIdentity: identity
      ? [identity.canonicalId, identity.revision ?? undefined]
      : undefined,
    mayHideReasoning: model?.capabilities?.thinking || profile?.type === "vcp",
  };
  if (
    !profile ||
    profile.type === "virtual" ||
    !operation ||
    operation === "models"
  )
    return {
      ...base,
      providerType: profile?.type,
      adapterId: operation === "models" ? "model-list" : undefined,
    };
  try {
    const selection = resolveModelExecution({
      profile,
      model: model ?? { id: modelId ?? "" },
      operation,
    });
    return {
      ...base,
      providerType: selection.effectiveProfile.type,
      adapterId: selection.adapterId,
    };
  } catch {
    return { ...base, providerType: profile.type };
  }
}

function errorDetails(
  error: unknown,
  signal?: AbortSignal
): { code: string; status: "failed" | "cancelled"; httpStatus?: number } {
  const value = error as
    | {
        name?: string;
        code?: unknown;
        status?: number;
        statusCode?: number;
        cause?: unknown;
      }
    | undefined;
  const leaf =
    value?.name === "ChannelExecutionError"
      ? errorDetails(value.cause, signal)
      : undefined;
  const reason = signal?.aborted
    ? (signal.reason as { name?: string } | undefined)
    : undefined;
  if (
    reason?.name === "TimeoutError" ||
    value?.name === "TimeoutError" ||
    value?.code === "ETIMEDOUT"
  )
    return { code: "TIMEOUT", status: "failed" };
  if (signal?.aborted) return { code: "CANCELLED", status: "cancelled" };
  if (leaf) return leaf;
  if (value?.code === "UPSTREAM_INCOMPLETE")
    return { code: value.code, status: "failed" };
  if (value?.code === "STREAM_INTERRUPTED" || value?.name === "AbortError")
    return { code: "NETWORK", status: "failed" };
  const status = value?.status ?? value?.statusCode;
  if (
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
  )
    return { code: `HTTP_${status}`, status: "failed", httpStatus: status };
  if (value?.name === "ChannelConfigurationError")
    return { code: "CHANNEL_CONFIGURATION", status: "failed" };
  if (
    value?.name === "ApiKeyUnavailableError" ||
    value?.name === "KeyUnavailableError"
  )
    return { code: "KEY_UNAVAILABLE", status: "failed" };
  if (
    typeof value?.code === "string" &&
    /^(ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE)$/.test(
      value.code
    )
  )
    return { code: "NETWORK", status: "failed" };
  return { code: "REQUEST_FAILED", status: "failed" };
}

export function combineTransportObservers(
  ...observers: Array<TransportObserver | undefined>
): TransportObserver {
  const notify = <K extends Exclude<keyof TransportObserver, "onOutput">>(
    method: K,
    value: Parameters<NonNullable<TransportObserver[K]>>[0]
  ) => {
    for (const observer of observers)
      (observer?.[method] as ((event: typeof value) => void) | undefined)?.(
        value
      );
  };
  return {
    onOutput: (kind) => {
      for (const observer of observers) observer?.onOutput?.(kind);
    },
    onRequest: (e) => notify("onRequest", e),
    onResponseStart: (e) => notify("onResponseStart", e),
    onResponseChunk: (e) => notify("onResponseChunk", e),
    onUsage: (e) => notify("onUsage", e),
    onError: (e) => notify("onError", e),
  };
}

type Result = LlmResponse | EmbeddingResponse;
export interface AttemptTiming {
  start(
    request: Pick<
      LlmRequestOptions,
      "reasoningEffort" | "thinkingEnabled" | "thinkingBudget"
    >
  ): void;
  end(): void;
}

export class CallObservation {
  private attempts: CallAttempt[] = [];
  private settled = false;
  private persisted = 0;
  private stopAttempt?: (
    detail?: ReturnType<typeof errorDetails>,
    result?: Result
  ) => void;
  private attemptSignal?: AbortSignal;

  constructor(
    private port: CallLogPort,
    private record: CallRecord,
    private speedOrigin?: number,
    private readonly started = performance.now()
  ) {}

  route(execution: ChannelExecution, signal?: AbortSignal) {
    const latest = this.attempts[this.attempts.length - 1];
    if (
      this.settled ||
      !latest ||
      execution.attempts.length !== this.attempts.length
    )
      return;
    const outcome = execution.attempts[execution.attempts.length - 1];
    if (!outcome) return;
    this.stopAttempt?.(
      outcome.status === "error"
        ? errorDetails(this.attemptSignal?.reason, this.attemptSignal ?? signal)
        : undefined
    );
    latest.retryAction = outcome.decision?.action;
    latest.retryReason = outcome.decision?.reason;
    if (latest.retryAction === "retry") this.persistPrevious(latest);
  }

  async attempt<T extends Result>(
    target: CallTarget,
    requestId: string | undefined,
    signal: AbortSignal | undefined,
    execute: (hooks: {
      observer: TransportObserver;
      output(kind?: "reasoning"): void;
      mediaTask(id?: string): void;
      timing: AttemptTiming;
    }) => Promise<T>
  ): Promise<T> {
    const previous = this.attempts[this.attempts.length - 1];
    if (previous && !this.settled) this.persistPrevious(previous);
    let started = performance.now();
    let ended: number | undefined;
    const attempt: CallAttempt = {
      attemptIndex: this.attempts.length + 1,
      target,
      requestId: callLogLabel(requestId),
      startedAt: Date.now(),
      status: "running",
      httpRequestCount: 0,
      streaming: false,
      ...(this.speedOrigin === undefined
        ? {}
        : {
            speed: {
              offsetMs: started - this.speedOrigin,
              reasoningObserved: false,
              mayHideReasoning: Boolean(target.mayHideReasoning),
            },
          }),
    };
    if (!this.settled) this.attempts.push(attempt);
    let stagedUsage: TokenUsage | undefined;
    let firstRequest: number | undefined;
    let lastByteAt: number | undefined;
    let receivedBytes = 0;
    let readingStream = false;
    const secrets = new Set<string>();
    const credentialName =
      /authorization|key|token|secret|cookie|password|credential|signature/i;
    const upstreamId = (value: unknown) => {
      const id = safeId(value);
      if (!id) return;
      return [...secrets].some(
        (secret) => secret === id || (secret.length >= 8 && id.includes(secret))
      )
        ? undefined
        : id;
    };
    const active = () =>
      !this.settled && attempt.status === "running" && !signal?.aborted;
    const observer: TransportObserver = {
      onOutput: (kind) => output(kind),
      onRequest: (event) => {
        if (!active()) return;
        attempt.requestId ??= callLogLabel(event.requestId);
        firstRequest ??= event.startedAt;
        attempt.httpRequestCount++;
        receivedBytes = 0;
        lastByteAt = undefined;
        readingStream = event.request.streaming;
        attempt.streamReadFailure = undefined;
        attempt.streaming ||= event.request.streaming;
        attempt.httpStatus = undefined;
        attempt.upstreamRequestId = undefined;
        for (const [key, value] of Object.entries(event.request.headers)) {
          if (credentialName.test(key)) {
            secrets.add(value);
            secrets.add(value.replace(/^(Bearer|Basic)\s+/i, ""));
          }
        }
        try {
          const url = new URL(event.request.url);
          attempt.endpointOrigin = url.origin;
          for (const [key, value] of url.searchParams) {
            if (credentialName.test(key)) secrets.add(value);
          }
        } catch {
          /* Invalid URLs have no origin. */
        }
      },
      onResponseStart: (event) => {
        if (!active()) return;
        attempt.httpStatus = event.status;
        attempt.upstreamRequestId = upstreamId(
          Object.entries(event.headers).find(([key]) =>
            /^(x-request-id|request-id|x-goog-request-id|x-amzn-requestid)$/i.test(
              key
            )
          )?.[1]
        );
      },
      onError: ({ error, occurredAt }) => {
        if (!active()) return;
        const status = attempt.httpStatus;
        attempt.httpStatus = errorDetails(error).httpStatus ?? status;
        if (
          readingStream &&
          status !== undefined &&
          status >= 200 &&
          status < 300
        ) {
          const code = (error as { code?: unknown } | null)?.code;
          attempt.streamReadFailure = {
            receivedBytes,
            silentMs:
              lastByteAt === undefined
                ? undefined
                : Math.max(0, occurredAt - lastByteAt),
            // Arbitrary adapter error text/codes can include credentials or response data.
            code:
              typeof code === "string" &&
              /^(ECONNRESET|EPIPE|ETIMEDOUT|ERR_STREAM_PREMATURE_CLOSE|ABORT_ERR)$/.test(
                code
              )
                ? code
                : undefined,
          };
        }
      },
      onResponseChunk: (event) => {
        if (!active() || firstRequest === undefined || !event.chunk.byteLength)
          return;
        attempt.ttfbMs ??= Math.max(0, event.receivedAt - firstRequest);
        receivedBytes += event.chunk.byteLength;
        lastByteAt = event.receivedAt;
      },
      onUsage: ({ usage }) => {
        if (
          active() &&
          !usage.isLocalEstimated &&
          usage.providerUsageStatus !== "missing"
        )
          stagedUsage = accumulateUsage(stagedUsage, usage);
      },
    };
    const output = (kind?: "reasoning") => {
      if (!active()) return;
      const now = performance.now();
      if (attempt.speed && kind === "reasoning")
        attempt.speed.reasoningObserved = true;
      this.record.outputObserved = true;
      this.record.firstOutputMs ??= now - this.started;
      attempt.firstOutputMs ??= now - started;
    };
    const stop = (
      failure?: ReturnType<typeof errorDetails>,
      result?: Result
    ) => {
      if (this.settled || attempt.status !== "running") return;
      attempt.finishedAt = Date.now();
      attempt.durationMs = (ended ?? performance.now()) - started;
      attempt.status = failure?.status ?? "succeeded";
      attempt.errorCode = failure?.code;
      if (failure)
        attempt.httpStatus =
          failure.httpStatus ??
          (failure.status === "cancelled" || failure.code === "TIMEOUT"
            ? undefined
            : attempt.httpStatus);
      if (result && "data" in result) {
        attempt.reportedModel = upstreamId(result.model);
        stagedUsage = accumulateUsage(stagedUsage, result.providerUsage);
      } else if (result) {
        const decision = result.decision;
        if (decision) {
          attempt.reportedModel = upstreamId(decision.model);
          attempt.upstreamRequestId ??= upstreamId(decision.id);
          const { inputTokens, outputTokens } = decision.usage;
          stagedUsage = accumulateUsage(stagedUsage, {
            providerUsageStatus: "reported",
            reportedUsageFields: {
              input_tokens: inputTokens,
              output_tokens: outputTokens,
            },
            promptTokens: inputTokens,
            completionTokens: outputTokens,
            totalTokens: inputTokens + outputTokens,
          });
        }
        const reported =
          result.providerUsage ??
          result.rerank?.providerUsage ??
          (result.usage?.providerUsageStatus && !result.usage.isLocalEstimated
            ? result.usage
            : undefined);
        if (reported?.providerUsageStatus !== "missing")
          stagedUsage = accumulateUsage(stagedUsage, reported);
        if (
          result.content ||
          result.reasoningContent ||
          result.images?.length ||
          result.audios?.length ||
          result.videos?.length ||
          result.audioData
        )
          this.record.outputObserved = true;
        if (
          result.images?.length ||
          result.videos?.length ||
          result.audios?.length ||
          result.audioData ||
          result.audio
        ) {
          const seconds =
            result.audios?.flatMap(({ duration }) =>
              numeric(duration) === null ? [] : [duration!]
            ) ?? [];
          attempt.media = {
            images: result.images?.length,
            videos: result.videos?.length,
            audios:
              result.audios?.length ??
              (result.audioData || result.audio ? 1 : undefined),
            audioSeconds: seconds.length
              ? seconds.reduce((a, b) => a + b, 0)
              : undefined,
          };
        }
      }
      attempt.usage = projectCallUsage(stagedUsage);
      if (result && "content" in result && result.estimatedUsage) {
        const { promptTokens, completionTokens, totalTokens } =
          result.estimatedUsage;
        if (
          [promptTokens, completionTokens, totalTokens].every(
            (value) => numeric(value) !== null
          )
        )
          attempt.usage.estimated = {
            input: promptTokens,
            output: completionTokens,
            total: totalTokens,
          };
      }
    };
    const mediaTask = (id?: string) => {
      if (active()) attempt.upstreamTaskId ??= upstreamId(id);
    };
    this.stopAttempt = stop;
    this.attemptSignal = signal;
    try {
      const result = await execute({
        observer,
        output,
        mediaTask,
        timing: {
          start: (request) => {
            started = performance.now();
            attempt.startedAt = Date.now();
            if (attempt.speed && this.speedOrigin !== undefined) {
              attempt.speed.offsetMs = started - this.speedOrigin;
              attempt.speed.reasoningEffort = callLogLabel(
                request.reasoningEffort,
                32
              );
              attempt.speed.mayHideReasoning ||=
                request.thinkingEnabled === true ||
                (request.thinkingBudget ?? 0) > 0 ||
                Boolean(
                  request.reasoningEffort && request.reasoningEffort !== "none"
                );
            }
          },
          end: () => {
            ended ??= performance.now();
          },
        },
      });
      stop(undefined, result);
      return result;
    } catch (error) {
      stop(errorDetails(error, signal));
      throw error;
    }
  }

  private persistPrevious(previous: CallAttempt) {
    if (previous.attemptIndex <= this.persisted) return;
    this.persisted = previous.attemptIndex;
    this.port.save(this.summary(previous), { ...previous });
  }

  private summary(last?: CallAttempt): CallRecord {
    const rows = this.attempts.flatMap((attempt) =>
      attempt.usage ? [attempt.usage] : []
    );
    const usage: CallUsage = projectCallUsage();
    for (const key of usageKeys) {
      const values = rows.flatMap((row) =>
        row[key] === null ? [] : [row[key]]
      );
      usage[key] = values.length ? values.reduce((a, b) => a + b, 0) : null;
    }
    if (rows.length && rows.every((row) => row.status === "reported"))
      usage.status = "reported";
    else if (rows.some((row) => row.status !== "missing"))
      usage.status = "partial";
    return {
      ...this.record,
      attemptCount: this.attempts.length,
      lastTarget: last?.target,
      usage,
    };
  }

  finish(signal: AbortSignal | undefined, result?: Result, error?: unknown) {
    if (this.settled) return;
    const failure =
      result === undefined ? errorDetails(error, signal) : undefined;
    this.stopAttempt?.(failure, result);
    this.settled = true;
    const last = this.attempts[this.attempts.length - 1];
    const now = Date.now();
    this.port.save(
      {
        ...this.summary(last),
        status: failure?.status ?? "succeeded",
        errorCode: failure?.code,
        finishedAt: now,
        durationMs: performance.now() - this.started,
        finishReason:
          result && "content" in result
            ? callLogLabel(result.finishReason)
            : undefined,
        resultUsage: result !== undefined ? last?.usage : undefined,
      },
      last
    );
  }
}

export async function observeCall<T extends Result>(
  port: CallLogPort | undefined,
  input: Pick<CallRecord, "requested" | "operation" | "configurationRevision">,
  request: {
    requestId?: string;
    signal?: AbortSignal;
    inspectorContext?: LlmRequestOptions["inspectorContext"];
  },
  context: CallContext | undefined,
  diagnostic: boolean,
  execute: (observation?: CallObservation) => Promise<T>
): Promise<T> {
  let observation: CallObservation | undefined;
  if (port) {
    const legacy = request.inspectorContext;
    const record: CallRecord = {
      ...input,
      id: 0,
      callId: crypto.randomUUID(),
      requestId: callLogLabel(request.requestId),
      startedAt: Date.now(),
      context: {
        ...callTaskContext({
          toolId: legacy?.toolName,
          sessionId: legacy?.sessionId,
          ...context,
          purpose: context?.purpose ?? legacy?.purpose ?? input.operation,
        }),
        taskId: callLogLabel(context?.taskId),
        parentCallId: callLogLabel(context?.parentCallId),
        sourceKind:
          diagnostic || context?.sourceKind === "diagnostic"
            ? "diagnostic"
            : "business",
      },
      status: "running",
      attemptCount: 0,
      outputObserved: false,
    };
    try {
      if (port.start(record))
        observation = new CallObservation(
          port,
          record,
          context?.speedTask?.origin
        );
    } catch {
      // Statistics cannot prevent a provider request.
    }
  }
  try {
    const result = await execute(observation);
    observation?.finish(request.signal, result);
    return result;
  } catch (error) {
    observation?.finish(request.signal, undefined, error);
    throw error;
  }
}

export function observeModelAttempt<T extends LlmResponse>(
  observation: CallObservation | undefined,
  target: CallTarget,
  request: LlmRequestOptions | MediaGenerationOptions,
  execute: (
    request: LlmRequestOptions | MediaGenerationOptions,
    timing?: AttemptTiming
  ) => Promise<T>
): Promise<T> {
  if (!observation) return execute(request);
  return observation.attempt(
    target,
    request.requestId,
    request.signal,
    ({ observer, output, mediaTask, timing }) =>
      execute(
        {
          ...request,
          transportObserver: combineTransportObservers(
            observer,
            request.transportObserver
          ),
          onStream:
            request.onStream &&
            ((chunk: string) => {
              if (chunk && request.stream !== false) output();
              request.onStream!(chunk);
            }),
          onReasoningStream:
            request.onReasoningStream &&
            ((chunk: string) => {
              if (chunk && request.stream !== false) output("reasoning");
              request.onReasoningStream!(chunk);
            }),
          onMediaProgress: (progress) => {
            mediaTask(progress.providerTaskId);
            request.onMediaProgress?.(progress);
          },
          onPartialImage:
            request.onPartialImage &&
            ((image: string, index: number) => {
              if (image) output();
              request.onPartialImage!(image, index);
            }),
        },
        timing
      )
  );
}
