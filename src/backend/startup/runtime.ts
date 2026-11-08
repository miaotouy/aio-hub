// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { isToolId } from "../../shared/runtime/tool-id";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  StartupExecution,
  StartupSnapshot,
  StartupEnableCommand,
} from "../../shared/runtime/startup";
import { assertArguments, ToolRuntimeError } from "../tools/types";
import {
  StartupRepository,
  fingerprint,
  startupError,
  type StartupDocument,
} from "./repository";
export interface StartupTaskDefinition {
  id: string;
  label: string;
  description?: string;
  defaultEnabled?: boolean;
  timeoutMs?: number;
  run(signal: AbortSignal): Promise<void>;
}
/** Startup effects run once per backend generation, independently of renderer lifetimes. */
export class BackendStartupRuntime {
  readonly generation = randomUUID();
  private repository: StartupRepository;
  private started?: Promise<void>;
  private closing = false;
  private work = new Set<Promise<void>>();
  private controllers = new Set<AbortController>();
  constructor(
    root: string,
    private definitions: StartupTaskDefinition[],
    changed?: () => void
  ) {
    const ids = new Set<string>();
    for (const d of definitions) {
      if (
        !isToolId(d.id) ||
        ids.has(d.id) ||
        !d.label ||
        (d.timeoutMs !== undefined &&
          (!Number.isSafeInteger(d.timeoutMs) ||
            d.timeoutMs <= 0 ||
            d.timeoutMs > 2147483647))
      )
        throw Error("Invalid startup definition");
      ids.add(d.id);
    }
    this.repository = new StartupRepository(root, definitions, changed, () => {
      for (const c of this.controllers)
        c.abort(
          new ToolRuntimeError("STARTUP_OWNER_LOST", "启动项保存锁已失效")
        );
    });
  }
  private snapshot(doc: StartupDocument): StartupSnapshot {
    return {
      generation: this.generation,
      tasks: this.definitions.map((d) => {
        const s = doc.tasks[d.id];
        return {
          id: d.id,
          label: d.label,
          ...(d.description ? { description: d.description } : {}),
          revision: s.revision,
          state: {
            enabled: s.enabled,
            consecutiveFailures: s.consecutiveFailures,
            ...(s.autoDisabled === undefined
              ? {}
              : { autoDisabled: s.autoDisabled }),
            ...(s.lastError === undefined ? {} : { lastError: s.lastError }),
          },
          ...(s.execution ? { execution: structuredClone(s.execution) } : {}),
        };
      }),
    };
  }
  async read() {
    return this.snapshot(await this.repository.read());
  }
  async isEnabled(id: string) {
    const s = (await this.repository.read()).tasks[id];
    return s?.enabled === true && s.autoDisabled !== true;
  }
  async setEnabled(input: StartupEnableCommand) {
    assertArguments(input);
    if (
      Object.keys(input).some(
        (k) => !["id", "operationId", "expectedRevision", "enabled"].includes(k)
      ) ||
      !this.definitions.some((d) => d.id === input.id) ||
      !isEntityId(input.operationId) ||
      !isEntityId(input.expectedRevision) ||
      typeof input.enabled !== "boolean"
    )
      startupError("INVALID_ARGUMENTS", "请选择启动项和启用状态");
    const command = structuredClone(input);
    return this.repository.mutate((doc) => {
      const signature = fingerprint(
        JSON.stringify([command.id, command.expectedRevision, command.enabled])
      );
      const op = doc.operations.find((o) => o.id === command.operationId);
      if (op) {
        if (op.fingerprint !== signature)
          startupError(
            "OPERATION_CONFLICT",
            "保存操作已用于其他启动配置，请重新加载"
          );
        return this.snapshot(doc);
      }
      const state = doc.tasks[command.id];
      if (state.revision !== command.expectedRevision)
        startupError("VERSION_CONFLICT", "此启动项已更新，请重新加载后保存");
      state.enabled = command.enabled;
      if (command.enabled) {
        state.autoDisabled = false;
        state.consecutiveFailures = 0;
        delete state.lastError;
      }
      state.revision = randomUUID();
      doc.operations.push({ id: command.operationId, fingerprint: signature });
      doc.operations = doc.operations.slice(-128);
      return this.snapshot(doc);
    });
  }
  start(): Promise<void> {
    return (this.started ??= (async () => {
      await this.repository.initialize();
      await Promise.all(this.definitions.map((d) => this.execute(d)));
    })());
  }
  private async execute(d: StartupTaskDefinition) {
    if (this.closing) return;
    const c = new AbortController();
    this.controllers.add(c);
    const work = (async () => {
      const accepted = await this.repository.mutate((doc) => {
        if (this.closing) return;
        const state = doc.tasks[d.id];
        if (!state.enabled || state.autoDisabled) return;
        state.execution = {
          id: randomUUID(),
          status: "running",
          startedAt: Date.now(),
          duration: 0,
        };
        return {
          revision: state.revision,
          execution: structuredClone(state.execution),
        };
      });
      if (!accepted) return;
      const action = Promise.resolve().then(() => {
        c.signal.throwIfAborted();
        return d.run(c.signal);
      });
      let stop = () => {};
      const aborted = new Promise<never>((_, reject) => {
        const abort = () => reject(c.signal.reason);
        c.signal.addEventListener("abort", abort, { once: true });
        stop = () => c.signal.removeEventListener("abort", abort);
        if (c.signal.aborted) abort();
      });
      const timer = setTimeout(
        () =>
          c.abort(
            new ToolRuntimeError(
              "STARTUP_TIMEOUT",
              "启动超时，请检查模块配置和连接"
            )
          ),
        d.timeoutMs ?? 10000
      );
      let error: unknown;
      let failed = false;
      try {
        await Promise.race([action, aborted]);
      } catch (e) {
        failed = true;
        error = e;
      } finally {
        clearTimeout(timer);
        stop();
      }
      const cancelled =
        (this.closing && c.signal.aborted) ||
        (error as { code?: string })?.code === "STARTUP_SUPERSEDED";
      const status: StartupExecution["status"] = cancelled
        ? "cancelled"
        : failed
          ? "failed"
          : "completed";
      const message =
        error instanceof ToolRuntimeError
          ? error.message
          : "启动失败，请检查模块配置后重试";
      try {
        await this.repository.mutate((doc) => {
          const state = doc.tasks[d.id];
          if (state.execution?.id !== accepted.execution.id) return;
          state.execution = {
            ...accepted.execution,
            status,
            duration: Math.max(0, Date.now() - accepted.execution.startedAt),
            ...(status === "failed" ? { error: message } : {}),
          };
          if (state.revision === accepted.revision && !cancelled) {
            if (failed) {
              state.consecutiveFailures++;
              state.lastError = message;
              if (state.consecutiveFailures >= 3) {
                state.autoDisabled = true;
                state.enabled = false;
              }
            } else {
              state.consecutiveFailures = 0;
              delete state.lastError;
            }
            state.revision = randomUUID();
          }
        });
      } finally {
        await action.catch(() => {});
      }
    })();
    this.work.add(work);
    try {
      await work;
    } finally {
      this.work.delete(work);
      this.controllers.delete(c);
    }
  }
  async shutdown() {
    this.closing = true;
    for (const c of this.controllers)
      c.abort(new ToolRuntimeError("STARTUP_STOPPED", "应用正在退出"));
    await Promise.allSettled(this.work);
    await this.repository.shutdown();
  }
}
