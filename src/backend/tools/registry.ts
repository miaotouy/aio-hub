// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { unavailableTool } from "./unavailable";
import {
  validateSettingsFields,
  validateToolSettings,
} from "./settings-schema";
import { isToolId } from "../../shared/runtime/tool-id";
import type { ToolMethod } from "./types";
import { ServiceScope } from "./scope";
import {
  ToolCleanupError,
  ToolRuntimeError,
  assertArguments,
  assertJson,
} from "./types";
import type {
  ToolCallContext,
  ToolLogger,
  ToolService,
  ToolServiceFactory,
} from "./types";
import type {
  JsonValue,
  ToolArguments,
  ToolDescriptor,
} from "../../shared/runtime/tools";
interface Entry {
  service: ToolService;
  methods?: ToolMethod[];
  scope?: ServiceScope;
  state: "stopped" | "starting" | "running" | "stopping";
  calls: Set<Promise<unknown>>;
}
/** Process-owned registry. No window can construct, replace or own a service. */
export class BackendToolRegistry {
  private entries = new Map<string, Entry>();
  private factories = new Map<string, { scope: ServiceScope; ids: string[] }>();
  private lifecycle: Promise<unknown> = Promise.resolve();
  private closing = false;
  private taskCalls = new Map<string, Set<Promise<unknown>>>();
  private availability?: Readonly<Record<string, { enabled: boolean }>>;
  constructor(private logger: ToolLogger) {}
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.lifecycle.catch(() => {}).then(action);
    this.lifecycle = task;
    return task;
  }
  private entry(id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry) throw unavailableTool(id);
    return entry;
  }
  private validateMethods(id: string, values: ToolMethod[]) {
    const methods = new Set<string>();
    for (const method of values) {
      if (
        (method.timeoutPolicy !== undefined &&
          method.timeoutPolicy !== "runtime" &&
          method.timeoutPolicy !== "domain") ||
        [method.defaultTimeoutMs, method.maxTimeoutMs].some(
          (value) =>
            value !== undefined &&
            (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647)
        ) ||
        (method.timeoutPolicy === "domain" &&
          (method.defaultTimeoutMs !== undefined ||
            method.maxTimeoutMs !== undefined))
      )
        throw new ToolRuntimeError("INVALID_TIMEOUT", "工具超时配置无效");
      const name = method.metadata.name;
      if (
        !name ||
        ["__proto__", "constructor", "prototype", "then"].includes(name) ||
        methods.has(name)
      )
        throw new ToolRuntimeError(
          "INVALID_METHOD",
          "工具方法标识无效或重复：" + id
        );
      assertJson(method.metadata);
      methods.add(name);
    }
  }
  private async add(services: ToolService[]): Promise<void> {
    if (this.closing)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
    const ids = new Set<string>();
    for (const service of services) {
      if (
        !isToolId(service.id) ||
        ids.has(service.id) ||
        this.entries.has(service.id)
      )
        throw new ToolRuntimeError(
          "DUPLICATE_TOOL",
          "工具标识无效或重复：" + service.id
        );
      ids.add(service.id);
      if (service.settingsFields)
        validateSettingsFields(service.settingsFields);
      if (service.defaultSettings) {
        assertArguments(service.defaultSettings);
        validateToolSettings(
          service.settingsFields ?? [],
          service.defaultSettings
        );
      }
      this.validateMethods(service.id, service.methods);
    }
    for (const service of services)
      this.entries.set(service.id, {
        service,
        state: "stopped",
        calls: new Set(),
      });
    const started: string[] = [];
    try {
      this.topological();
      if (this.availability) {
        this.validateAvailability(this.availability);
        for (const service of services)
          if (this.availability[service.id]?.enabled !== false)
            await this.startEntry(service.id, new Set(), started);
      }
    } catch (error) {
      for (const id of started.reverse())
        await this.stopEntry(id).catch((failure) =>
          this.logger.error("回收工具失败", failure)
        );
      for (const service of services) this.entries.delete(service.id);
      throw error;
    }
  }
  register(...services: ToolService[]): Promise<void> {
    return this.serial(() => this.add(services));
  }
  registerFactory(factory: ToolServiceFactory): Promise<void> {
    return this.serial(async () => {
      if (this.factories.has(factory.id))
        throw new ToolRuntimeError("DUPLICATE_FACTORY", "工具工厂已注册");
      const scope = new ServiceScope(this.logger);
      try {
        const services = await factory.create(scope);
        await this.add(services);
        this.factories.set(factory.id, {
          scope,
          ids: services.map((service) => service.id),
        });
      } catch (error) {
        await scope
          .dispose()
          .catch((failure) => this.logger.error("回收工具工厂失败", failure));
        throw error;
      }
    });
  }
  private async startEntry(
    id: string,
    visiting: Set<string>,
    started: string[]
  ) {
    const entry = this.entry(id);
    if (entry.state === "running") return;
    if (this.availability?.[id]?.enabled === false)
      throw new ToolRuntimeError(
        "TOOL_DISABLED",
        "依赖工具已停用：" + entry.service.name
      );
    if (visiting.has(id))
      throw new ToolRuntimeError("DEPENDENCY_CYCLE", "工具依赖形成循环：" + id);
    visiting.add(id);
    for (const dependency of entry.service.dependencies ?? [])
      await this.startEntry(dependency, visiting, started);
    visiting.delete(id);
    entry.state = "starting";
    const scope = new ServiceScope(this.logger);
    entry.scope = scope;
    if (entry.service.dispose) scope.defer(() => entry.service.dispose!());
    try {
      await entry.service.initialize?.(scope);
      await entry.service.start?.();
      entry.state = "running";
      started.push(id);
    } catch (error) {
      entry.state = "stopped";
      entry.scope = undefined;
      await scope
        .dispose()
        .catch((failure) => this.logger.error("回收初始化失败的工具", failure));
      throw error;
    }
  }
  private async stopEntry(id: string) {
    const entry = this.entry(id);
    if (entry.state === "stopped") return;
    entry.state = "stopping";
    // Abort resource users before tearing down their resources.
    const disposal = entry.scope;
    entry.scope = undefined;
    // Scope abort is synchronous; deferred resource cleanup waits for method leases below.
    let release!: () => void;
    const drained = new Promise<void>((resolve) => {
      release = resolve;
    });
    disposal?.defer(() => drained);
    const stopped = disposal?.dispose();
    await Promise.allSettled(entry.calls);
    release();
    try {
      await stopped;
    } finally {
      entry.state = "stopped";
    }
  }
  unregisterFactory(id: string): Promise<void> {
    return this.serial(async () => {
      const factory = this.factories.get(id);
      if (!factory) return;
      for (const entry of this.entries.values())
        if (
          !factory.ids.includes(entry.service.id) &&
          entry.service.dependencies?.some((dependency) =>
            factory.ids.includes(dependency)
          )
        )
          throw new ToolRuntimeError("TOOL_IN_USE", "请先移除依赖此工厂的服务");
      const ids = this.topological()
        .filter((tool) => factory.ids.includes(tool))
        .reverse();
      const errors: unknown[] = [];
      for (const tool of ids) {
        try {
          await this.stopEntry(tool);
        } catch (error) {
          errors.push(error);
        }
        this.entries.delete(tool);
      }
      try {
        await factory.scope.dispose();
      } catch (error) {
        errors.push(error);
      }
      this.factories.delete(id);
      if (errors.length) throw new ToolCleanupError(errors, "工具工厂清理失败");
    });
  }
  private topological(): string[] {
    const sorted: string[] = [],
      visited = new Set<string>(),
      visiting = new Set<string>();
    const visit = (id: string) => {
      if (visited.has(id)) return;
      if (visiting.has(id))
        throw new ToolRuntimeError(
          "DEPENDENCY_CYCLE",
          "工具依赖形成循环：" + id
        );
      visiting.add(id);
      for (const dependency of this.entry(id).service.dependencies ?? [])
        visit(dependency);
      visiting.delete(id);
      visited.add(id);
      sorted.push(id);
    };
    for (const id of this.entries.keys()) visit(id);
    return sorted;
  }
  validateAvailability(
    settings: Readonly<Record<string, { enabled: boolean }>>
  ) {
    this.topological();
    for (const { service } of this.entries.values()) {
      if (settings[service.id]?.enabled === false) continue;
      if (service.dependencies?.some((id) => settings[id]?.enabled === false))
        throw new ToolRuntimeError(
          "TOOL_IN_USE",
          "请先停用依赖此工具的服务：" + service.name
        );
    }
  }
  /** Load persisted policy before any initialize/start hook can produce effects. */
  configureAvailability(
    settings: Readonly<Record<string, { enabled: boolean }>>
  ): Promise<void> {
    return this.serial(async () => {
      if (this.closing)
        throw new ToolRuntimeError("RUNTIME_STOPPED", "后台工具服务正在退出");
      this.validateAvailability(settings);
      const order = this.topological();
      this.availability = structuredClone(settings);
      for (const id of [...order].reverse())
        if (settings[id]?.enabled === false) await this.stopEntry(id);
      const started: string[] = [];
      try {
        for (const id of order)
          if (settings[id]?.enabled !== false)
            await this.startEntry(id, new Set(), started);
      } catch (error) {
        for (const id of started.reverse())
          await this.stopEntry(id).catch((failure) =>
            this.logger.error("回收工具失败", failure)
          );
        throw error;
      }
    });
  }
  /** Refresh live domain providers under their resource leases. */
  async describe(
    id?: string | readonly string[],
    signal = new AbortController().signal,
    taskId?: string
  ): Promise<ToolDescriptor[]> {
    const entries =
      typeof id === "string"
        ? [this.entry(id)]
        : id
          ? [...new Set(id)].map((value) => this.entry(value))
          : [...this.entries.values()];
    await Promise.all(
      entries
        .filter(
          (entry) => entry.state === "running" && entry.service.getMethods
        )
        .map((entry) =>
          this.withLease(
            entry,
            signal,
            120000,
            async (active) => {
              const methods = await entry.service.getMethods!(active);
              active.throwIfAborted();
              this.validateMethods(entry.service.id, methods);
              entry.methods = methods;
            },
            taskId
          )
        )
    );
    signal.throwIfAborted();
    return this.list();
  }
  list(): ToolDescriptor[] {
    return [...this.entries.values()].map(({ service, state, methods }) => ({
      id: service.id,
      name: service.name,
      ...(service.description ? { description: service.description } : {}),
      enabled: state === "running",
      dependencies: [...(service.dependencies ?? [])],
      methods: structuredClone(
        (methods ?? service.methods).map((method) => method.metadata)
      ),
      hasContext: !!service.getExtraPromptContext,
      ...(service.settingsFields
        ? {
            settingsFields: service.settingsFields.map((field) => {
              const value = structuredClone(field);
              if (value.secret) delete value.defaultValue;
              return value;
            }),
          }
        : {}),
      ...(() => {
        const factory = [...this.factories].find(([, value]) =>
          value.ids.includes(service.id)
        );
        return factory ? { factoryId: factory[0] } : {};
      })(),
    }));
  }
  settingsFields(id: string) {
    return structuredClone(this.entry(id).service.settingsFields ?? []);
  }
  validateSettings(id: string, settings: ToolArguments) {
    validateToolSettings(this.settingsFields(id), settings);
  }
  prepare(
    id: string,
    name: string,
    args: ToolArguments,
    settings: Readonly<ToolArguments>,
    caller: "user" | "agent" | "protocol" | "distributed" = "user"
  ) {
    const entry = this.entry(id);
    if (this.closing || entry.state !== "running" || !entry.scope)
      throw new ToolRuntimeError(
        "TOOL_DISABLED",
        "工具已停用：" + entry.service.name
      );
    const method = (entry.methods ?? entry.service.methods).find(
      (method) => method.metadata.name === name
    );
    if (
      !method ||
      (caller !== "user" &&
        !method.metadata.agentCallable &&
        !(caller === "distributed" && method.metadata.distributedExposed))
    )
      throw new ToolRuntimeError("METHOD_NOT_ALLOWED", "工具方法未开放调用");
    assertArguments(args);
    const effective = structuredClone({
      ...entry.service.defaultSettings,
      ...settings,
      ...args,
    });
    for (const parameter of method.metadata.parameters) {
      if (
        effective[parameter.name] === undefined &&
        parameter.defaultValue !== undefined
      )
        effective[parameter.name] = structuredClone(parameter.defaultValue);
      if (caller !== "user" && typeof effective[parameter.name] === "string") {
        const value = (effective[parameter.name] as string).trim();
        if (parameter.type === "boolean") {
          if (!["true", "false"].includes(value.toLowerCase()))
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "布尔参数无效：" + parameter.name
            );
          effective[parameter.name] = value.toLowerCase() === "true";
        } else if (parameter.type === "number") {
          const number = value ? Number(value) : NaN;
          if (!Number.isFinite(number))
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "数字参数无效：" + parameter.name
            );
          effective[parameter.name] = number;
        } else if (parameter.type === "array" || parameter.type === "object") {
          let parsed: unknown;
          try {
            parsed = JSON.parse(value);
          } catch {
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "JSON 参数无效：" + parameter.name
            );
          }
          assertJson(parsed);
          if (
            parameter.type === "array"
              ? !Array.isArray(parsed)
              : !parsed || typeof parsed !== "object" || Array.isArray(parsed)
          )
            throw new ToolRuntimeError(
              "INVALID_ARGUMENTS",
              "JSON 参数类型无效：" + parameter.name
            );
          effective[parameter.name] = parsed;
        }
      }
      if (parameter.required && effective[parameter.name] === undefined)
        throw new ToolRuntimeError(
          "MISSING_ARGUMENT",
          "缺少工具参数：" + parameter.name
        );
    }
    validateToolSettings(
      entry.service.settingsFields ?? [],
      effective,
      caller !== "user"
    );
    return { metadata: structuredClone(method.metadata), args: effective };
  }
  async reserveRequest(
    id: string,
    name: string,
    args: ToolArguments,
    taskId: string
  ) {
    const entry = this.entry(id);
    const method = (entry.methods ?? entry.service.methods).find(
      (method) => method.metadata.name === name
    );
    return method?.reserveRequest?.(structuredClone(args), taskId);
  }
  async summarizeRequest(
    id: string,
    name: string,
    args: ToolArguments
  ): Promise<ToolArguments | null | undefined> {
    const method = (
      this.entry(id).methods ?? this.entry(id).service.methods
    ).find((method) => method.metadata.name === name);
    if (!method?.summarizeRequest) return undefined;
    const summary = await method.summarizeRequest(structuredClone(args));
    if (summary !== null) {
      assertArguments(summary);
      if (Buffer.byteLength(JSON.stringify(summary)) > 16384)
        throw new ToolRuntimeError(
          "INVALID_REQUEST_SUMMARY",
          "工具操作摘要过大"
        );
    }
    return structuredClone(summary);
  }
  async execute(
    id: string,
    name: string,
    args: ToolArguments,
    context: ToolCallContext,
    caller: "user" | "agent" | "protocol" | "distributed" = "user"
  ): Promise<JsonValue> {
    const entry = this.entry(id);
    await this.describe(id, context.signal, context.taskId);
    const prepared = this.prepare(id, name, args, context.settings, caller);
    const method = (entry.methods ?? entry.service.methods).find(
      (method) => method.metadata.name === name
    )!;
    return this.withLease(
      entry,
      context.signal,
      method.timeoutPolicy === "domain"
        ? null
        : Math.min(
            method.defaultTimeoutMs ?? context.timeoutMs ?? 30000,
            method.maxTimeoutMs ?? Infinity
          ),
      async (signal, pauseTimeout) => {
        if (method.resolveArguments) {
          prepared.args = method.resolveArguments(prepared.args, context);
          assertArguments(prepared.args);
        }
        let references;
        if (context.beforeInvoke) {
          const resume = pauseTimeout();
          try {
            await context.beforeInvoke(
              prepared.args,
              prepared.metadata,
              signal,
              method.checkAccess &&
                (() =>
                  method.checkAccess!(prepared.args, { ...context, signal }))
            );
            if (!method.waitsAfterApproval)
              references = await context.waitForTurn?.(signal);
          } finally {
            resume();
          }
        }
        signal.throwIfAborted();
        const result = await method.invoke(prepared.args, {
          ...context,
          ...references,
          signal,
          async requestApproval(prompt, approvalSignal, manualOnly) {
            const resume = pauseTimeout();
            try {
              await context.requestApproval(prompt, approvalSignal, manualOnly);
            } finally {
              resume();
            }
          },
        });
        assertJson(result);
        return structuredClone(result);
      },
      context.taskId,
      method.completionBound
    );
  }
  /** Internal domain extensions share the service lifetime and wait for physical completion. */
  runInServiceScope<T>(
    id: string,
    signal: AbortSignal,
    invoke: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    return this.withLease(
      this.entry(id),
      signal,
      300000,
      invoke,
      undefined,
      true
    );
  }
  private async withLease<T>(
    entry: Entry,
    signal: AbortSignal,
    timeoutMs: number | null,
    invoke: (signal: AbortSignal, pauseTimeout: () => () => void) => Promise<T>,
    taskId?: string,
    completionBound = false
  ): Promise<T> {
    if (this.closing || entry.state !== "running" || !entry.scope)
      throw new ToolRuntimeError(
        "TOOL_DISABLED",
        "工具已停用：" + entry.service.name
      );
    const controller = new AbortController();
    const signals = [entry.scope.signal, signal];
    const abort = () =>
      controller.abort(signals.find((signal) => signal.aborted)?.reason);
    for (const signal of signals)
      signal.addEventListener("abort", abort, { once: true });
    if (signals.some((signal) => signal.aborted)) abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let remaining = timeoutMs;
    let started = Date.now(),
      pauses = 0,
      settled = false;
    const expire = () =>
      controller.abort(
        new ToolRuntimeError("TOOL_TIMEOUT", "工具执行超时，已请求停止")
      );
    const arm = () => {
      if (remaining === null || controller.signal.aborted || settled) return;
      if (remaining <= 0) expire();
      else {
        started = Date.now();
        timer = setTimeout(expire, remaining);
      }
    };
    const pauseTimeout = () => {
      if (pauses++ === 0 && remaining !== null) {
        if (timer !== undefined) clearTimeout(timer);
        remaining = Math.max(0, remaining - (Date.now() - started));
        if (remaining === 0) expire();
      }
      let resumed = false;
      return () => {
        if (!resumed) {
          resumed = true;
          if (--pauses === 0) arm();
        }
      };
    };
    arm();
    let unwatch = () => {};
    const interrupted = completionBound
      ? undefined
      : new Promise<never>((_resolve, reject) => {
          const stop = () =>
            reject(
              controller.signal.reason ??
                new ToolRuntimeError("TOOL_CANCELLED", "工具调用已停止")
            );
          controller.signal.addEventListener("abort", stop, { once: true });
          unwatch = () => controller.signal.removeEventListener("abort", stop);
          if (controller.signal.aborted) stop();
        });
    const task = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted();
      const result = await invoke(controller.signal, pauseTimeout);
      controller.signal.throwIfAborted();
      return result;
    });
    entry.calls.add(task);
    const taskCalls = taskId
      ? (this.taskCalls.get(taskId) ?? new Set<Promise<unknown>>())
      : undefined;
    if (taskId && taskCalls) {
      taskCalls.add(task);
      this.taskCalls.set(taskId, taskCalls);
    }
    const onSettled = () => {
      settled = true;
      entry.calls.delete(task);
      if (taskId && taskCalls) {
        taskCalls.delete(task);
        if (!taskCalls.size) this.taskCalls.delete(taskId);
      }
      if (timer !== undefined) clearTimeout(timer);
      unwatch();
      for (const signal of signals) signal.removeEventListener("abort", abort);
    };
    void task.then(onSettled, onSettled);
    return interrupted ? Promise.race([task, interrupted]) : task;
  }
  /** Cancellation reports promptly; parent disposal can separately await this task's actual leases. */
  async drainTask(taskId: string): Promise<void> {
    await Promise.allSettled(this.taskCalls.get(taskId) ?? []);
  }
  async query(
    id: string,
    name: string,
    args: ToolArguments,
    context: ToolCallContext
  ) {
    await this.describe(id, context.signal, context.taskId);
    const method = (
      this.entry(id).methods ?? this.entry(id).service.methods
    ).find((method) => method.metadata.name === name);
    if (method?.kind !== "query")
      throw new ToolRuntimeError(
        "METHOD_NOT_ALLOWED",
        "此方法需要提交工具任务"
      );
    return this.execute(id, name, args, context);
  }
  async getExtraPromptContext(
    id: string,
    settings: ToolArguments,
    signal: AbortSignal,
    sessionId?: string,
    sharedWorkspace?: boolean
  ): Promise<string> {
    const entry = this.entry(id);
    assertArguments(settings);
    return this.withLease(entry, signal, 30000, async (signal) => {
      const result =
        (await entry.service.getExtraPromptContext?.(
          structuredClone({ ...entry.service.defaultSettings, ...settings }),
          signal,
          sessionId,
          sharedWorkspace
        )) ?? "";
      if (typeof result !== "string")
        throw new ToolRuntimeError("INVALID_VALUE", "工具上下文需要文本");
      return result;
    });
  }
  shutdown(): Promise<void> {
    this.closing = true;
    return this.serial(async () => {
      const errors: unknown[] = [];
      for (const id of this.topological().reverse()) {
        try {
          await this.stopEntry(id);
        } catch (error) {
          errors.push(error);
        }
      }
      for (const factory of [...this.factories.values()].reverse()) {
        try {
          await factory.scope.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      this.factories.clear();
      this.entries.clear();
      if (errors.length) throw new ToolCleanupError(errors, "后台工具清理失败");
    });
  }
}
