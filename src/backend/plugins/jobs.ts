// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type {
  PluginManifest,
  PluginOcrEngineContribution,
} from "../../services/plugin-types";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import {
  ToolRuntimeError,
  ToolRecoveryError,
  assertArguments,
  type ToolCallContext,
} from "../tools/types";
import { pluginError } from "./catalog";
export interface JobDefinition {
  progressEvent: string;
  completionEvent: string;
  failureEvent: string;
  cancelledEvent: string;
  cancelMethod: string;
  idleTimeoutMs: number;
}
export function jobDefinition(
  manifest: PluginManifest,
  method: string
): JobDefinition | undefined {
  const definitions = (manifest.contributions ?? [])
    .filter(
      (c): c is PluginOcrEngineContribution =>
        c.type === "ocr-engine" &&
        c.method === method &&
        (c as PluginOcrEngineContribution).capabilities?.executionMode === "job"
    )
    .map((c) => {
      const caps = c.capabilities!;
      const names = [
        caps.progressEvent,
        caps.completionEvent,
        caps.failureEvent,
        caps.cancelledEvent,
      ];
      if (
        !manifest.sidecar?.resident ||
        (manifest.host.apiVersion ?? 2) < 3 ||
        caps.streamingResults !== true ||
        caps.batchMode !== "plugin" ||
        names.some(
          (v) => typeof v !== "string" || !v.trim() || v.length > 128
        ) ||
        new Set(names).size !== 4 ||
        !manifest.methods?.some((m) => m.name === caps.cancelMethod) ||
        !manifest.methods.some((m) => m.name === method) ||
        (caps.idleTimeoutMs !== undefined &&
          (!Number.isSafeInteger(caps.idleTimeoutMs) ||
            caps.idleTimeoutMs <= 0 ||
            caps.idleTimeoutMs > 2147483647))
      )
        pluginError(
          "PLUGIN_JOB_PROTOCOL_INVALID",
          "OCR 作业能力声明不完整，请检查事件、取消方法与常驻模式"
        );
      return {
        progressEvent: caps.progressEvent!,
        completionEvent: caps.completionEvent!,
        failureEvent: caps.failureEvent!,
        cancelledEvent: caps.cancelledEvent!,
        cancelMethod: caps.cancelMethod!,
        idleTimeoutMs: caps.idleTimeoutMs ?? 300000,
      };
    });
  if (
    definitions.some(
      (d) => JSON.stringify(d) !== JSON.stringify(definitions[0])
    )
  )
    pluginError(
      "PLUGIN_JOB_PROTOCOL_INVALID",
      "同一插件方法需要使用一致的作业协议"
    );
  return definitions[0];
}
interface JobPort {
  start(): Promise<string>;
  send(
    method: string,
    args: ToolArguments,
    signal: AbortSignal
  ): Promise<JsonValue>;
  stop(): Promise<void>;
}
type Receive = (type: string, name: string | null, raw: string) => void;
/** Generation-bound wire events stay inside Bun; windows read task snapshots. */
export class SidecarJobOwner {
  private tails = new Map<string, Promise<unknown>>();
  private recovery = new Map<
    string,
    { generation: string; error: ToolRecoveryError }
  >();
  private listeners = new Map<
    string,
    { generation: string; receive: Receive }
  >();
  constructor(
    private graceMs = 30000,
    private ackMs = 30000
  ) {}
  receive(
    id: string,
    generation: string,
    type: string,
    name: string | null,
    raw: string
  ) {
    const listener = this.listeners.get(id);
    if (listener?.generation === generation) listener.receive(type, name, raw);
  }
  run(
    id: string,
    definition: JobDefinition,
    method: string,
    args: ToolArguments,
    context: ToolCallContext,
    port: JobPort
  ): Promise<JsonValue> {
    const previous = this.tails.get(id) ?? Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(async () => {
        context.signal.throwIfAborted();
        const generation = await port.start();
        context.signal.throwIfAborted();
        const recovery = this.recovery.get(id);
        if (recovery?.generation === generation)
          throw new ToolRecoveryError(
            recovery.error.code,
            recovery.error.message
          );
        this.recovery.delete(id);
        return this.execute(
          id,
          generation,
          definition,
          method,
          args,
          context,
          port
        );
      });
    this.tails.set(id, task);
    void task
      .finally(() => {
        if (this.tails.get(id) === task) this.tails.delete(id);
      })
      .catch(() => {});
    return task;
  }
  private async execute(
    id: string,
    generation: string,
    definition: JobDefinition,
    method: string,
    args: ToolArguments,
    context: ToolCallContext,
    port: JobPort
  ): Promise<JsonValue> {
    const jobId = randomUUID(),
      partial = new Map<string, JsonValue>();
    let submitted = false,
      settled = false,
      cancellation: "user" | "idle" | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined,
      grace: ReturnType<typeof setTimeout> | undefined;
    let cancelCommand: Promise<unknown> | undefined;
    let stopping: Promise<void> | undefined;
    let resolve!: (value: JsonValue) => void, reject!: (error: Error) => void;
    const completion = new Promise<JsonValue>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void completion.catch(() => {});
    const resultKey = (result: ToolArguments) =>
      JSON.stringify([
        result.groupId ?? result.imageId ?? result.id,
        result.id ?? result.blockId ?? result.imageId,
      ]);
    const identities = new Set(
      (Array.isArray(args.images) ? args.images : [])
        .filter(
          (image): image is ToolArguments =>
            !!image && typeof image === "object" && !Array.isArray(image)
        )
        .map(resultKey)
    );
    const data = () => ({ results: [...partial.values()] });
    const error = (code: string, message: string) =>
      new ToolRuntimeError(code, message, data());
    const finish = (value?: JsonValue, failure?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      clearTimeout(grace);
      if (failure) reject(failure);
      else resolve(value ?? data());
    };
    const stopSafely = async () => {
      try {
        await port.stop();
      } catch {
        const failure = new ToolRecoveryError(
          "PLUGIN_JOB_CLEANUP_FAILED",
          "插件进程回收失败，请重启应用后重试",
          data()
        );
        this.recovery.set(id, { generation, error: failure });
        throw failure;
      }
    };
    const stop = (failure: Error) => {
      if (stopping) return;
      stopping = stopSafely().then(
        () => {
          finish(undefined, failure);
        },
        (cleanupError) => {
          finish(undefined, cleanupError);
        }
      );
    };
    const cancel = (reason: "user" | "idle") => {
      cancellation ??= reason;
      if (!submitted || settled || cancelCommand) return;
      clearTimeout(idle);
      grace = setTimeout(
        () =>
          stop(
            error(
              reason === "idle"
                ? "PLUGIN_JOB_IDLE_TIMEOUT"
                : "PLUGIN_JOB_CANCELLED",
              reason === "idle"
                ? "OCR 作业长时间没有进度，插件进程已回收"
                : "OCR 作业已取消"
            )
          ),
        this.graceMs
      );
      cancelCommand = port
        .send(
          definition.cancelMethod,
          { jobId },
          AbortSignal.timeout(this.graceMs)
        )
        .catch(() => {
          if (!settled)
            stop(
              error(
                "PLUGIN_JOB_CANCEL_FAILED",
                "OCR 作业取消未确认，插件进程已回收"
              )
            );
        });
    };
    const reset = () => {
      clearTimeout(idle);
      if (!settled && !cancellation)
        idle = setTimeout(() => cancel("idle"), definition.idleTimeoutMs);
    };
    const abort = () => cancel("user");
    const receive: Receive = (type, name, raw) => {
      if (settled) return;
      if (type === "exit") {
        stop(error("PLUGIN_JOB_PROCESS_EXITED", "OCR 插件进程已退出，请重试"));
        return;
      }
      if (
        type !== "event" ||
        !name ||
        ![
          definition.progressEvent,
          definition.completionEvent,
          definition.failureEvent,
          definition.cancelledEvent,
        ].includes(name)
      )
        return;
      let value: ToolArguments;
      try {
        const frame = JSON.parse(raw);
        assertArguments(frame);
        assertArguments(frame.data);
        value = frame.data;
      } catch {
        return;
      }
      if (value.jobId !== jobId) return;
      const results = value.results;
      if (
        name === definition.progressEvent ||
        name === definition.completionEvent
      ) {
        if (
          !Array.isArray(results) ||
          results.some((r) => !r || typeof r !== "object" || Array.isArray(r))
        ) {
          if (name === definition.completionEvent)
            stop(
              error("PLUGIN_JOB_RESULT_INVALID", "OCR 完成事件缺少有效结果")
            );
          return;
        }
      }
      let recognized = 0;
      if (Array.isArray(results))
        for (const result of results) {
          if (!result || typeof result !== "object" || Array.isArray(result))
            continue;
          const key = resultKey(result);
          if (!identities.has(key)) continue;
          partial.set(key, result);
          recognized++;
        }
      if (name === definition.progressEvent) {
        if (Array.isArray(results) && results.length > 0 && !recognized) return;
        try {
          const count = Array.isArray(args.images) ? args.images.length : 0;
          context.reportProgress(
            "正在识别图片",
            count ? Math.min(1, partial.size / count) : undefined,
            data()
          );
          reset();
        } catch {
          stop(
            error(
              "PLUGIN_JOB_PROGRESS_FAILED",
              "OCR 进度更新失败，插件进程已回收"
            )
          );
        }
      } else if (name === definition.completionEvent) finish(data());
      else if (name === definition.failureEvent)
        finish(
          undefined,
          error(
            "PLUGIN_JOB_FAILED",
            typeof value.error === "string"
              ? value.error.slice(0, 1000)
              : "OCR 插件识别失败"
          )
        );
      else
        finish(
          undefined,
          error(
            cancellation === "idle"
              ? "PLUGIN_JOB_IDLE_TIMEOUT"
              : "PLUGIN_JOB_CANCELLED",
            cancellation === "idle"
              ? "OCR 作业长时间没有进度，作业已取消"
              : "OCR 作业已取消"
          )
        );
    };
    this.listeners.set(id, { generation, receive });
    context.signal.addEventListener("abort", abort, { once: true });
    try {
      if (context.signal.aborted) abort();
      let ack: JsonValue;
      try {
        ack = await port.send(
          method,
          { ...args, jobId },
          AbortSignal.timeout(this.ackMs)
        );
      } catch {
        await stopSafely();
        throw error(
          "PLUGIN_JOB_SUBMIT_FAILED",
          "OCR 作业提交未确认，插件进程已回收"
        );
      }
      if (
        !ack ||
        typeof ack !== "object" ||
        Array.isArray(ack) ||
        ack.accepted !== true ||
        ack.jobId !== jobId
      ) {
        await stopSafely();
        throw error(
          "PLUGIN_JOB_ACK_INVALID",
          "OCR 插件未确认作业提交，插件进程已回收"
        );
      } else {
        submitted = true;
        reset();
        if (cancellation || context.signal.aborted)
          cancel(cancellation ?? "user");
      }
      return await completion;
    } finally {
      clearTimeout(idle);
      clearTimeout(grace);
      context.signal.removeEventListener("abort", abort);
      await stopping;
      await cancelCommand;
      if (this.listeners.get(id)?.generation === generation)
        this.listeners.delete(id);
    }
  }
}
