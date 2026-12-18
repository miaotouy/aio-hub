// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { MediaAssetImportError } from "../shared/runtime/media-generation";
import { callTaskContext, type CallContext } from "../shared/runtime/call-logs";
import { RepositoryOwnerScope } from "../shared/runtime/repository-owner";
import type { createMediaAssetImporter } from "./media-generation";
import type { ChannelTaskRecords } from "./channel-task-records";
import { ChannelPreviewAssets } from "./channel-preview-assets";
import { ChannelInputAssets } from "./channel-input-assets";
import { ChannelOutputAssets } from "./channel-output-assets";
import { CHANNEL_OUTPUT_MAX_BYTES } from "./channel-output-protocol";
import { ModelPreferencesError } from "../llm-apis/execution/modelPreferences";
import { validateMediaTaskInput } from "../llm-apis/adapters/media-input";
import { getEmbeddingInput } from "../llm-apis/embedding-input";
import { getDecisionInput } from "../llm-apis/decision-input";
import { getTranscriptionInput } from "../llm-apis/transcription-input";
import { getRerankInput } from "../llm-apis/adapters/rerank-executor";
import { appendResponseFrame } from "./channel-response-frames";
import { ChannelDiagnosticJournal } from "./channel-diagnostics";
import { MediaTaskQueue } from "./media-task-queue";
import { hashApiKey, isApiKeyHash } from "../utils/llm-secret/apiKeyHash";
import { createHash, randomUUID } from "node:crypto";
import type { ChannelExecution } from "@aiohub/llm-core";
import type {
  ModelScopeOptions,
  ChannelModelServices,
} from "../llm-apis/execution/modelServices";
import { isAbortError, isTimeoutError } from "../llm-apis/errors";
import {
  describeLlmError,
  redactLlmErrorMessage,
} from "../llm-apis/error-diagnostics";
import { waitForOwnerOperation } from "../utils/waitForOwnerOperation";
import type {
  ChannelTaskChatOptions,
  ChannelTaskEvent,
  ChannelTaskEventPayload,
  ChannelTaskFailure,
  ChannelTaskInfo,
  ChannelTaskMetadata,
  ChannelTaskRead,
  ChannelTaskRef,
  ChannelTaskSnapshot,
  ChannelTaskSubmit,
} from "./channel-task-protocol";

