// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "../logging";
import { createHash } from "node:crypto";
import { stableJson } from "../../shared/runtime/json";
import { ToolRuntimeError, assertJson } from "../tools/types";
import {
  ChatContextConfiguration,
  mergeContextDefaults,
} from "./context-configuration";
import { DEFAULT_TRANSCRIPTION_CONFIG } from "../../shared/transcription/defaults";
import { sanitizeErrorMessage } from "../../shared/transcription/text";
import { formatLlmErrorMessage } from "../../llm-apis/error-diagnostics";
import { isDocxAssetLike } from "../../utils/document-types";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { transcriptionPublication } from "../../background-runtime/host/transcription-result";
import {
  TranscriptionJournal,
  transcriptionJobTerminal,
  type TranscriptionJob,
  type TranscriptionJobSnapshot,
} from "./transcription-journal";
import type { TranscriptionConfig } from "../../shared/transcription/types";
import type { ChatTranscriptionRuntime } from "./transcription-runtime";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
import type {
  TranscriptionResultDelete,
  TranscriptionResultDeletion,
  TranscriptionResultSnapshot,
  TranscriptionResultsPort,
} from "../../shared/transcription/results";
import type { AssetRemovalWork } from "../../background-runtime/assets/removal";
import { deletionFingerprint } from "../transcription/deletion-records";
const logger = createModuleLogger("backend/chat/transcription-tasks");
export interface TranscriptionAdmission {
  operationId: string;
  assetId: string;
  overrideConfig?: Partial<TranscriptionConfig>;
  fallbackModelIdentifier?: string;
}
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const snapshot = (job: TranscriptionJob): TranscriptionJobSnapshot => {
  const {
    resultReference: _resultReference,
    fingerprint: _fingerprint,
    config: _config,
    overrideConfig: _override,
    fallbackModelIdentifier: _fallback,
    asset: _asset,
    legacyResultText: _legacyText,
    ...value
  } = job;
  return structuredClone(value);
};
const errorText = (error: unknown) =>
  sanitizeErrorMessage(formatLlmErrorMessage(error)).replace(/\0/g, "");
