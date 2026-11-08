// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { satisfies } from "compare-versions";
import { version as appVersion } from "../../../package.json";
import {
  applicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import {
  SidecarEngine,
  type SidecarSpec,
} from "../../background-runtime/host/sidecars";
import { defaultEnvironmentSettings } from "../../shared/runtime/environment";
import type {
  PluginCatalogEntry,
  PluginRuntimeEntry,
  PluginRuntimeSnapshot,
} from "../../shared/runtime/plugins";
import type {
  JsonValue,
  ToolArguments,
  ToolMethodDescriptor,
} from "../../shared/runtime/tools";
import {
  createSidecarHostContext,
  isPluginApiVersionSupported,
  requiresStrictPluginCompatibility,
} from "../../services/plugin-api-version";
import type {
  PluginOcrEngineContribution,
  PlatformKey,
} from "../../services/plugin-types";
import {
  assertArguments,
  assertJson,
  type ToolService,
  type ToolServiceScope,
  type ToolCallContext,
  ToolRuntimeError,
} from "../tools/types";
import { SidecarJobOwner, jobDefinition } from "./jobs";
import { BackendToolRegistry } from "../tools/registry";
import { PluginManagement } from "./management";
import {
  hash,
  parseDocument,
  pluginError,
  pluginId,
  readBytes,
} from "./catalog";

interface Loaded {
  signature: string;
  entry: PluginCatalogEntry;
  state: PluginRuntimeEntry;
  registered: boolean;
  scope?: ToolServiceScope;
  generation?: string;
  starting?: Promise<void>;
}
/** The process owner is the backend generation. Documents only observe snapshots. */
export class BackendPluginRuntime {
  readonly generation = randomUUID();
  private engine: SidecarEngine;
  private loaded = new Map<string, Loaded>();
  private queue: Promise<unknown> = Promise.resolve();
  private lifetime = new AbortController();
  private closing = false;
  private error?: string;
  private failures: PluginRuntimeEntry[] = [];
  private stopping?: Promise<void>;
  private jobs: SidecarJobOwner;
  private nativeWorker: string;
  private eventObservers = new Set<
    (
      id: string,
      generation: string,
      type: string,
      name: string | null,
      raw: string
    ) => void
  >();
  constructor(
    private root: string,
    private management: PluginManagement,
    private registry: BackendToolRegistry,
    private changed?: () => void,
    options?: {
      commandTimeoutMs?: number;
      shutdownGraceMs?: number;
      jobCancelGraceMs?: number;
      jobAckTimeoutMs?: number;
      nativeWorkerPath?: string;
    }
  ) {
    this.nativeWorker =
      options?.nativeWorkerPath ??
      path.join(
        path.dirname(process.argv[1] ?? process.execPath),
        "native-plugin-worker.cjs"
      );
    this.jobs = new SidecarJobOwner(
      options?.jobCancelGraceMs,
      options?.jobAckTimeoutMs
    );
    this.engine = new SidecarEngine({
      ...options,
      ownedProcessTree: true,
      forwardTarget: (source, target) => {
        const from = this.loaded.get(source)?.entry;
        const id = from?.devMode ? target + "-dev" : target;
        if (
          from?.manifest.type === "native" ||
          this.loaded.get(id)?.entry.manifest.type === "native"
        )
          pluginError(
            "PLUGIN_FORWARD_UNSUPPORTED",
            "原生插件请通过工具调用入口执行"
          );
        return id;
      },
      validateId: (id) => {
        pluginId(id);
        return id;
      },
      resolve: (args) => this.resolve(args),
      // Plugin stdout/stderr can carry secrets; only lifecycle state leaves this owner.
      emit: (_owner, name, payload) => {
        const event = payload as {
          plugin_id: string;
          generation_id?: string;
          event_type: string;
          event_name?: string | null;
          data: string;
        };
        if (name === "sidecar-resident-event" && event.generation_id) {
          this.jobs.receive(
            event.plugin_id,
            event.generation_id,
            event.event_type,
            event.event_name ?? null,
            event.data
          );
          for (const observer of this.eventObservers)
            observer(
              event.plugin_id,
              event.generation_id,
              event.event_type,
              event.event_name ?? null,
              event.data
            );
        }
        const current = this.loaded.get(event.plugin_id);
        if (
          current &&
          name === "sidecar-resident-event" &&
          event.event_type === "exit" &&
          !this.engine.residentGeneration(event.plugin_id) &&
          current.generation === event.generation_id &&
          !current.scope?.signal.aborted
        ) {
          current.generation = undefined;
          this.status(current, "failed", "插件进程已退出，可刷新后重试");
        }
      },
    });
  }
  private notify() {
    try {
      this.changed?.();
    } catch {
      /* Observers reconnect to the current snapshot. */
    }
  }
  private diagnostic(error: unknown, fallback: string) {
    return error instanceof ToolRuntimeError && error.code.startsWith("PLUGIN_")
      ? error.message
      : fallback;
  }
  private status(
    current: Loaded,
    status: PluginRuntimeEntry["status"],
    error?: string
  ) {
    current.state.status = status;
    if (error) current.state.error = error;
    else delete current.state.error;
    this.notify();
  }
  snapshot(): PluginRuntimeSnapshot {
    return {
      generation: this.generation,
      entries: structuredClone(
        [...this.loaded.values()].map((p) => p.state).concat(this.failures)
      ),
      ...(this.error ? { error: this.error } : {}),
    };
  }
  refresh(): Promise<PluginRuntimeSnapshot> {
    if (this.closing)
      pluginError("PLUGIN_RUNTIME_STOPPED", "插件运行服务正在退出");
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        this.lifetime.signal.throwIfAborted();
        try {
          await this.management.packageStore.retryRecovery();
          await this.reconcile();
          this.error = undefined;
        } catch (error) {
          if (this.closing) throw error;
          this.error = "插件运行配置暂时无法读取，请检查配置后刷新";
        }
        this.notify();
        return this.snapshot();
      });
    this.queue = task;
    return task;
  }
  mutatePackage<T>(
    id: string,
    action: () => Promise<T>,
    signal: AbortSignal
  ): Promise<T> {
    pluginId(id);
    if (this.closing)
      pluginError("PLUGIN_RUNTIME_STOPPED", "插件运行服务正在退出");
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        signal.throwIfAborted();
        this.lifetime.signal.throwIfAborted();
        const current = this.loaded.get(id);
        if (current) {
          await this.remove(current);
          this.loaded.delete(id);
        }
        try {
          return await action();
        } finally {
          if (!this.closing) {
            await this.reconcile();
            this.notify();
          }
        }
      });
    this.queue = task;
    return task;
  }
  private async resolve(args: Record<string, unknown>): Promise<SidecarSpec> {
    pluginId(args.pluginId);
    const current = this.loaded.get(args.pluginId);
    if (
      !current ||
      !["sidecar", "native"].includes(current.entry.manifest.type)
    )
      pluginError("PLUGIN_NOT_FOUND", "插件当前不可用，请刷新后重试");
    return this.artifact(current.entry, args.resident === true);
  }
  private async artifact(
    source: PluginCatalogEntry,
    resident = false
  ): Promise<SidecarSpec> {
    const { directory, entry } = await this.management.catalog.runtimeSource(
      source.id,
      source.revision
    );
    if (entry.manifest.type === "native") {
      await this.nativeLibrary(entry);
      const worker = await fs.stat(this.nativeWorker);
      if (!worker.isFile() || !worker.size)
        pluginError(
          "PLUGIN_HOST_INVALID",
          "原生插件运行组件缺失，请修复应用安装"
        );
      const dataDirectory = await applicationPath(
        this.root,
        `plugins-data/${entry.id}`
      );
      await fs.mkdir(dataDirectory, { recursive: true });
      return {
        id: entry.id,
        directory,
        executable: process.execPath,
        args: [this.nativeWorker],
        dataDirectory,
      };
    }
    const spec = entry.manifest.sidecar;
    if (spec?.startupParams !== undefined) assertArguments(spec.startupParams);
    const binary =
      spec?.executable[`${process.platform}-${process.arch}` as PlatformKey];
    if (!binary)
      pluginError(
        "PLUGIN_PLATFORM_UNSUPPORTED",
        "插件缺少当前系统的运行文件，请安装对应平台版本"
      );
    const executable = await applicationPath(
      directory,
      relativeApplicationPath(binary.replace(/\\/g, "/"))
    );
    const info = await fs.stat(executable);
    if (!info.isFile() || !info.size)
      pluginError(
        "PLUGIN_ARTIFACT_INVALID",
        "插件运行文件无效，请重新安装对应平台版本"
      );
    if (resident && spec?.resident !== true)
      pluginError("PLUGIN_MODE_INVALID", "插件未声明常驻运行模式");
    if (
      spec?.args !== undefined &&
      (!Array.isArray(spec.args) ||
        spec.args.some((s) => typeof s !== "string" || s.includes("\0")))
    )
      pluginError(
        "PLUGIN_MANIFEST_INVALID",
        "插件启动参数无效，请修复清单后刷新"
      );
    const dataDirectory = await applicationPath(
      this.root,
      `plugins-data/${entry.id}`
    );
    await fs.mkdir(dataDirectory, { recursive: true });
    return {
      id: entry.id,
      directory,
      executable,
      args: spec?.args ?? [],
      dataDirectory,
    };
  }
  private async nativeLibrary(entry: PluginCatalogEntry) {
    const source = await this.management.catalog.runtimeSource(
      entry.id,
      entry.revision
    );
    const relative =
      source.entry.manifest.native?.library[
        `${process.platform}-${process.arch}` as PlatformKey
      ];
    if (!relative)
      pluginError(
        "PLUGIN_PLATFORM_UNSUPPORTED",
        "插件缺少当前系统的原生库，请安装对应平台版本"
      );
    const filename = await applicationPath(
      source.directory,
      relativeApplicationPath(relative.replace(/\\/g, "/"))
    );
    const info = await fs.stat(filename);
    if (!info.isFile() || !info.size)
      pluginError(
        "PLUGIN_ARTIFACT_INVALID",
        "插件原生库无效，请重新安装对应平台版本"
      );
    return filename;
  }
  private isResident(entry: PluginCatalogEntry) {
    return (
      entry.manifest.type === "native" ||
      entry.manifest.sidecar?.resident === true
    );
  }
  private compatible(entry: PluginCatalogEntry) {
    for (const contribution of entry.manifest.contributions ?? [])
      if (contribution.type === "ocr-engine")
        jobDefinition(
          entry.manifest,
          (contribution as PluginOcrEngineContribution).method
        );
    const host = entry.manifest.host;
    if (!isPluginApiVersionSupported(host.apiVersion))
      pluginError(
        "PLUGIN_API_UNSUPPORTED",
        "插件需要更高版本的宿主 API，请升级应用后重试"
      );
    const platform = `${process.platform}-${process.arch}` as PlatformKey;
    if (host.platforms && !host.platforms.includes(platform))
      pluginError("PLUGIN_PLATFORM_UNSUPPORTED", "插件暂未支持当前系统");
    if (requiresStrictPluginCompatibility(host.apiVersion)) {
      let valid = false;
      try {
        valid =
          host.appVersion.trim() === "*" ||
          satisfies(appVersion.split("-")[0].split("+")[0], host.appVersion);
      } catch {
        /* Report a bounded compatibility diagnostic. */
      }
      if (!valid)
        pluginError(
          "PLUGIN_APP_UNSUPPORTED",
          "插件与当前应用版本不兼容，请检查插件要求"
        );
    }
  }
  private supported(entry: PluginCatalogEntry) {
    return (
      entry.manifest.type === "sidecar" || entry.manifest.type === "native"
    );
  }
  private async reconcile() {
    const catalog = await this.management.readCatalog();
    const policies = await this.management.readStates();
    const wanted = new Set(catalog.entries.map((p) => p.id));
    for (const [id, current] of this.loaded)
      if (!wanted.has(id)) {
        await this.remove(current);
        this.loaded.delete(id);
      }
    for (const entry of catalog.entries) {
      this.lifetime.signal.throwIfAborted();
      const enabled = policies.enabledStates[entry.id] ?? true;
      let current = this.loaded.get(entry.id);
      let signature: string;
      try {
        const settings =
          this.supported(entry) && enabled
            ? await this.management.readSettings(entry.id)
            : undefined;
        if (this.supported(entry) && enabled) {
          this.compatible(entry);
          await this.artifact(entry);
        }
        signature = hash([entry.revision, settings?.revision ?? null, enabled]);
      } catch (error) {
        if (current) await this.remove(current);
        current = {
          signature: "",
          entry,
          registered: false,
          state: {
            id: entry.id,
            enabled,
            status: "failed",
            error: this.diagnostic(
              error,
              "插件配置或运行文件暂时不可用，请检查后刷新"
            ),
          },
        };
        this.loaded.set(entry.id, current);
        this.notify();
        continue;
      }
      if (current?.signature === signature && current.state.status !== "failed")
        continue;
      if (current) await this.remove(current);
      current = {
        signature,
        entry,
        registered: false,
        state: {
          id: entry.id,
          sourceRevision: entry.revision,
          enabled,
          status: enabled ? "starting" : "disabled",
        },
      };
      this.loaded.set(entry.id, current);
      this.notify();
      if (!enabled) continue;
      if (!this.supported(entry)) {
        this.status(current, "pending", "此插件的后台运行支持正在接入");
        continue;
      }
      try {
        const service = this.service(current);
        await this.registry.registerFactory({
          id: `plugin:${entry.id}`,
          create: () => [service],
        });
        current.registered = true;
        if (!current.scope) this.status(current, "stopped");
      } catch {
        await this.engine.stopPlugin(entry.id);
        this.status(
          current,
          "failed",
          "插件启动失败，请检查清单、平台文件和启动配置后刷新"
        );
      }
    }
    // Failed manifests stay observable without becoming executable identities.
    this.failures = catalog.failures
      .filter((f) => !wanted.has(f.id))
      .map((f) => ({
        id: f.id,
        enabled: false,
        status: "failed",
        error: f.message,
      }));
  }

  private service(current: Loaded): ToolService {
    const { entry } = current;
    return {
      id: entry.id,
      name: entry.manifest.name,
      description: entry.manifest.description,
      methods: (entry.manifest.methods ?? []).map((method) => {
        // Only declared wire metadata enters the backend tool catalog.
        const metadata: ToolMethodDescriptor = {
          name: method.name,
          displayName: method.displayName,
          description: method.description,
          agentCallable: method.agentCallable === true,
          distributedExposed: method.distributedExposed === true,
          returnType: method.returnType,
          parameters: method.parameters.map((p) => ({
            name: p.name,
            type: p.type,
            required: p.required !== false,
            ...(p.description ? { description: p.description } : {}),
            ...(p.defaultValue !== undefined
              ? { defaultValue: p.defaultValue }
              : {}),
          })),
          ...(method.example ? { example: method.example } : {}),
          ...(method.executionMode
            ? { executionMode: method.executionMode }
            : {}),
          ...(method.asyncConfig ? { asyncConfig: method.asyncConfig } : {}),
          ...(method.protocolConfig
            ? { protocolConfig: method.protocolConfig }
            : {}),
        };
        // Optional fields are absent on the wire, never undefined JSON entries.
        if (metadata.displayName === undefined) delete metadata.displayName;
        if (metadata.description === undefined) delete metadata.description;
        return {
          metadata,
          completionBound: true,
          timeoutMs: jobDefinition(entry.manifest, method.name) ? null : 300000,
          summarizeRequest: () => null,
          invoke: (args, context) =>
            this.invoke(current, method.name, args, context),
        };
      }),
      initialize: async (scope) => {
        current.scope = scope;
        this.status(current, "starting");
        if (this.isResident(entry)) await this.resident(current, scope.signal);
        scope.signal.throwIfAborted();
        this.status(current, "running");
      },
      dispose: async () => {
        try {
          await this.engine.stopPlugin(entry.id);
        } finally {
          current.scope = undefined;
          current.generation = undefined;
          this.status(current, "stopped");
        }
      },
    };
  }
  private resident(current: Loaded, signal: AbortSignal): Promise<void> {
    if (
      current.generation &&
      this.engine.residentGeneration(current.entry.id) === current.generation
    )
      return Promise.resolve();
    if (current.starting) return current.starting;
    const active = AbortSignal.any([
      signal,
      this.lifetime.signal,
      AbortSignal.timeout(30000),
    ]);
    const task = (async () => {
      this.status(current, "starting");
      current.generation = (await this.engine.run(
        0,
        "sidecar_spawn_resident",
        { pluginId: current.entry.id },
        active
      )) as string;
      const spec =
        current.entry.manifest.type === "native"
          ? {
              startupMethod: "load",
              startupParams: {
                library: await this.nativeLibrary(current.entry),
              },
            }
          : current.entry.manifest.sidecar!;
      if (spec.startupMethod)
        this.response(
          await this.engine.run(
            0,
            "sidecar_send_command",
            {
              pluginId: current.entry.id,
              method: spec.startupMethod,
              params: {
                ...(spec.startupParams ?? {}),
                hostContext: createSidecarHostContext(),
              },
            },
            active
          )
        );
      active.throwIfAborted();
      if (
        this.engine.residentGeneration(current.entry.id) !== current.generation
      )
        throw new Error("Sidecar startup exited");
      this.status(current, "running");
    })()
      .catch(async (error) => {
        await this.engine.stopPlugin(current.entry.id);
        current.generation = undefined;
        if (!this.closing && !current.scope?.signal.aborted)
          this.status(current, "failed", "插件进程暂时不可用，请刷新后重试");
        throw error;
      })
      .finally(() => {
        current.starting = undefined;
      });
    current.starting = task;
    return task;
  }
  private response(raw: unknown): JsonValue {
    if (typeof raw !== "string")
      pluginError("PLUGIN_RESULT_INVALID", "插件返回了无效的响应");
    let response: unknown;
    try {
      response = JSON.parse(raw);
    } catch {
      pluginError("PLUGIN_RESULT_INVALID", "插件返回了无效的 JSON 响应");
    }
    assertArguments(response);
    if (response.type === "error")
      pluginError(
        "PLUGIN_CALL_FAILED",
        "插件执行失败，请检查插件运行配置后重试"
      );
    if (response.type !== "result")
      pluginError("PLUGIN_RESULT_INVALID", "插件响应缺少结果类型");
    const value = response.data ?? null;
    assertJson(value);
    return value;
  }
  private async environment() {
    const raw = await readBytes(
      this.root,
      "app-settings/settings.json",
      8 * 1024 ** 2
    );
    const document = raw ? parseDocument(raw) : {};
    const saved = document.environment ?? {};
    assertArguments(saved);
    // Pass only the public executable preferences, keeping unrelated application settings private.
    const result = structuredClone(defaultEnvironmentSettings);
    for (const key of ["ffmpegPath", "ffprobePath", "gitPath"] as const)
      if (typeof saved[key] === "string") result[key] = saved[key];
    for (const key of ["runtimes", "documentConverters"] as const) {
      const group = saved[key];
      if (group === undefined) continue;
      assertArguments(group);
      const target = result[key] as Record<string, string>;
      for (const field of Object.keys(target))
        if (typeof group[field] === "string") target[field] = group[field];
    }
    return result;
  }
  private async invoke(
    current: Loaded,
    method: string,
    params: ToolArguments,
    context: ToolCallContext
  ) {
    if (method === current.entry.manifest.sidecar?.startupMethod)
      params = { ...params, hostContext: { ...createSidecarHostContext() } };
    const active = AbortSignal.any([context.signal, this.lifetime.signal]);
    active.throwIfAborted();
    let unobserve = () => {};
    let observerFailure: unknown;
    try {
      if (current.entry.manifest.type === "native") {
        await this.resident(current, active);
        const settings = (await this.management.readSettings(current.entry.id))
          .values;
        const environment = await this.environment();
        const raw = await this.engine.run(
          0,
          "sidecar_send_command",
          {
            pluginId: current.entry.id,
            method: "invoke",
            params: {
              method,
              payload: JSON.stringify({
                method,
                params,
                settings,
                environment,
              }),
            },
          },
          active
        );
        return this.response(raw);
      }
      const definition = jobDefinition(current.entry.manifest, method);
      let jobGeneration: string | undefined;
      if (definition)
        return await this.jobs.run(
          current.entry.id,
          definition,
          method,
          params,
          { ...context, signal: active },
          {
            start: async () => {
              await this.resident(current, active);
              jobGeneration = current.generation!;
              return jobGeneration;
            },
            send: async (name, args, signal) => {
              if (
                this.engine.residentGeneration(current.entry.id) !==
                jobGeneration
              )
                pluginError(
                  "PLUGIN_JOB_GENERATION_CHANGED",
                  "OCR 插件进程已更新，请重试"
                );
              return this.response(
                await this.engine.run(
                  0,
                  "sidecar_send_command",
                  { pluginId: current.entry.id, method: name, params: args },
                  AbortSignal.any([signal, this.lifetime.signal])
                )
              );
            },
            stop: async () => {
              const currentGeneration = this.engine.residentGeneration(
                current.entry.id
              );
              if (currentGeneration && currentGeneration !== jobGeneration)
                return;
              await this.engine.stopPlugin(current.entry.id);
            },
          }
        );
      let raw: unknown;
      if (current.entry.manifest.sidecar?.resident) {
        await this.resident(current, active);
        active.throwIfAborted();
        const generation = current.generation;
        const events = (current.entry.manifest.contributions ?? [])
          .filter(
            (c): c is PluginOcrEngineContribution =>
              c.type === "ocr-engine" &&
              (c as PluginOcrEngineContribution).method === method &&
              (c as PluginOcrEngineContribution).capabilities
                ?.streamingResults === true
          )
          .map((c) => c.capabilities?.progressEvent);
        const observer = (
          id: string,
          source: string,
          type: string,
          name: string | null,
          text: string
        ) => {
          if (
            id !== current.entry.id ||
            source !== generation ||
            type !== "event" ||
            !events.includes(name ?? undefined) ||
            typeof params.streamId !== "string"
          )
            return;
          let value: ToolArguments;
          try {
            const frame = JSON.parse(text);
            assertArguments(frame);
            assertArguments(frame.data);
            value = frame.data;
          } catch {
            return;
          }
          if (
            value.streamId !== params.streamId ||
            !Array.isArray(value.results)
          )
            return;
          try {
            context.reportProgress("正在识别图片", undefined, value);
          } catch (error) {
            observerFailure = error;
            void this.engine.stopPlugin(id).catch(() => {});
          }
        };
        this.eventObservers.add(observer);
        unobserve = () => {
          this.eventObservers.delete(observer);
        };
        raw = await this.engine.run(
          0,
          "sidecar_send_command",
          { pluginId: current.entry.id, method, params },
          active
        );
      } else {
        const settings = (await this.management.readSettings(current.entry.id))
          .values;
        const environment = await this.environment();
        raw = await this.engine.run(
          0,
          "execute_sidecar",
          {
            request: {
              plugin_id: current.entry.id,
              input: JSON.stringify({
                method,
                params,
                settings,
                environment,
                ...(requiresStrictPluginCompatibility(
                  current.entry.manifest.host.apiVersion
                )
                  ? { hostContext: createSidecarHostContext() }
                  : {}),
              }),
            },
          },
          active
        );
      }
      return this.response(raw);
    } catch (error) {
      if (
        this.isResident(current.entry) &&
        !this.engine.residentGeneration(current.entry.id) &&
        !this.closing &&
        current.scope &&
        !current.scope.signal.aborted
      ) {
        current.generation = undefined;
        this.status(
          current,
          active.aborted ? "stopped" : "failed",
          active.aborted ? undefined : "插件进程暂时不可用，请刷新后重试"
        );
      }
      if (observerFailure) throw observerFailure;
      if (error instanceof ToolRuntimeError) throw error;
      active.throwIfAborted();
      pluginError(
        "PLUGIN_EXECUTION_FAILED",
        "插件调用未完成，请检查插件运行状态后重试"
      );
    } finally {
      unobserve();
    }
  }
  private async remove(current: Loaded) {
    if (current.registered)
      await this.registry.unregisterFactory(`plugin:${current.entry.id}`);
    else await this.engine.stopPlugin(current.entry.id);
    current.registered = false;
  }
  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      this.closing = true;
      this.lifetime.abort();
      await this.engine.shutdown();
      await this.queue.catch(() => {});
      for (const current of this.loaded.values()) await this.remove(current);
    })());
  }
}