type Scope = Awaited<ReturnType<ChannelModelServices["createScope"]>>;
type Ports = Pick<ChannelModelServices, "createScope"> & {
  records?: ChannelTaskRecords;
  loadMediaConcurrency?: () => Promise<unknown>;
  importGeneratedMedia?: ReturnType<typeof createMediaAssetImporter>;
  createProbeScope?(
    id: string,
    options: Parameters<ChannelModelServices["createScope"]>[0]
  ): ReturnType<ChannelModelServices["createScope"]>;
};
type Limits = {
  maxTasks: number;
  maxRetainedIds: number;
  maxActive: number;
  maxEvents: number;
  eventBytes: number;
  snapshotBytes: number;
  resultBytes: number;
  requestBytes: number;
  retentionMs: number;
  admissionWindowMs: number;
  inputBytes: number;
  inputTotalBytes: number;
  outputBytes: number;
  outputTotalBytes: number;
  previewBytes: number;
  previewTotalBytes: number;
};
const defaults: Limits = {
  maxTasks: 32,
  maxRetainedIds: 4096,
  maxActive: 8,
  maxEvents: 256,
  eventBytes: 512 * 1024,
  snapshotBytes: 1024 * 1024,
  resultBytes: 4 * 1024 * 1024,
  requestBytes: 1024 * 1024,
  retentionMs: 10 * 60_000,
  admissionWindowMs: 60_000,
  inputBytes: CHANNEL_OUTPUT_MAX_BYTES,
  inputTotalBytes: 256 * 1024 * 1024,
  outputBytes: CHANNEL_OUTPUT_MAX_BYTES,
  outputTotalBytes: 256 * 1024 * 1024,
  previewBytes: 16 * 1024 * 1024,
  previewTotalBytes: 64 * 1024 * 1024,
};
export class ChannelTaskError extends Error {
  readonly retryable = false;
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
const invalid = () =>
  new ChannelTaskError("INVALID_REQUEST", "渠道任务请求格式无效");
const active = (task: Task) =>
  ["preparing", "running"].includes(task.metadata.status);
const bytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");
/** Canonical JSON also rejects callbacks, binary values and host objects at the RPC boundary. */
function canonical(value: unknown, depth = 0): string {
  if (depth > 64) throw invalid();
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value))
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((item) => canonical(item, depth + 1)).join(",")}]`;
  if (
    value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  )
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key], depth + 1)}`
      )
      .join(",")}}`;
  throw invalid();
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid();
  return value as Record<string, unknown>;
}
function identity(value: unknown): ChannelTaskRef {
  const input = record(value);
  if (
    typeof input.ownerId !== "string" ||
    typeof input.requestId !== "string" ||
    !/^\d{13}:[a-zA-Z0-9_-]{16,96}$/.test(input.requestId)
  )
    throw invalid();
  return { ownerId: input.ownerId, requestId: input.requestId };
}
function submitInput(
  value: unknown,
  limit: number
): { input: ChannelTaskSubmit; fingerprint: string; requestBytes: number } {
  const json = canonical(value);
  const requestBytes = Buffer.byteLength(json, "utf8");
  if (requestBytes > limit)
    throw new ChannelTaskError(
      "TASK_REQUEST_TOO_LARGE",
      "请求内容过大，请减少输入内容"
    );
  const input = JSON.parse(json) as ChannelTaskSubmit;
  identity(input);
  if (
    input.inputId !== undefined &&
    (typeof input.inputId !== "string" ||
      !/^[a-zA-Z0-9-]{36}$/.test(input.inputId))
  )
    throw invalid();
  if (
    (input.captureDiagnostics !== undefined &&
      typeof input.captureDiagnostics !== "boolean") ||
    (input.probeId !== undefined &&
      (typeof input.probeId !== "string" ||
        !/^[a-zA-Z0-9-]{36}$/.test(input.probeId))) ||
    (input.keyId !== undefined &&
      (typeof input.keyId !== "string" || !isApiKeyHash(input.keyId)))
  )
    throw invalid();
  const request = record(input.request),
    options = record(request.options),
    scope = record(input.scope);
  if (
    !["chat", "embedding", "models"].includes(String(request.kind)) ||
    (request.kind !== "models" &&
      (typeof options.modelId !== "string" ||
        !options.modelId ||
        options.modelId.length > 512)) ||
    typeof (request.kind === "chat" ? options.profileId : request.profileId) !==
      "string" ||
    !(request.kind === "chat" ? options.profileId : request.profileId) ||
    (options.timeout !== undefined &&
      (typeof options.timeout !== "number" ||
        !Number.isFinite(options.timeout) ||
        options.timeout <= 0 ||
        options.timeout > 3_600_000))
  )
    throw invalid();
  if (
    request.kind === "models" &&
    Object.keys(options).some((key) => !["requestId", "timeout"].includes(key))
  )
    throw invalid();
  if (input.mediaOutput !== undefined) {
    const media = record(input.mediaOutput);
    if (
      request.kind !== "chat" ||
      input.probeId ||
      typeof media.taskId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(media.taskId) ||
      !["image", "video", "speech", "music"].includes(String(media.type)) ||
      (media.downloadTimeout !== undefined &&
        typeof media.downloadTimeout !== "number")
    )
      throw invalid();
    if (media.tags !== undefined) {
      const tags = record(media.tags);
      if (
        typeof tags.includePromptComment !== "boolean" ||
        typeof tags.includeModelInfo !== "boolean" ||
        (tags.author !== undefined &&
          (typeof tags.author !== "string" || tags.author.length > 512))
      )
        throw invalid();
    }
  }
  const profileId =
    request.kind === "chat" ? options.profileId : request.profileId;
  if ((profileId as string).length > 256) throw invalid();
  if (
    [
      "apiKey",
      "signal",
      "onStream",
      "onReasoningStream",
      "onResponseChunk",
      "onPartialImage",
      "onMediaProgress",
      "beforeModelRequest",
      "transportObserver",
      "requestCapture",
    ].some((key) => key in options) ||
    "signal" in scope ||
    "beforeModelRequest" in scope ||
    "onChannelExecution" in scope ||
    "proxy" in scope ||
    "vcpWsUrl" in scope
  )
    throw invalid();
  const headers = record(scope.headers);
  if (
    [
      "appName",
      "appVersion",
      "userAgent",
      "secChUa",
      "secChUaPlatform",
      "acceptLanguage",
    ].some((key) => typeof headers[key] !== "string")
  )
    throw invalid();
  if (request.kind === "chat" && "attachments" in options) throw invalid();
  if (request.kind === "chat" && options.embeddingInput !== undefined) {
    try {
      getEmbeddingInput(
        options as unknown as import("../llm-apis/types").LlmRequestOptions
      );
      if (
        [
          "decisionInput",
          "transcriptionInput",
          "rerankQuery",
          "rerankDocuments",
          "rerankTopN",
        ].some((key) => options[key] !== undefined)
      )
        throw invalid();
    } catch {
      throw invalid();
    }
  }
  if (request.kind === "chat") {
    try {
      validateMediaTaskInput(options);
    } catch {
      throw invalid();
    }
  }
  if (
    request.kind === "chat" &&
    ["rerankQuery", "rerankDocuments", "rerankTopN"].some(
      (key) => key in options
    )
  ) {
    try {
      getRerankInput(
        options as unknown as import("../llm-apis/types").LlmRequestOptions
      );
    } catch {
      throw invalid();
    }
  }
  if (request.kind === "chat" && options.decisionInput !== undefined) {
    try {
      getDecisionInput(
        options as unknown as import("../llm-apis/types").LlmRequestOptions
      );
      if (
        options.rerankQuery !== undefined ||
        options.transcriptionInput !== undefined
      )
        throw invalid();
    } catch {
      throw invalid();
    }
  }
  if (request.kind === "chat" && options.transcriptionInput !== undefined) {
    try {
      const { audio } = getTranscriptionInput(
        options as unknown as import("../llm-apis/types").LlmRequestOptions
      );
      if (audio.kind === "bytes" || options.rerankQuery !== undefined)
        throw invalid();
    } catch {
      throw invalid();
    }
  }
  if (
    request.kind === "embedding" &&
    !(
      typeof options.input === "string" ||
      (Array.isArray(options.input) &&
        options.input.length > 0 &&
        options.input.every((item) => typeof item === "string"))
    )
  )
    throw invalid();
  return {
    input,
    fingerprint: createHash("sha256").update(json).digest("hex"),
    requestBytes,
  };
}
type Task = {
  metadata: ChannelTaskMetadata;
  fingerprint: string;
  media: boolean;
  abort: AbortController;
  sequence: number;
  resetBefore: number;
  events: Array<{ event: ChannelTaskEvent; bytes: number }>;
  eventBytes: number;
  snapshot: ChannelTaskSnapshot;
  snapshotBytes: number;
  diagnostics?: ChannelDiagnosticJournal;
  execution?: ChannelExecution;
  result?: ChannelTaskRead["result"];
  error?: ChannelTaskFailure;
  expiresAt?: number;
  done?: Promise<void>;
  admitted?: Promise<void>;
  onMediaProgress?: (
    progress: import("../llm-apis/types").MediaProgressUpdate
  ) => void;
  recordWarning?: ChannelTaskRead["recordWarning"];
};

/** Application-owned requests. RPC reads never wait on a model, window or event subscriber. */
export class ChannelTaskRuntime {
  readonly ownerId = randomUUID();
  private tasks = new Map<string, Task>();
  private pending = new Set<Promise<void>>();
  private ordinaryActive = 0;
  private mediaRequestBytes = 0;
  private mediaQueue: MediaTaskQueue;
  private archive = new RepositoryOwnerScope(
    () => this.pending.size > 0,
    "REPOSITORY_CHANNELS_ACTIVE",
    "请先完成或停止渠道任务，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean): Promise<T> {
    const scope = async () => {
      try {
        return await action();
      } finally {
        if (restoring) {
          this.tasks.clear();
          this.inputs.clear();
          this.outputs.clear();
          this.previews.clear();
        }
      }
    };
    return this.ports.records
      ? this.ports.records.archiveScope(scope, restoring)
      : scope();
  }
  validateArchive(paths?: readonly string[]) {
    return this.ports.records?.validateArchive(paths) ?? Promise.resolve();
  }
  private stopping?: Promise<void>;
  private closing = false;
  private limits: Limits;
  private outputs: ChannelOutputAssets;
  private previews: ChannelPreviewAssets;
  private inputs: ChannelInputAssets;
  constructor(
    private ports: Ports,
    limits: Partial<Limits> = {},
    private now = Date.now
  ) {
    this.limits = { ...defaults, ...limits };
    this.mediaQueue = new MediaTaskQueue(ports.loadMediaConcurrency);
    this.previews = new ChannelPreviewAssets(
      this.limits.previewBytes,
      this.limits.previewTotalBytes,
      now
    );
    this.inputs = new ChannelInputAssets(
      this.limits.inputBytes,
      this.limits.inputTotalBytes,
      this.limits.maxActive,
      now
    );
    this.outputs = new ChannelOutputAssets(
      this.limits.outputBytes,
      this.limits.outputTotalBytes
    );
  }
  private recordFailure() {
    return new ChannelTaskError(
      "TASK_RECORD_STORAGE_FAILED",
      "请求记录无法读取或保存，请检查应用数据目录中的任务记录文件与权限后重试或重启应用"
    );
  }
  async ready(): Promise<void> {
    try {
      await this.ports.records?.ready();
    } catch {
      throw this.recordFailure();
    }
  }
  private record(metadata: ChannelTaskMetadata): Promise<void> {
    return (this.ports.records?.put(metadata) ?? Promise.resolve()).catch(
      () => {
        throw this.recordFailure();
      }
    );
  }
  async admit(value: unknown): Promise<ChannelTaskMetadata> {
    this.archive.assertAvailable();
    await this.ready();
    const metadata = this.submit(value);
    await this.tasks.get(metadata.requestId)?.admitted;
    return metadata;
  }
  /** Agent-owned invocation, using the same task, channel routing and importer as the workbench. */
  async runMedia(
    options: ChannelTaskChatOptions,
    output: NonNullable<ChannelTaskSubmit["mediaOutput"]>,
    scope: ChannelTaskSubmit["scope"],
    signal: AbortSignal,
    onMediaProgress: NonNullable<Task["onMediaProgress"]>,
    beforeModelRequest?: ModelScopeOptions["beforeModelRequest"]
  ) {
    await this.ready();
    signal.throwIfAborted();
    const ref = this.submitWithinLimit(
      {
        ownerId: this.ownerId,
        requestId: `${this.now()}:${randomUUID()}`,
        request: { kind: "chat", options },
        mediaOutput: output,
        scope,
      },
      // Reference assets are already resolved inside the Worker, outside the RPC envelope.
      options.inputAttachments?.length
        ? this.limits.inputBytes
        : this.limits.requestBytes,
      onMediaProgress,
      beforeModelRequest
    );
    const task = this.tasks.get(ref.requestId)!;
    const abort = () => task.abort.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      await task.done;
      signal.throwIfAborted();
      if (
        task.metadata.status === "succeeded" &&
        task.result &&
        "content" in task.result &&
        task.result.generatedAssets
      )
        return task.result.generatedAssets;
      throw new ChannelTaskError(
        task.error?.code ?? "MEDIA_GENERATION_FAILED",
        task.error?.message ?? "媒体生成未完成"
      );
    } finally {
      signal.removeEventListener("abort", abort);
      // The parent tool owns the durable result; keep the channel journal only if release fails.
      await this.releasePersisted(ref).catch(() => {});
    }
  }
  private archived(value: unknown) {
    const ref = identity(value);
    this.prune();
    if (ref.ownerId === this.ownerId && this.tasks.has(ref.requestId))
      return undefined;
    const metadata = this.ports.records?.get(ref);
    return metadata && this.archivedMetadata(metadata);
  }
  private archivedMetadata(metadata: ChannelTaskMetadata): ChannelTaskMetadata {
    // A failed terminal write can outlive the live cache in this same generation.
    // Once the owner has no task, a stale running journal cannot promise ongoing execution.
    return ["preparing", "running"].includes(metadata.status)
      ? {
          ...metadata,
          status: "interrupted",
          finishedAt: Math.max(this.now(), metadata.createdAt),
        }
      : metadata;
  }
  info(): ChannelTaskInfo {
    return {
      ownerId: this.ownerId,
      serverTime: this.now(),
      admissionWindowMs: this.limits.admissionWindowMs,
      retentionMs: this.limits.retentionMs,
      maxTasks: this.limits.maxTasks,
      maxRetainedIds: this.limits.maxRetainedIds,
      maxActive: this.limits.maxActive,
    };
  }
  private assertOwner(input: ChannelTaskRef) {
    if (input.ownerId !== this.ownerId)
      throw new ChannelTaskError(
        "TASK_OWNER_CHANGED",
        "后台已重启，原请求的执行结果待确认，请勿自动重发"
      );
  }
  private prune() {
    this.inputs.prune();
    for (const [id, task] of this.tasks)
      if (
        !active(task) &&
        task.expiresAt !== undefined &&
        task.expiresAt <= this.now()
      ) {
        this.outputs.release(id);
        this.previews.release(id);
        this.tasks.delete(id);
      }
  }
  private task(value: unknown) {
    const ref = identity(value);
    this.assertOwner(ref);
    this.prune();
    const task = this.tasks.get(ref.requestId);
    if (!task)
      throw new ChannelTaskError("TASK_NOT_FOUND", "请求记录已过期或不存在");
    return task;
  }
  submit(value: unknown): ChannelTaskMetadata {
    return this.submitWithinLimit(value, this.limits.requestBytes);
  }
  private submitWithinLimit(
    value: unknown,
    limit: number,
    onMediaProgress?: Task["onMediaProgress"],
    beforeModelRequest?: ModelScopeOptions["beforeModelRequest"]
  ): ChannelTaskMetadata {
    this.archive.assertAvailable();
    if (this.closing)
      throw new ChannelTaskError(
        "RUNTIME_STOPPED",
        "后台服务正在退出，请稍后重试"
      );
    const { input, fingerprint, requestBytes } = submitInput(value, limit);
    const media = input.mediaOutput !== undefined;
    this.assertOwner(input);
    if (input.mediaOutput && !this.ports.importGeneratedMedia)
      throw new ChannelTaskError(
        "MEDIA_LIBRARY_UNAVAILABLE",
        "后台资产库不可用，请重启应用后重试"
      );
    this.prune();
    const known = this.tasks.get(input.requestId);
    if (known) {
      if (known.fingerprint !== fingerprint)
        throw new ChannelTaskError(
          "TASK_SUBMISSION_CONFLICT",
          "重复提交的请求内容已变化，请使用新的请求标识"
        );
      return structuredClone(known.metadata);
    }
    const submittedAt = Number(input.requestId.split(":")[0]);
    if (
      submittedAt < this.now() - this.limits.admissionWindowMs ||
      submittedAt > this.now() + 5000
    )
      throw new ChannelTaskError(
        "TASK_SUBMISSION_EXPIRED",
        "请求提交时间已过期，请确认执行记录后重新操作"
      );
    const retained = [...this.tasks.values()].filter(
      (task) => task.metadata.status !== "released"
    );
    // Media may wait for a slot; reserve space for ordinary channel requests.
    const maxMediaTasks = Math.max(
      1,
      this.limits.maxTasks - this.limits.maxActive
    );
    if (
      this.tasks.size >= this.limits.maxRetainedIds ||
      retained.length >= this.limits.maxTasks ||
      (media
        ? retained.filter((task) => task.media).length >= maxMediaTasks
        : this.ordinaryActive >= this.limits.maxActive)
    )
      throw new ChannelTaskError(
        "TASK_CAPACITY_REACHED",
        "后台请求数量已达上限，请稍后重试或释放已完成记录"
      );
    let executionInput = input;
    let executionBytes = requestBytes;
    const checkMediaCapacity = (stagedBytes = 0) => {
      executionBytes = requestBytes + stagedBytes;
      if (this.mediaRequestBytes + executionBytes > this.limits.inputTotalBytes)
        throw new ChannelTaskError(
          "TASK_CAPACITY_REACHED",
          "媒体任务的附件或上下文已达容量上限，请等待现有任务完成后重试"
        );
    };
    if (input.inputId) {
      if (
        input.request.kind !== "chat" ||
        Object.keys(input.request.options).some(
          (key) => !["profileId", "modelId"].includes(key)
        )
      )
        throw invalid();
      const options = this.inputs.take(
        input,
        input.inputId,
        media ? checkMediaCapacity : undefined
      );
      executionInput = submitInput(
        { ...input, inputId: undefined, request: { kind: "chat", options } },
        this.limits.inputBytes
      ).input;
      if (
        executionInput.request.kind !== "chat" ||
        executionInput.request.options.profileId !==
          input.request.options.profileId ||
        executionInput.request.options.modelId !== input.request.options.modelId
      )
        throw invalid();
    } else if (media) checkMediaCapacity();
    const metadata: ChannelTaskMetadata = {
      ownerId: this.ownerId,
      requestId: input.requestId,
      kind: input.request.kind,
      profileId:
        input.request.kind === "chat"
          ? input.request.options.profileId
          : input.request.profileId,
      modelId:
        input.request.kind === "models" ? "" : input.request.options.modelId,
      createdAt: this.now(),
      status: "preparing",
    };
    const task: Task = {
      metadata,
      fingerprint,
      media,
      onMediaProgress,
      abort: new AbortController(),
      sequence: 0,
      resetBefore: 0,
      events: [],
      eventBytes: 0,
      snapshot: { content: "", reasoningContent: "" },
      snapshotBytes: bytes({
        content: "",
        reasoningContent: "",
        partialImage: null,
        mediaProgress: null,
        responseFrames: [],
      }),
    };
    this.tasks.set(input.requestId, task);
    if (this.ports.records) task.admitted = this.record(metadata);
    if (media) this.mediaRequestBytes += executionBytes;
    else this.ordinaryActive++;
    task.done = this.execute(task, executionInput, beforeModelRequest);
    this.pending.add(task.done);
    const settled = () => {
      this.pending.delete(task.done!);
      if (media) this.mediaRequestBytes -= executionBytes;
      else this.ordinaryActive--;
    };
    void task.done.then(settled, settled);
    return structuredClone(metadata);
  }
  private event(task: Task, payload: ChannelTaskEventPayload) {
    if (!active(task) || task.abort.signal.aborted) return false;
    const snapshot = { ...task.snapshot };
    let snapshotBytes = task.snapshotBytes;
    if (payload.type === "content") {
      snapshot.content += payload.value;
      snapshotBytes += bytes(payload.value) - 2;
    }
    if (payload.type === "reasoning") {
      snapshot.reasoningContent += payload.value;
      snapshotBytes += bytes(payload.value) - 2;
    }
    if (payload.type === "response-chunk") {
      const previous = snapshot.responseFrames ?? [];
      const frames = appendResponseFrame(
        previous,
        payload.value,
        task.sequence + 1
      );
      const old = previous[previous.length - 1],
        current = frames[frames.length - 1];
      const meta = (frame: typeof current) => ({
        ...frame,
        chunk: { ...frame.chunk, content: "", reasoningContent: "" },
      });
      const same = old?.firstSequence === current.firstSequence;
      snapshotBytes +=
        bytes(meta(current)) -
        (same ? bytes(meta(old)) : -1) +
        bytes(payload.value.content ?? "") -
        2 +
        bytes(payload.value.reasoningContent ?? "") -
        2;
      snapshot.responseFrames = frames;
    }
    if (payload.type === "partial-image") {
      snapshotBytes +=
        bytes(payload.value) - bytes(snapshot.partialImage ?? null);
      snapshot.partialImage = structuredClone(payload.value);
    }
    if (payload.type === "media-progress") {
      try {
        task.onMediaProgress?.(payload.value);
      } catch {
        /* progress is observational */
      }
      snapshotBytes +=
        bytes(payload.value) - bytes(snapshot.mediaProgress ?? null);
      snapshot.mediaProgress = structuredClone(payload.value);
    }
    // Count each text chunk once; serializing the accumulated transcript per token is quadratic.
    if (
      snapshotBytes > this.limits.snapshotBytes ||
      bytes(payload) > this.limits.eventBytes
    ) {
      if (payload.type === "partial-image") return false;
      task.abort.abort(
        new ChannelTaskError(
          "TASK_OUTPUT_TOO_LARGE",
          "响应内容超过后台缓冲上限，请缩小生成范围"
        )
      );
      return false;
    }
    task.snapshot = snapshot;
    task.snapshotBytes = snapshotBytes;
    const event = structuredClone({
      ...payload,
      sequence: ++task.sequence,
      at: this.now(),
    });
    const eventSize = bytes(event);
    if (payload.type === "partial-image") {
      task.events = task.events.filter((item) => {
        if (item.event.type !== "partial-image") return true;
        task.resetBefore = Math.max(task.resetBefore, item.event.sequence);
        task.eventBytes -= item.bytes;
        return false;
      });
    }
    task.events.push({ event, bytes: eventSize });
    task.eventBytes += eventSize;
    while (
      task.events.length > this.limits.maxEvents ||
      task.eventBytes > this.limits.eventBytes
    )
      task.eventBytes -= task.events.shift()!.bytes;
    return true;
  }
  private async execute(
    task: Task,
    input: ChannelTaskSubmit,
    beforeModelRequest?: ModelScopeOptions["beforeModelRequest"]
  ) {
    const { signal } = task.abort;
    const startTimer = () =>
      setTimeout(
        () =>
          task.abort.abort(new DOMException("后台请求超时", "TimeoutError")),
        input.request.options.timeout ?? 60_000
      );
    let timer = task.media ? undefined : startTimer();
    let streamedRequestId: string | undefined;
    let releaseMediaSlot: (() => void) | undefined;
    let mediaTiming: { queueMs: number; startedAt: number } | undefined;
    let scope: Scope | undefined;
    let requestSecrets: string[] = [];
    let executionError: unknown;
    let operation: Promise<NonNullable<ChannelTaskRead["result"]>> | undefined;
    let status: "succeeded" | "cancelled" | "failed" = "succeeded";
    try {
      if (task.admitted) await task.admitted;
      signal.throwIfAborted();
      if (task.media) {
        this.event(task, {
          type: "media-progress",
          value: { status: "queued", progress: 0, statusText: "等待生成…" },
        });
        const queuedAt = this.now();
        releaseMediaSlot = await this.mediaQueue.acquire(signal);
        const startedAt = this.now();
        mediaTiming = { queueMs: Math.max(0, startedAt - queuedAt), startedAt };
        signal.throwIfAborted();
        timer = startTimer();
        this.event(task, {
          type: "media-progress",
          value: {
            status: "generating",
            progress: 30,
            statusText: "正在生成…",
          },
        });
      }
      const scopeOptions: ModelScopeOptions = {
        ...input.scope,
        beforeModelRequest,
        onEmbeddingCapture: (route) => task.diagnostics?.capture(route),
        signal,
        onChannelExecution: (execution) => {
          task.execution = structuredClone(execution);
          task.execution.configurationRevision ??=
            task.metadata.configurationRevision;
          this.sanitizeExecution(task.execution);
        },
      };
      if (input.probeId && !this.ports.createProbeScope)
        throw new ChannelTaskError(
          "MODEL_SERVICE_UNAVAILABLE",
          "后台检查能力尚未连接，请重启应用"
        );
      const preparing = input.probeId
        ? this.ports.createProbeScope!(input.probeId, scopeOptions)
        : this.ports.createScope(scopeOptions);
      // A cancellation can win after createScope resolves but before the waiter observes its value.
      void preparing.then(
        (value) => {
          if (signal.aborted) void value.dispose().catch(() => {});
        },
        () => {}
      );
      scope = await waitForOwnerOperation(() => preparing, signal);
      signal.throwIfAborted();
      task.metadata.configurationRevision = scope.revision;
      const profiles = scope.getProfiles();
      requestSecrets = profiles.flatMap((value) => [
        ...value.apiKeys,
        ...Object.entries(value.customHeaders ?? {})
          .filter(([name]) =>
            /authorization|key|token|secret|cookie|password|credential|signature/i.test(
              name
            )
          )
          .map(([, content]) => content),
      ]);
      for (const profile of profiles) {
        try {
          const url = new URL(profile.baseUrl);
          requestSecrets.push(url.username, url.password);
          for (const [name, value] of url.searchParams)
            if (/key|token|secret|password|credential|signature/i.test(name))
              requestSecrets.push(value);
        } catch {
          // Invalid addresses are reported by the model service.
        }
      }
      const profile = profiles.find(
        (item) => item.id === task.metadata.profileId
      );
      const allowDisabled =
        input.request.kind === "chat" &&
        input.request.options.allowDisabledProfile === true;
      if (
        !profile ||
        (input.request.kind === "models" && profile.type === "virtual") ||
        (input.request.kind !== "models" &&
          !profile.models.some((model) => model.id === task.metadata.modelId) &&
          (input.request.kind !== "embedding" || profile.type === "virtual")) ||
        (!profile.enabled && !allowDisabled && !input.probeId)
      )
        throw new ChannelTaskError(
          "CHANNEL_BINDING_INVALID",
          "渠道或模型绑定已失效，请重新选择可用模型"
        );
      let explicitKey: string | undefined;
      if (input.keyId) {
        const matching = profile.apiKeys.filter(
          (key) => hashApiKey(key) === input.keyId
        );
        if (
          input.request.kind !== "chat" ||
          profile.type === "virtual" ||
          matching.length !== 1
        )
          throw new ChannelTaskError(
            "TASK_KEY_REFERENCE_INVALID",
            "所选 Key 已变化，请保存渠道配置后重新检查"
          );
        explicitKey = matching[0];
      }
      if (input.captureDiagnostics)
        task.diagnostics = new ChannelDiagnosticJournal(
          profiles.flatMap((value) => [
            ...value.apiKeys,
            ...Object.values(value.customHeaders ?? {}),
          ]),
          undefined,
          this.now
        );
      task.metadata.status = "running";
      if (this.ports.records) await this.record(task.metadata);
      signal.throwIfAborted();
      const callContext: CallContext = {
        ...callTaskContext(input.callContext),
        taskId:
          input.mediaOutput?.taskId ??
          (input.probeId
            ? (input.request.options.requestId ?? input.requestId)
            : input.requestId),
        sourceKind:
          input.probeId || input.request.kind === "models"
            ? "diagnostic"
            : "business",
      };
      if (callContext.sourceKind === "diagnostic") {
        callContext.toolId ??= "llm-settings";
        callContext.purpose ??=
          input.request.kind === "models" ? "model-list" : "probe";
      } else if (input.request.kind === "embedding")
        callContext.purpose ??= "embedding";
      operation = Promise.resolve().then<
        NonNullable<ChannelTaskRead["result"]>
      >(() =>
        input.request.kind === "models"
          ? scope!.sendModelList(
              input.request.profileId,
              {
                ...input.request.options,
                requestId: input.request.options.requestId ?? input.requestId,
                signal,
                requestCapture: task.diagnostics?.capture,
              },
              callContext
            )
          : input.request.kind === "chat"
            ? scope!.sendRequest(
                {
                  ...input.request.options,
                  requestId: input.request.options.requestId ?? input.requestId,
                  apiKey: explicitKey,
                  // Keep the preparation deadline until the actual chat request receives
                  // a successful response. Probes and media jobs retain their own budgets.
                  transportObserver:
                    !task.media &&
                    !input.probeId &&
                    input.request.options.stream
                      ? {
                          onRequest: ({ request, requestId }) => {
                            streamedRequestId = request.streaming
                              ? requestId
                              : undefined;
                          },
                          onResponseStart: ({ requestId, status }) => {
                            if (
                              requestId === streamedRequestId &&
                              status >= 200 &&
                              status < 300
                            )
                              clearTimeout(timer);
                          },
                        }
                      : undefined,
                  requestCapture: task.diagnostics?.capture,
                  signal,
                  onStream: (value) =>
                    this.event(task, { type: "content", value }),
                  onReasoningStream: (value) =>
                    this.event(task, { type: "reasoning", value }),
                  onResponseChunk: (value) =>
                    this.event(task, { type: "response-chunk", value }),
                  onPartialImage: (base64, index) => {
                    if (!active(task) || signal.aborted) return;
                    this.previews.project(
                      task.metadata.requestId,
                      base64,
                      index,
                      (value) =>
                        this.event(task, { type: "partial-image", value })
                    );
                  },
                  onMediaProgress: (value) =>
                    this.event(task, { type: "media-progress", value }),
                },
                callContext
              )
            : scope!.sendEmbedding(
                input.request.profileId,
                {
                  ...input.request.options,
                  requestId: input.request.options.requestId ?? input.requestId,
                  signal,
                },
                callContext
              )
      );
      void operation.catch((error) => {
        executionError = error;
      });
      let result = await waitForOwnerOperation<
        NonNullable<ChannelTaskRead["result"]>
      >(() => operation!, signal);
      signal.throwIfAborted();
      if (
        input.mediaOutput &&
        input.request.kind === "chat" &&
        "content" in result
      ) {
        // A provider timeout does not consume the separate download/import budget.
        clearTimeout(timer);
        this.event(task, {
          type: "media-progress",
          value: {
            status: "generating",
            progress: 90,
            statusText: "正在入库资产…",
          },
        });
        try {
          const generatedAssets = await this.ports.importGeneratedMedia!(
            input.mediaOutput,
            input.request.options,
            result,
            signal,
            scope.proxy
          );
          signal.throwIfAborted();
          result = {
            content: result.content,
            channelExecution: result.channelExecution,
            generatedAssets: mediaTiming
              ? {
                  ...generatedAssets,
                  timing: {
                    queueMs: mediaTiming.queueMs,
                    executionMs: Math.max(
                      0,
                      this.now() - mediaTiming.startedAt
                    ),
                  },
                }
              : generatedAssets,
          };
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof MediaAssetImportError) throw error;
          throw new MediaAssetImportError(
            error instanceof Error ? error.message : "生成资产入库失败"
          );
        }
      }
      const projected = this.outputs.project(task.metadata.requestId, result);
      const execution = projected.channelExecution ?? task.execution;
      if (execution) {
        projected.channelExecution = structuredClone(execution);
        projected.channelExecution.configurationRevision ??=
          task.metadata.configurationRevision;
        this.sanitizeExecution(projected.channelExecution);
      }
      let serialized: string;
      try {
        serialized = canonical(projected);
      } catch {
        throw new ChannelTaskError(
          "TASK_RESPONSE_UNSUPPORTED",
          "模型响应格式暂未接入后台传输，请调整输出设置"
        );
      }
      if (
        Buffer.byteLength(serialized, "utf8") > this.limits.resultBytes &&
        "content" in result &&
        (result.images?.length ||
          result.videos?.length ||
          result.audios?.length ||
          result.audio ||
          result.audioData)
      )
        serialized = canonical(
          this.outputs.envelope(task.metadata.requestId, serialized)
        );
      if (Buffer.byteLength(serialized, "utf8") > this.limits.resultBytes)
        throw new ChannelTaskError(
          "TASK_OUTPUT_TOO_LARGE",
          "响应内容超过后台缓冲上限，请缩小生成范围"
        );
      task.result = JSON.parse(serialized) as NonNullable<
        ChannelTaskRead["result"]
      >;
      task.result.channelExecution ??= task.execution;
      if (task.result.channelExecution)
        task.result.channelExecution.configurationRevision ??=
          task.metadata.configurationRevision;
      this.sanitizeExecution(task.result.channelExecution);
      if (bytes(task.result) > this.limits.resultBytes)
        throw new ChannelTaskError(
          "TASK_OUTPUT_TOO_LARGE",
          "响应内容超过后台缓冲上限，请缩小生成范围"
        );
    } catch (error) {
      this.outputs.release(task.metadata.requestId);
      delete task.result;
      const cause = signal.aborted ? signal.reason : error;
      status =
        signal.aborted &&
        isAbortError(cause, signal) &&
        !isTimeoutError(cause, signal) &&
        !(cause instanceof ChannelTaskError)
          ? "cancelled"
          : "failed";
      const errorFields: Partial<ChannelTaskFailure> = {};
      let detail: unknown = error;
      for (
        let depth = 0;
        depth < 8 && detail && typeof detail === "object";
        depth++
      ) {
        const current = detail as {
          code?: unknown;
          name?: unknown;
          status?: unknown;
          proxyGenerated?: unknown;
          reason?: unknown;
          profileId?: unknown;
          retryAt?: unknown;
          cause?: unknown;
        };
        if (
          !errorFields.name &&
          typeof current.name === "string" &&
          [
            "Error",
            "TypeError",
            "AbortError",
            "TimeoutError",
            "LlmApiError",
            "LlmProxyError",
            "ChannelExecutionError",
            "ChannelConfigurationError",
            "ApiKeyUnavailableError",
          ].includes(current.name)
        )
          errorFields.name = current.name;
        if (current.code === "UPSTREAM_INCOMPLETE" && !signal.aborted) {
          errorFields.code = "UPSTREAM_INCOMPLETE";
          errorFields.message = "上游响应未完成";
        }
        // Preserve actionable model-routing failures through execution wrappers.
        if (current.name === "UnresolvedModelRouteError")
          errorFields.name = current.name;
        if (
          errorFields.status === undefined &&
          typeof current.status === "number"
        )
          errorFields.status = current.status;
        if (current.proxyGenerated === true) errorFields.proxyGenerated = true;
        if (
          ["all-disabled", "all-enabled-circuit-broken"].includes(
            String(current.reason)
          )
        ) {
          errorFields.reason = current.reason as ChannelTaskFailure["reason"];
          if (typeof current.profileId === "string")
            errorFields.profileId = current.profileId;
          if (typeof current.retryAt === "number")
            errorFields.retryAt = current.retryAt;
        }
        detail = current.cause;
      }
      const knownFailure =
        cause instanceof ChannelTaskError ||
        cause instanceof ModelPreferencesError ||
        cause instanceof MediaAssetImportError
          ? cause
          : undefined;
      const diagnostic = describeLlmError(error);
      const timedOut = signal.aborted
        ? isTimeoutError(cause, signal)
        : diagnostic.code === "TIMEOUT";
      task.error = {
        ...errorFields,
        ...(cause instanceof MediaAssetImportError && cause.mediaAssetRetry
          ? { mediaAssetRetry: cause.mediaAssetRetry }
          : {}),
        code: knownFailure
          ? knownFailure.code
          : status === "cancelled"
            ? "TASK_CANCELLED"
            : timedOut
              ? "TASK_TIMEOUT"
              : (errorFields.code ?? "CHANNEL_REQUEST_FAILED"),
        message: knownFailure
          ? knownFailure.message
          : status === "cancelled"
            ? "请求已取消"
            : timedOut
              ? "模型请求超时，请稍后重试"
              : (errorFields.message ??
                redactLlmErrorMessage(diagnostic.summary, requestSecrets)),
        retryable: false,
      };
      executionError ??= error;
    } finally {
      clearTimeout(timer);
      try {
        await scope?.dispose();
      } catch {
        status = "failed";
        delete task.result;
        task.error = {
          code: "TASK_CLEANUP_FAILED",
          message: "后台请求资源回收失败，请重新启动应用",
          retryable: false,
        };
      }
      await operation?.catch(() => {});
      // Scope disposal drains the model middleware, including its cancellation attempt record.
      const execution =
        executionError &&
        typeof executionError === "object" &&
        "channelExecution" in executionError
          ? (executionError.channelExecution as ChannelExecution)
          : undefined;
      if (task.error && (task.execution || execution)) {
        task.error.channelExecution = structuredClone(
          task.execution ?? execution!
        );
        this.sanitizeExecution(task.error.channelExecution);
      }
      const finished: ChannelTaskMetadata = {
        ...task.metadata,
        status,
        finishedAt: Math.max(this.now(), task.metadata.createdAt),
      };
      if (this.ports.records) {
        try {
          await this.record(finished);
        } catch {
          task.recordWarning = {
            code: "TASK_RECORD_STORAGE_FAILED",
            message:
              "请求已结束，任务记录暂未保存，请保留当前结果并检查应用数据目录权限",
            retryable: false,
          };
        }
      }
      task.metadata = finished;
      task.expiresAt = Math.max(
        this.now() + this.limits.retentionMs,
        Number(input.requestId.split(":")[0]) +
          this.limits.admissionWindowMs +
          1
      );
      releaseMediaSlot?.();
    }
  }
  private sanitizeExecution(execution?: ChannelExecution) {
    for (const attempt of execution?.attempts ?? [])
      if (attempt.error) attempt.error = "上游请求失败";
  }
  read(value: unknown): ChannelTaskRead {
    const archived = this.archived(value);
    if (archived) {
      const cursor = record(value).cursor ?? 0;
      if (
        typeof cursor !== "number" ||
        !Number.isSafeInteger(cursor) ||
        cursor < 0
      )
        throw invalid();
      const errors = {
        interrupted: [
          "TASK_INTERRUPTED",
          "后台执行已中断，上游结果待确认，请先检查原请求后再手动提交",
        ],
        succeeded: [
          "TASK_RESULT_UNAVAILABLE",
          "请求已完成，结果缓存已释放，请检查原工具保存的内容",
        ],
        failed: [
          "TASK_PREVIOUSLY_FAILED",
          "该请求先前已失败，请检查渠道配置和执行结果后再手动提交",
        ],
        cancelled: ["TASK_CANCELLED", "请求已取消"],
      };
      const failure =
        errors[archived.status as keyof typeof errors] ?? errors.interrupted;
      return {
        task: archived,
        resetRequired: false,
        events: [],
        cursor,
        error: { code: failure[0], message: failure[1], retryable: false },
      };
    }
    const task = this.task(value),
      input = record(value);
    const cursor = input.cursor ?? 0;
    if (
      typeof cursor !== "number" ||
      !Number.isSafeInteger(cursor) ||
      cursor < 0 ||
      cursor > task.sequence
    )
      throw invalid();
    const resetRequired =
      cursor <
      Math.max(
        task.resetBefore,
        (task.events[0]?.event.sequence ?? task.sequence + 1) - 1
      );
    const events = resetRequired
      ? []
      : task.events
          .filter((item) => item.event.sequence > cursor)
          .map((item) => item.event);
    if (resetRequired)
      this.previews.lease(task.metadata.requestId, task.snapshot.partialImage);
    else
      for (const event of events)
        if (event.type === "partial-image")
          this.previews.lease(task.metadata.requestId, event.value);
    return structuredClone({
      task: task.metadata,
      execution: task.execution,
      diagnosticCursor: task.diagnostics?.cursor ?? 0,
      resetRequired,
      snapshot: resetRequired ? task.snapshot : undefined,
      events,
      cursor: task.sequence,
      result: task.result,
      error: task.error,
      recordWarning: task.recordWarning,
    });
  }
  prepareInput(value: unknown) {
    if (this.closing)
      throw new ChannelTaskError(
        "RUNTIME_STOPPED",
        "后台服务正在退出，请稍后重试"
      );
    const ref = identity(value);
    this.assertOwner(ref);
    const time = Number(ref.requestId.split(":")[0]);
    if (
      time < this.now() - this.limits.admissionWindowMs ||
      time > this.now() + 5000
    )
      throw new ChannelTaskError(
        "TASK_SUBMISSION_EXPIRED",
        "请求提交时间已过期，请重新发起请求"
      );
    return this.inputs.prepare(ref, record(value).byteLength);
  }
  writeInput(value: unknown) {
    const ref = identity(value);
    this.assertOwner(ref);
    const input = record(value);
    return this.inputs.write(ref, input.inputId, input.offset, input.base64);
  }
  releaseInput(value: unknown) {
    const ref = identity(value);
    this.assertOwner(ref);
    return this.inputs.release(ref, record(value).inputId);
  }
  readOutput(value: unknown) {
    if (this.archived(value))
      throw new ChannelTaskError(
        "TASK_RESULT_UNAVAILABLE",
        "结果缓存已释放，请检查原工具保存的内容"
      );
    const task = this.task(value),
      input = record(value);
    if (task.metadata.status !== "released") {
      const preview = this.previews.read(
        task.metadata.requestId,
        input.assetId,
        input.offset
      );
      if (preview) return preview;
    }
    if (task.metadata.status !== "succeeded")
      throw new ChannelTaskError(
        "TASK_OUTPUT_NOT_FOUND",
        "媒体结果尚未就绪或已释放，请查询原请求记录"
      );
    return this.outputs.read(
      task.metadata.requestId,
      input.assetId,
      input.offset
    );
  }
  readDiagnostics(value: unknown) {
    if (this.archived(value))
      throw new ChannelTaskError(
        "TASK_DIAGNOSTICS_EXPIRED",
        "请求诊断缓存已释放"
      );
    const task = this.task(value),
      cursor = record(value).cursor ?? 0;
    if (
      typeof cursor !== "number" ||
      !Number.isSafeInteger(cursor) ||
      cursor < 0
    )
      throw invalid();
    if (!task.diagnostics && cursor !== 0) throw invalid();
    try {
      return (
        task.diagnostics?.read(cursor) ?? {
          events: [],
          cursor: 0,
          truncated: false,
        }
      );
    } catch {
      throw invalid();
    }
  }
  list(): ChannelTaskMetadata[] {
    this.prune();
    const live = [...this.tasks.values()]
      .filter((task) => task.metadata.status !== "released")
      .map((task) => structuredClone(task.metadata));
    const archived = (this.ports.records?.list() ?? []).filter(
      (metadata) =>
        metadata.ownerId !== this.ownerId || !this.tasks.has(metadata.requestId)
    );
    return [
      ...live,
      ...archived.map((metadata) => this.archivedMetadata(metadata)),
    ];
  }
  cancel(value: unknown): ChannelTaskMetadata {
    const archived = this.archived(value);
    if (archived) return archived;
    const task = this.task(value);
    if (active(task))
      task.abort.abort(new DOMException("请求已取消", "AbortError"));
    return structuredClone(task.metadata);
  }
  async releasePersisted(value: unknown): Promise<ChannelTaskMetadata> {
    await this.ready();
    const archived = this.archived(value);
    const metadata = archived ?? this.task(value).metadata;
    if (["preparing", "running"].includes(metadata.status))
      throw new ChannelTaskError(
        "TASK_STILL_RUNNING",
        "请先取消请求并等待结束后释放记录"
      );
    try {
      await this.ports.records?.remove(metadata);
    } catch {
      throw this.recordFailure();
    }
    return archived ? { ...archived, status: "released" } : this.release(value);
  }
  release(value: unknown): ChannelTaskMetadata {
    const task = this.task(value);
    if (active(task))
      throw new ChannelTaskError(
        "TASK_STILL_RUNNING",
        "请先取消请求并等待结束后释放记录"
      );
    this.outputs.release(task.metadata.requestId);
    this.previews.release(task.metadata.requestId);
    task.metadata.status = "released";
    task.events = [];
    task.eventBytes = 0;
    task.snapshot = { content: "", reasoningContent: "" };
    task.snapshotBytes = 0;
    delete task.onMediaProgress;
    delete task.diagnostics;
    delete task.execution;
    delete task.result;
    delete task.error;
    task.expiresAt = Math.max(
      this.now(),
      Number(task.metadata.requestId.split(":")[0]) +
        this.limits.admissionWindowMs +
        1
    );
    return structuredClone(task.metadata);
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    for (const task of this.tasks.values())
      if (active(task))
        task.abort.abort(new DOMException("应用正在退出", "AbortError"));
    return (this.stopping = Promise.allSettled([...this.pending]).then(
      async () => {
        this.inputs.clear();
        this.outputs.clear();
        this.previews.clear();
        // Admission/read already report journal failures. Exit must still drain the other owners.
        await Promise.allSettled([this.ports.records?.flush()]);
      }
    ));
  }
}