/** Durable business owner. Leaving a window or cancelling observation never cancels accepted work. */
export class ChatTranscriptionTasks {
  readonly journal: TranscriptionJournal;
  private configuration: ChatContextConfiguration;
  private opening?: Promise<void>;
  private recovering?: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private active = new Map<
    string,
    { controller: AbortController; work: Promise<void> }
  >();
  private policy = { maxConcurrentTasks: 2, executionDelay: 300 };
  private lastStart = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private pumping?: Promise<void>;
  private repump = false;
  private changed = gate();
  private failure?: Error;
  private stopping?: Promise<void>;
  private closing = false;
  private restoring = false;
  private results?: TranscriptionResultsPort;
  private deleting = new Map<string, TranscriptionResultDeletion>();
  private removing = new Set<string>();
  private removalWork = new Set<Promise<unknown>>();
  private deletionWork = new Map<
    string,
    Promise<TranscriptionResultSnapshot>
  >();
  private deletionRetries = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    root: string,
    private executor: Pick<ChatTranscriptionRuntime, "execute">,
    private host: Pick<
      BackgroundContextHostCapabilities,
      "getAssetById" | "publishTranscriptionResult"
    >
  ) {
    this.journal = new TranscriptionJournal(root);
    this.configuration = new ChatContextConfiguration(root);
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.tail.then(action);
    this.tail = task.catch(() => {});
    return task;
  }
  private notify() {
    const previous = this.changed;
    this.changed = gate();
    previous.resolve();
  }
  private async save(job: TranscriptionJob) {
    const next = await this.journal.save(job);
    this.notify();
    return next;
  }
  repositoryDomain() {
    return this.journal.repositoryDomain((action) =>
      this.withRepositoryRestore(action)
    );
  }
  /** Freeze admissions before archive file owners; nested domain scopes retain the outer pause. */
  async withRepositoryRestore<T>(action: () => Promise<T>): Promise<T> {
    // Recovery must remain independent of the configuration lock during a cold restore.
    await this.recover();
    const previous = await this.serial(async () => {
      const jobs = await this.journal.list();
      if (
        this.deleting.size ||
        this.removing.size ||
        this.active.size ||
        jobs.some((job) => !transcriptionJobTerminal(job))
      )
        throw Error("请先停止转写任务，再导入配置");
      const previous = this.restoring;
      this.restoring = true;
      if (this.timer) clearTimeout(this.timer);
      return previous;
    });
    // Keep the pause, not the queue: the domain restore joins this same owner inside file scopes.
    try {
      return await action();
    } finally {
      await this.serial(async () => {
        this.restoring = previous;
        this.notify();
        this.kick();
      });
    }
  }
  private assertRunning() {
    if (this.restoring) throw Error("配置正在恢复，请稍后重试转写");
    if (this.closing) throw Error("后台转写任务正在退出");
    if (this.failure) throw this.failure;
  }
  private async loadConfig() {
    const config = mergeContextDefaults(
      DEFAULT_TRANSCRIPTION_CONFIG,
      (await this.configuration.read("transcription/config.json")) ?? {},
      "转写设置"
    ) as TranscriptionConfig;
    if (
      !Number.isInteger(config.maxConcurrentTasks) ||
      config.maxConcurrentTasks < 1 ||
      config.maxConcurrentTasks > 8 ||
      !Number.isFinite(config.executionDelay) ||
      config.executionDelay < 0 ||
      config.executionDelay > 60000
    )
      throw Error("转写并发或启动间隔设置无效，请重新保存");
    this.policy = {
      maxConcurrentTasks: config.maxConcurrentTasks,
      executionDelay: config.executionDelay,
    };
    return config;
  }
  private recover() {
    return (this.recovering ??= (async () => {
      for (const job of await this.journal.list()) {
        this.lastStart = Math.max(
          this.lastStart,
          Math.min(Date.now(), job.startedAt ?? 0)
        );
        if (job.status === "processing")
          await this.save({
            ...job,
            status: job.cancelRequested ? "cancelled" : "interrupted",
            completedAt: Date.now(),
            error: job.cancelRequested
              ? undefined
              : "后台转写已中断，请重新发起任务",
          });
      }
      for (const record of await this.journal.pendingDeletions())
        if (record.status === "pending")
          this.deleting.set(record.command.assetId, record);
    })());
  }
  ready() {
    return (this.opening ??= (async () => {
      await this.loadConfig();
      await this.recover();
      this.resumeDeletions();
      this.kick();
    })());
  }
  async admit(
    request: TranscriptionAdmission
  ): Promise<TranscriptionJobSnapshot> {
    return (await this.accept(request, false))!;
  }
  /** Send preparation joins existing work and rechecks saved results under admission ownership. */
  admitOrObserve(request: TranscriptionAdmission) {
    return this.accept(request, true);
  }
  async activeForAsset(assetId: string) {
    await this.ready();
    const job = await this.journal.activeAsset(assetId);
    return job && snapshot(job);
  }
  private async accept(
    request: TranscriptionAdmission,
    observe: boolean
  ): Promise<TranscriptionJobSnapshot | undefined> {
    this.assertRunning();
    request = structuredClone(request);
    assertJson(request);
    if (
      ![request.assetId, request.operationId].every(
        (value) =>
          typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value)
      )
    )
      throw Error("转写请求标识无效");
    const fingerprint = createHash("sha256")
      .update(stableJson(request))
      .digest("hex");
    await this.ready();
    const prior = await this.journal.operation(request.operationId);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw Error("转写操作标识已用于其他请求");
      return snapshot(prior);
    }
    const config = await this.loadConfig();
    const effective = mergeContextDefaults(
      config,
      request.overrideConfig ?? {},
      "转写覆盖设置"
    ) as TranscriptionConfig;
    if (
      !Number.isInteger(effective.maxRetries) ||
      effective.maxRetries < 0 ||
      effective.maxRetries > 100 ||
      !Number.isFinite(effective.timeout) ||
      effective.timeout <= 0 ||
      effective.timeout > 86400 ||
      ![
        effective.image.ocrBatchSize ?? 3,
        effective.document.ocrBatchSize ?? 3,
      ].every((size) => Number.isInteger(size) && size >= 1 && size <= 100)
    )
      throw Error("转写重试、超时或 OCR 分批设置无效，请重新保存");
    return this.serial(async () => {
      this.assertRunning();
      const replay = await this.journal.operation(request.operationId);
      if (replay) {
        if (replay.fingerprint !== fingerprint)
          throw Error("转写操作标识已用于其他请求");
        return snapshot(replay);
      }
      this.assertNotDeleting(request.assetId);
      const asset = await this.host.getAssetById?.(request.assetId);
      if (!asset) throw Error("转写资产已删除");
      if (
        !["image", "audio", "video"].includes(asset.type) &&
        asset.mimeType !== "application/pdf" &&
        !isDocxAssetLike(asset)
      )
        throw Error("该资产格式暂不支持转写");
      if (observe) {
        const active = await this.journal.activeAsset(request.assetId);
        if (active) return snapshot(active);
        const derived = asset.metadata?.derived?.transcription;
        if (derived?.path || derived?.error || derived?.warning)
          return undefined;
      }
      const job = await this.journal.accept({
        id: crypto.randomUUID(),
        operationId: request.operationId,
        assetId: request.assetId,
        fingerprint,
        asset: {
          assetType:
            asset.type as import("../../shared/transcription/runtime").TranscriptionAssetInfo["assetType"],
          path: asset.path,
          filename: asset.name,
          mimeType: asset.mimeType,
        },
        config,
        ...(request.overrideConfig
          ? { overrideConfig: request.overrideConfig }
          : {}),
        ...(request.fallbackModelIdentifier
          ? { fallbackModelIdentifier: request.fallbackModelIdentifier }
          : {}),
        status: "queued",
        revision: 1,
        attempts: 0,
        createdAt: Date.now(),
      });
      this.notify();
      this.kick();
      return snapshot(job);
    });
  }
  async get(id: string) {
    await this.ready();
    const job = await this.journal.get(id);
    return job && snapshot(job);
  }
  async list() {
    await this.ready();
    return (await this.journal.list()).map(snapshot);
  }
  /** An edit holds admission and scheduling until its catalog commit has settled. */
  async withResultEdit<T>(
    assetId: string,
    action: () => Promise<T>,
    replay?: () => Promise<T | undefined>
  ): Promise<T> {
    await this.ready();
    return this.serial(async () => {
      this.assertRunning();
      const accepted = await replay?.();
      if (accepted !== undefined) return accepted;
      this.assertNotDeleting(assetId);
      if (await this.journal.activeAsset(assetId))
        throw Error("该资产已有转写任务，请等待或取消当前任务");
      return action();
    });
  }
  /** Asset deletion pauses admission while cancellation drains outside the owner queue. */
  withAssetRemoval<T>(
    assetId: string,
    prepare: () => Promise<AssetRemovalWork<T>>
  ): Promise<T> {
    const work = (async () => {
      await this.ready();
      let owned = false;
      try {
        const plan = await this.serial(async () => {
          this.assertRunning();
          this.assertNotDeleting(assetId);
          const plan = await prepare();
          if (plan.kind === "remove") {
            this.removing.add(assetId);
            owned = true;
            this.notify();
          }
          return plan;
        });
        if (plan.kind === "retained") return plan.value;
        const active = await this.journal.activeAsset(assetId);
        if (active) {
          const stopped = await this.cancel(active.id);
          if (!transcriptionJobTerminal(stopped)) await this.wait(stopped.id);
        }
        return await this.serial(async () => {
          const result = await plan.commit();
          if (result.removed) await this.journal.hideAsset(assetId);
          this.notify();
          return result.value;
        });
      } finally {
        if (owned)
          await this.serial(async () => {
            this.removing.delete(assetId);
            this.notify();
            this.kick();
          });
      }
    })();
    this.removalWork.add(work);
    void work.then(
      () => this.removalWork.delete(work),
      () => this.removalWork.delete(work)
    );
    return work;
  }
  connectResults(results: TranscriptionResultsPort) {
    this.results = results;
    if (this.opening)
      void this.opening.then(
        () => this.resumeDeletions(),
        () => {}
      );
  }
  private assertNotDeleting(assetId: string) {
    if (this.removing.has(assetId))
      throw new ToolRuntimeError(
        "ASSET_REMOVAL_PENDING",
        "该资产正在删除，请等待删除完成后重试"
      );
    if (this.deleting.has(assetId))
      throw new ToolRuntimeError(
        "TRANSCRIPTION_RESULT_DELETE_PENDING",
        "该资产正在删除转写，请等待或重试原删除"
      );
  }
  private resumeDeletions() {
    if (!this.results || this.closing) return;
    for (const record of this.deleting.values())
      void this.startDeletion(record).catch(() => {});
  }
  async deleteResult(
    command: TranscriptionResultDelete
  ): Promise<TranscriptionResultSnapshot> {
    await this.ready();
    const record = await this.serial(async () => {
      this.assertRunning();
      const prior = await this.journal.deletion(command.operationId);
      if (prior) {
        if (prior.fingerprint !== deletionFingerprint(command))
          throw new ToolRuntimeError(
            "TRANSCRIPTION_RESULT_OPERATION_CONFLICT",
            "该删除标识已用于其他操作，请重新加载后确认删除"
          );
        if (prior.status === "interrupted")
          throw new ToolRuntimeError(
            "TRANSCRIPTION_RESULT_DELETE_INTERRUPTED",
            "该删除来自配置备份，请重新加载后确认删除"
          );
        return prior;
      }
      this.assertNotDeleting(command.assetId);
      if (!this.results) throw Error("转写结果服务尚未连接");
      const target = await this.results.prepareDelete(command);
      const accepted: TranscriptionResultDeletion = {
        command: structuredClone(command),
        fingerprint: deletionFingerprint(command),
        target,
        createdAt: Date.now(),
        status: "pending",
      };
      await this.journal.acceptDeletion(accepted);
      this.deleting.set(command.assetId, accepted);
      this.notify();
      return accepted;
    });
    return record.status === "completed"
      ? structuredClone(record.receipt!)
      : this.startDeletion(record);
  }
  private startDeletion(record: TranscriptionResultDeletion) {
    const operationId = record.command.operationId,
      prior = this.deletionWork.get(operationId);
    if (prior) return prior;
    const retry = this.deletionRetries.get(operationId);
    if (retry) clearTimeout(retry);
    this.deletionRetries.delete(operationId);
    const work = Promise.resolve().then(async () => {
      await this.ready();
      this.assertRunning();
      const active = await this.journal.activeAsset(record.command.assetId);
      if (active) {
        const stopped = await this.cancel(active.id);
        if (!transcriptionJobTerminal(stopped)) await this.wait(stopped.id);
      }
      return this.serial(async () => {
        this.assertRunning();
        if (!this.results) throw Error("转写结果服务尚未连接");
        const receipt = await this.results.remove(
          record.command,
          record.target
        );
        await this.results.cleanup(record.command, record.target);
        await this.journal.completeDeletion(record, receipt);
        this.deleting.delete(record.command.assetId);
        this.notify();
        this.kick();
        return receipt;
      });
    });
    this.deletionWork.set(operationId, work);
    void work.then(
      () => this.deletionWork.delete(operationId),
      () => {
        this.deletionWork.delete(operationId);
        if (!this.closing && this.deleting.has(record.command.assetId)) {
          const timer = setTimeout(() => {
            this.deletionRetries.delete(operationId);
            void this.startDeletion(record).catch(() => {});
          }, 1000);
          timer.unref?.();
          this.deletionRetries.set(operationId, timer);
        }
      }
    );
    return work;
  }
  async hide(ids: readonly string[]) {
    await this.ready();
    await this.serial(async () => {
      this.assertRunning();
      await this.journal.hide(ids);
      this.notify();
    });
  }
  async wait(
    id: string,
    signal?: AbortSignal
  ): Promise<TranscriptionJobSnapshot> {
    await this.ready();
    for (;;) {
      signal?.throwIfAborted();
      const changed = this.changed.promise,
        job = await this.get(id);
      if (!job) throw Error("转写任务不存在");
      if (transcriptionJobTerminal(job)) return job;
      this.assertRunning();
      await waitForOwnerOperation(() => changed, signal);
    }
  }
  async cancel(id: string): Promise<TranscriptionJobSnapshot> {
    await this.ready();
    await this.serial(async () => {
      this.assertRunning();
      const job = await this.journal.get(id);
      if (!job) throw Error("转写任务不存在");
      if (
        transcriptionJobTerminal(job) ||
        ["publishingFailure", "publishingSuccess"].includes(job.status)
      )
        return;
      const next = await this.save({
        ...job,
        cancelRequested: true,
        ...(job.status === "processing"
          ? {}
          : { status: "cancelled" as const, completedAt: Date.now() }),
      });
      if (next.status === "processing") this.active.get(id)?.controller.abort();
    });
    await this.active.get(id)?.work;
    this.kick();
    return (await this.get(id))!;
  }
  private kick() {
    if (this.closing || this.failure || this.restoring) return;
    if (this.pumping) {
      this.repump = true;
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const work = Promise.resolve().then(() => this.pump());
    this.pumping = work;
    void work
      .catch((error) => this.failed(error))
      .finally(() => {
        this.pumping = undefined;
        if (this.repump) {
          this.repump = false;
          this.kick();
        }
      });
  }
  private failed(error: unknown) {
    if (!this.failure) {
      logger.error("转写任务状态保存失败", error);
      this.failure = new Error(
        "转写任务记录无法保存，请检查数据目录后重新启动应用"
      );
      this.notify();
    }
  }
  private schedule(ms: number) {
    if (!this.closing)
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.kick();
        },
        Math.max(1, ms)
      );
  }
  private async pump() {
    while (
      !this.closing &&
      !this.failure &&
      this.active.size < this.policy.maxConcurrentTasks
    ) {
      const started = await this.serial(async () => {
        if (this.closing || this.failure || this.restoring) return false;
        const queued = (await this.journal.list()).filter(
          (job) =>
            [
              "queued",
              "retrying",
              "publishingFailure",
              "publishingSuccess",
            ].includes(job.status) &&
            !this.active.has(job.id) &&
            (!(
              this.deleting.has(job.assetId) || this.removing.has(job.assetId)
            ) ||
              job.status.startsWith("publishing"))
        );
        if (!queued.length) return false;
        const now = Date.now();
        const next = queued.find((job) => (job.retryAt ?? 0) <= now);
        if (!next) {
          this.schedule(Math.min(...queued.map((job) => job.retryAt!)) - now);
          return false;
        }
        if (
          !next.status.startsWith("publishing") &&
          this.lastStart + this.policy.executionDelay > now
        ) {
          this.schedule(this.lastStart + this.policy.executionDelay - now);
          return false;
        }
        const job = next.status.startsWith("publishing")
          ? next
          : await this.save({
              ...next,
              status: "processing",
              attempts: next.attempts + 1,
              startedAt: now,
              retryAt: undefined,
            });
        if (job.status === "processing") this.lastStart = Date.now();
        const controller = new AbortController();
        const work = Promise.resolve().then(() =>
          job.status.startsWith("publishing")
            ? this.publishOutcome(job)
            : this.run(job, controller)
        );
        this.active.set(job.id, { controller, work });
        void work
          .catch((error) => this.failed(error))
          .finally(() => {
            this.active.delete(job.id);
            this.kick();
          });
        return true;
      });
      if (!started) break;
    }
  }
  private async run(job: TranscriptionJob, controller: AbortController) {
    const config = job.config;
    if (!config) throw Error("转写任务缺少执行配置，请检查原记录");
    const timeout = AbortSignal.timeout(
        Math.ceil((job.overrideConfig?.timeout ?? config.timeout) * 1000)
      ),
      signal = AbortSignal.any([controller.signal, timeout]);
    let output: Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>;
    try {
      output = await this.executor.execute({
        assetId: job.assetId,
        overrideConfig: job.overrideConfig,
        fallbackModelIdentifier: job.fallbackModelIdentifier,
        signal,
        beforePublish: async (reference) => {
          try {
            await this.serial(async () => {
              const current = (await this.journal.get(job.id))!;
              await this.save({
                ...current,
                status: "publishingSuccess",
                resultReference: reference,
                resultPath: reference.path,
                warning: reference.warning,
              });
            });
          } catch (error) {
            this.failed(error);
            throw error;
          }
        },
        execution: {
          id: job.id,
          retryCount: job.attempts - 1,
          createdAt: job.createdAt,
          config,
        },
      });
    } catch (error) {
      if (this.failure) throw error;
      let final: TranscriptionJob | undefined;
      await this.serial(async () => {
        const current = (await this.journal.get(job.id))!;
        if (current.status === "publishingSuccess") {
          await this.save({
            ...current,
            publicationError: "转写结果暂时无法保存，将在服务恢复后重试",
            retryAt: Date.now() + 1000,
          });
          return;
        }
        if (this.closing || current.cancelRequested) {
          await this.save({
            ...current,
            status: current.cancelRequested ? "cancelled" : "interrupted",
            completedAt: Date.now(),
          });
          return;
        }
        const text = timeout.aborted
          ? "转写请求超时，请在转写设置中增加请求超时时间，或减少单次处理内容后重试"
          : errorText(error) || "转写失败，请检查服务设置后重试";
        const repetition =
          (job.overrideConfig?.enableRepetitionDetection ??
            config.enableRepetitionDetection) &&
          text.includes("复读");
        if (
          job.attempts <=
            (job.overrideConfig?.maxRetries ?? config.maxRetries) &&
          (!repetition || job.attempts < 2)
        ) {
          await this.save({
            ...current,
            status: "retrying",
            error: text,
            retryAt: Date.now() + 1000,
          });
          return;
        }
        final = await this.save({
          ...current,
          status: "publishingFailure",
          error: text,
          failureUpdatedAt: new Date().toISOString(),
        });
      });
      if (final) await this.publishOutcome(final);
      return;
    }
    await this.serial(async () => {
      const current = (await this.journal.get(job.id))!;
      await this.save({
        ...current,
        status: "completed",
        completedAt: Date.now(),
        error: undefined,
        resultPath: output.task.resultPath,
        warning: output.task.warning,
      });
    });
  }
  private async publishOutcome(job: TranscriptionJob) {
    const successful = job.status === "publishingSuccess";
    let missing = false;
    try {
      const asset = await this.host.getAssetById?.(job.assetId);
      if (asset) {
        if (!this.host.publishTranscriptionResult)
          throw Error("转写结果服务尚未连接");
        await this.host.publishTranscriptionResult(
          successful
            ? job.resultReference!
            : transcriptionPublication({
                assetId: job.assetId,
                error: job.error!,
                updatedAt: job.failureUpdatedAt!,
              })
        );
      } else missing = true;
    } catch {
      await this.serial(async () => {
        const current = (await this.journal.get(job.id))!;
        await this.save({
          ...current,
          publicationError: "转写结果暂时无法保存，将在服务恢复后重试",
          retryAt: Date.now() + 1000,
        });
      });
      return;
    }
    await this.serial(async () => {
      const current = (await this.journal.get(job.id))!;
      await this.save({
        ...current,
        status: successful && !missing ? "completed" : "error",
        error: missing
          ? "转写资产已删除"
          : successful
            ? undefined
            : current.error,
        completedAt: Date.now(),
        publicationError: undefined,
        retryAt: undefined,
      });
    });
  }
  shutdown() {
    if (this.stopping) return this.stopping;
    this.closing = true;
    for (const retry of this.deletionRetries.values()) clearTimeout(retry);
    this.deletionRetries.clear();
    if (this.timer) clearTimeout(this.timer);
    this.notify();
    for (const active of this.active.values()) active.controller.abort();
    return (this.stopping = (async () => {
      await this.opening?.catch(() => {});
      await this.recovering?.catch(() => {});
      await this.pumping?.catch(() => {});
      for (const active of this.active.values()) active.controller.abort();
      await Promise.allSettled(
        [...this.active.values()].map((active) => active.work)
      );
      await Promise.allSettled(this.deletionWork.values());
      await Promise.allSettled(this.removalWork);
      await this.tail;
      await this.journal.close();
    })());
  }
}
