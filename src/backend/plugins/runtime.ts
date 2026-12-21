// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { satisfies } from "compare-versions";
import { version as appVersion } from "../../../package.json";
import {
  containedApplicationPath,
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
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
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
  validateArguments,
  type ToolService,
  type ToolServiceScope,
  type ToolCallContext,
  ToolRuntimeError,
} from "../tools/types";
import { SidecarJobOwner, jobDefinition } from "./jobs";
import { BackendPluginContext } from "./context";
import { pluginMethods } from "./methods";
import { BackendToolRegistry } from "../tools/registry";
import { PluginManagement } from "./management";
import {
  hash,
  parseDocument,
  pluginError,
  pluginId,
  readBytes,
} from "./catalog";

import type {
  ContextProcessor,
  PipelineContext,
} from "../../shared/chat/pipeline/types";
import {
  pluginChatDescriptor,
  type PluginChatProcessorRegistration,
} from "../../shared/runtime/plugin-chat";
import {
  pluginChatSnapshot,
  commitPluginChat,
  readPluginChatTransfer,
  writePluginChatTransfer,
} from "../../background-runtime/host/plugin-chat-transfer";
import { ContextDependencyError } from "../../shared/chat/context-errors";

import {
  normalizePluginChatSettings,
  type PluginChatSettingsSection,
} from "../../shared/runtime/plugin-chat-settings";

interface Loaded {
  signature: string;
  entry: PluginCatalogEntry;
  state: PluginRuntimeEntry;
  registered: boolean;
  scope?: ToolServiceScope;
  generation?: string;
  starting?: Promise<void>;
  context?: BackendPluginContext;
  stopping?: Promise<void>;
  processors?: PluginChatProcessorRegistration[];
  chatSettings?: PluginChatSettingsSection[];
}
/** The process owner is the backend generation. Documents only observe snapshots. */
export class BackendPluginRuntime {
  readonly generation = randomUUID();
  private engine: SidecarEngine;
  private loaded = new Map<string, Loaded>();
  private queue: Promise<unknown> = Promise.resolve();
  private lifecycleWork = 0;
  private invocations = 0;
  private fileFrozen = false;
  private reloadRequired = false;
  private archive = new RepositoryOwnerScope(
    () => this.fileFrozen || this.lifecycleWork > 0 || this.hasPhysicalWork(),
    "REPOSITORY_PLUGINS_ACTIVE",
    "请等待插件操作完成，并停用常驻插件后再导入配置"
  );
  private hasPhysicalWork() {
    return (
      this.invocations > 0 ||
      [...this.loaded.values()].some(
        (c) =>
          c.starting || c.stopping || this.engine.residentGeneration(c.entry.id)
      )
    );
  }
  private assertExecutionAvailable() {
    this.archive.assertAvailable();
    if (this.fileFrozen)
      pluginError(
        "REPOSITORY_SNAPSHOT_BUSY",
        "配置备份正在读取插件文件，请稍后重试"
      );
  }
  async withRepositoryRestore<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await this.archive.restore(action);
    } finally {
      // File scopes and the tool transaction have released, including compensated imports.
      if (this.reloadRequired && !this.closing) await this.refresh();
    }
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean): Promise<T> {
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        this.fileFrozen = true;
        const paused: Loaded[] = [];
        try {
          if (!restoring) {
            if (
              this.invocations > 0 ||
              [...this.loaded.values()].some((c) => c.starting || c.stopping)
            )
              pluginError(
                "REPOSITORY_PLUGINS_ACTIVE",
                "插件任务正在执行，请等待完成后再备份配置"
              );
            // Keep factories and saved availability intact; freeze the files only
            // after idle residents have exited and drained their context writes.
            for (const current of this.loaded.values()) {
              if (!this.engine.residentGeneration(current.entry.id)) continue;
              paused.push(current);
              current.generation = undefined;
              await this.stop(current);
              this.status(current, "stopped");
            }
          }
          if (restoring) {
            // Availability reload eagerly starts services after the file scope returns.
            this.reloadRequired = true;
            for (const current of this.loaded.values())
              await this.remove(current);
            this.loaded.clear();
          }
          return await this.management.archiveScope(action, restoring);
        } finally {
          if (restoring) this.reloadRequired = true;
          this.fileFrozen = false;
          // The file owner has released its locks, including failed captures.
          // resident() publishes startup failures through the normal plugin state.
          await Promise.allSettled(
            paused
              .filter(
                (c) => !this.closing && c.scope && !c.scope.signal.aborted
              )
              .map((c) => this.resident(c, c.scope!.signal))
          );
        }
      });
    this.queue = task;
    return task;
  }
  private retainLifecycle<T>(task: Promise<T>) {
    this.lifecycleWork++;
    void task
      .finally(() => {
        this.lifecycleWork--;
      })
      .catch(() => {});
    this.queue = task;
    return task;
  }
  private lifetime = new AbortController();
  private closing = false;
  private error?: string;
  private failures: PluginRuntimeEntry[] = [];
  private stopping?: Promise<void>;
  private jobs: SidecarJobOwner;
  private nativeWorker: string;
  private javascriptWorker: string;
  private chatTransfersReady?: Promise<void>;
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
      javascriptWorkerPath?: string;
    }
  ) {
    this.nativeWorker =
      options?.nativeWorkerPath ??
      path.join(
        path.dirname(process.argv[1] ?? process.execPath),
        "native-plugin-worker.cjs"
      );
    this.javascriptWorker =
      options?.javascriptWorkerPath ??
      path.join(
        path.dirname(process.argv[1] ?? process.execPath),
        "javascript-plugin-worker.cjs"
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
          from?.manifest.type !== "sidecar" ||
          (this.loaded.has(id) &&
            this.loaded.get(id)?.entry.manifest.type !== "sidecar")
        )
          pluginError(
            "PLUGIN_FORWARD_UNSUPPORTED",
            "此插件请通过工具调用入口执行"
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
          if (
            event.event_type === "event" &&
            event.event_name === "plugin_methods"
          )
            this.receiveMethods(
              event.plugin_id,
              event.generation_id,
              event.data
            );
          if (
            event.event_type === "event" &&
            event.event_name === "plugin_context"
          )
            this.receiveContext(
              event.plugin_id,
              event.generation_id,
              event.data
            );
          if (
            event.event_type === "event" &&
            event.event_name === "plugin_processors"
          )
            this.receiveProcessors(
              event.plugin_id,
              event.generation_id,
              event.data
            );
          if (
            event.event_type === "event" &&
            event.event_name === "plugin_chat_settings"
          )
            this.receiveChatSettings(
              event.plugin_id,
              event.generation_id,
              event.data
            );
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
          current.processors = [];
          current.chatSettings = [];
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
        [...this.loaded.values()]
          .map<PluginRuntimeEntry>((p) => ({
            ...p.state,
            chatSettings:
              p.state.status === "running" &&
              p.registered &&
              !p.stopping &&
              !p.scope?.signal.aborted &&
              p.generation === this.engine.residentGeneration(p.entry.id)
                ? (p.chatSettings ?? [])
                : [],
          }))
          .concat(this.failures)
      ),
      ...(this.error ? { error: this.error } : {}),
    };
  }
  refresh(): Promise<PluginRuntimeSnapshot> {
    this.archive.assertAvailable();
    if (this.closing)
      pluginError("PLUGIN_RUNTIME_STOPPED", "插件运行服务正在退出");
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        this.lifetime.signal.throwIfAborted();
        try {
          if (this.reloadRequired) {
            for (const current of this.loaded.values())
              await this.remove(current);
            this.loaded.clear();
            this.failures = [];
            this.reloadRequired = false;
          }
          await this.prepareChatTransfers();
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
    return this.retainLifecycle(task);
  }
  mutatePackage<T>(
    id: string,
    action: () => Promise<T>,
    signal: AbortSignal
  ): Promise<T> {
    pluginId(id);
    this.archive.assertAvailable();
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
    return this.retainLifecycle(task);
  }
  private async resolve(args: Record<string, unknown>): Promise<SidecarSpec> {
    pluginId(args.pluginId);
    const current = this.loaded.get(args.pluginId);
    if (
      !current ||
      !["sidecar", "native", "javascript"].includes(current.entry.manifest.type)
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
    if (
      entry.manifest.type === "native" ||
      entry.manifest.type === "javascript"
    ) {
      if (entry.manifest.type === "native") await this.nativeLibrary(entry);
      else await this.javascriptEntry(entry);
      const workerPath =
        entry.manifest.type === "native"
          ? this.nativeWorker
          : this.javascriptWorker;
      const worker = await fs.stat(workerPath);
      if (!worker.isFile() || !worker.size)
        pluginError("PLUGIN_HOST_INVALID", "插件运行组件缺失，请修复应用安装");
      const dataDirectory = applicationPath(
        this.root,
        `plugins-data/${entry.id}`
      );
      await fs.mkdir(dataDirectory, { recursive: true });
      return {
        id: entry.id,
        directory,
        executable: process.execPath,
        args: [workerPath],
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
    const executable = await containedApplicationPath(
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
    const dataDirectory = applicationPath(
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
  private async javascriptEntry(entry: PluginCatalogEntry) {
    const source = await this.management.catalog.runtimeSource(
      entry.id,
      entry.revision
    );
    const main = source.entry.manifest.main;
    if (!main)
      pluginError(
        "PLUGIN_ENTRY_INVALID",
        "JavaScript 插件缺少 main 入口，请更新插件清单"
      );
    const relative = relativeApplicationPath(
      main.replace(/\\/g, "/").replace(/^\.\//, "")
    );
    let filename = await containedApplicationPath(source.directory, relative);
    // Legacy package builds can retain a TS manifest while shipping the compiled JS peer.
    if (
      relative.endsWith(".ts") &&
      !(await fs.stat(filename).catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }))
    )
      filename = await containedApplicationPath(
        source.directory,
        relative.slice(0, -3) + ".js"
      );
    const info = await fs.stat(filename);
    if (!info.isFile() || !info.size)
      pluginError(
        "PLUGIN_ENTRY_INVALID",
        "JavaScript 插件入口无效，请检查安装文件"
      );
    return filename;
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
    const filename = await containedApplicationPath(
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
      entry.manifest.type === "javascript" ||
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
        const settings = enabled
          ? await this.management.readSettings(entry.id)
          : undefined;
        if (enabled) {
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
      try {
        const service = this.service(current);
        await this.registry.registerFactory({
          id: `plugin:${entry.id}`,
          create: () => [service],
        });
        current.registered = true;
        if (entry.manifest.type === "javascript")
          await this.registry.describe(entry.id);
        if (!current.scope) this.status(current, "stopped");
      } catch (error) {
        await this.remove(current);
        this.status(
          current,
          "failed",
          this.diagnostic(
            error,
            "插件启动失败，请检查入口、平台文件和启动配置后刷新"
          )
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
      methods: this.methods(current, entry.manifest.methods ?? []),
      ...(entry.manifest.type === "javascript"
        ? {
            getMethods: async (signal: AbortSignal) => {
              this.assertExecutionAvailable();
              try {
                await this.resident(current, signal);
              } catch (error) {
                signal.throwIfAborted();
                current.state.methods = [];
                this.status(
                  current,
                  "failed",
                  this.diagnostic(
                    error,
                    "插件方法目录暂不可用，请刷新插件后重试"
                  )
                );
              }
              return this.methods(current, current.state.methods ?? []);
            },
          }
        : {}),
      initialize: async (scope) => {
        this.assertExecutionAvailable();
        current.scope = scope;
        this.status(current, "starting");
        if (this.isResident(entry)) await this.resident(current, scope.signal);
        scope.signal.throwIfAborted();
        this.status(current, "running");
      },
      dispose: async () => {
        try {
          await this.stop(current);
        } finally {
          current.scope = undefined;
          current.generation = undefined;
          this.status(current, "stopped");
        }
      },
    };
  }
  private methods(current: Loaded, values: unknown) {
    return pluginMethods(
      values,
      current.entry.manifest.type === "javascript"
    ).map((metadata) => ({
      metadata,
      kind: current.entry.manifest.methods?.find(
        (m) => m.name === metadata.name
      )?.kind,
      completionBound: true,
      ...(jobDefinition(current.entry.manifest, metadata.name)
        ? { timeoutPolicy: "domain" as const }
        : { defaultTimeoutMs: 300000 }),
      summarizeRequest: () => null,
      invoke: (args: ToolArguments, context: ToolCallContext) =>
        this.invoke(current, metadata.name, args, context),
    }));
  }
  private receiveMethods(id: string, generation: string, raw: string) {
    const current = this.loaded.get(id);
    if (
      current?.entry.manifest.type !== "javascript" ||
      current.generation !== generation ||
      this.engine.residentGeneration(id) !== generation
    )
      return;
    try {
      const frame: unknown = JSON.parse(raw);
      assertArguments(frame);
      assertArguments(frame.data);
      if (frame.data.invalid)
        pluginError(
          "PLUGIN_METADATA_INVALID",
          "插件方法目录无效，请修复插件后刷新"
        );
      const methods = this.methods(current, frame.data.methods).map(
        (m) => m.metadata
      );
      if (JSON.stringify(methods) !== JSON.stringify(current.state.methods)) {
        current.state.methods = methods;
        this.notify();
      }
    } catch (error) {
      current.state.methods = [];
      this.status(
        current,
        "failed",
        this.diagnostic(error, "插件方法目录无效，请修复插件后刷新")
      );
    }
  }
  private prepareChatTransfers() {
    return (this.chatTransfersReady ??= (async () => {
      const relative = "runtime/plugin-chat";
      await fs.mkdir(applicationPath(this.root, relative), {
        recursive: true,
        mode: 0o700,
      });
      // The desktop host grants one backend ownership of this application root.
      // Reclaim only our generated calls left by a previous backend crash.
      for (const entry of await fs.readdir(
        applicationPath(this.root, relative),
        { withFileTypes: true }
      )) {
        if (entry.isDirectory() && /^call-[a-zA-Z0-9]{6}$/.test(entry.name))
          await fs.rm(applicationPath(this.root, relative + "/" + entry.name), {
            recursive: true,
            force: true,
          });
      }
    })().catch((error) => {
      this.chatTransfersReady = undefined;
      throw error;
    }));
  }
  contextProcessors(): ContextProcessor[] {
    return [...this.loaded.values()].flatMap((current) => {
      if (
        current.state.status !== "running" ||
        current.stopping ||
        !current.registered ||
        current.scope?.signal.aborted ||
        !current.generation ||
        this.engine.residentGeneration(current.entry.id) !== current.generation
      )
        return [];
      const generation = current.generation;
      return (current.processors ?? []).map((registration) => ({
        ...structuredClone(registration.descriptor),
        execute: (context: PipelineContext) =>
          this.processContext(current, generation, registration, context),
      }));
    });
  }
  /** Await already-dispatched startup/refresh without restarting a busy plugin for discovery. */
  async contextReady(signal?: AbortSignal) {
    await this.queue.catch(() => {});
    signal?.throwIfAborted();
  }
  private setProcessors(current: Loaded, registrations: unknown) {
    if (!Array.isArray(registrations) || registrations.length > 128)
      throw new Error("插件处理器目录无效");
    const ids = new Set<string>();
    const parsed = registrations.map((item) => {
      assertArguments(item);
      if (
        typeof item.token !== "string" ||
        item.token.length > 128 ||
        !item.token
      )
        throw new Error("插件处理器代际无效");
      const descriptor = pluginChatDescriptor(item.descriptor);
      validateArguments(descriptor);
      if (
        ids.has(descriptor.id) ||
        [...this.loaded.values()].some(
          (other) =>
            other !== current &&
            other.processors?.some((p) => p.descriptor.id === descriptor.id)
        )
      )
        throw new Error("插件处理器标识重复，请为处理器使用插件专属标识");
      ids.add(descriptor.id);
      return { token: item.token, descriptor };
    });
    if (JSON.stringify(parsed) !== JSON.stringify(current.processors)) {
      current.processors = parsed;
      this.notify();
    }
  }
  chatSettingsCatalogue() {
    return this.snapshot()
      .entries.filter((entry) => entry.chatSettings?.length)
      .map((entry) => ({ pluginId: entry.id, sections: entry.chatSettings! }));
  }
  private setChatSettings(current: Loaded, values: unknown) {
    const parsed = normalizePluginChatSettings(current.entry.id, values);
    if (JSON.stringify(parsed) !== JSON.stringify(current.chatSettings)) {
      current.chatSettings = parsed;
      this.notify();
    }
  }
  private receiveChatSettings(id: string, generation: string, raw: string) {
    const current = this.loaded.get(id);
    if (
      !current ||
      current.stopping ||
      current.scope?.signal.aborted ||
      current.entry.manifest.type !== "javascript" ||
      current.generation !== generation ||
      this.engine.residentGeneration(id) !== generation
    )
      return;
    try {
      this.setChatSettings(current, JSON.parse(raw).data);
    } catch {
      current.chatSettings = [];
      this.status(current, "failed", "插件聊天设置声明无效，请修复后刷新");
    }
  }
  private receiveProcessors(id: string, generation: string, raw: string) {
    const current = this.loaded.get(id);
    if (
      !current ||
      current.stopping ||
      current.scope?.signal.aborted ||
      current.entry.manifest.type !== "javascript" ||
      current.generation !== generation ||
      this.engine.residentGeneration(id) !== generation
    )
      return;
    try {
      const frame = JSON.parse(raw);
      this.setProcessors(current, frame.data);
    } catch {
      current.processors = [];
      this.status(current, "failed", "插件上下文处理器目录无效，请修复后刷新");
    }
  }
  private async processContext(
    current: Loaded,
    generation: string,
    registration: PluginChatProcessorRegistration,
    context: PipelineContext
  ) {
    const check = () => {
      if (
        this.closing ||
        this.loaded.get(current.entry.id) !== current ||
        current.state.status !== "running" ||
        this.engine.residentGeneration(current.entry.id) !== generation ||
        current.generation !== generation ||
        !current.processors?.some(
          (p) =>
            p.descriptor.id === registration.descriptor.id &&
            p.token === registration.token
        )
      )
        throw new ContextDependencyError(
          "插件上下文处理器已变化，请重新发起请求"
        );
    };
    const signal = context.signal ?? this.lifetime.signal;
    check();
    this.assertExecutionAvailable();
    this.invocations++;
    try {
      await this.registry.runInServiceScope(
        current.entry.id,
        signal,
        async (active) => {
          check();
          const exchange = "runtime/plugin-chat";
          await fs.mkdir(applicationPath(this.root, exchange), {
            recursive: true,
            mode: 0o700,
          });
          const directory = await fs.mkdtemp(
            path.join(applicationPath(this.root, exchange), "call-")
          );
          const relative = relativeApplicationPath(
            path.relative(this.root, directory).split(path.sep).join("/")
          );
          const input = path.join(directory, "input.json"),
            output = path.join(directory, "output.json");
          const owner = current.context;
          try {
            const snapshot = pluginChatSnapshot(context);
            await writePluginChatTransfer(input, snapshot);
            active.throwIfAborted();
            check();
            this.response(
              await this.engine.run(
                0,
                "sidecar_send_command",
                {
                  pluginId: current.entry.id,
                  method: "process_context",
                  params: {
                    processorId: registration.descriptor.id,
                    token: registration.token,
                    input,
                    output,
                    taskId: randomUUID(),
                  },
                },
                active
              )
            );
            const result = await readPluginChatTransfer(
              applicationPath(this.root, relative + "/output.json")
            );
            active.throwIfAborted();
            check();
            commitPluginChat(
              context,
              result,
              new Set(snapshot.sharedData.keys())
            );
          } finally {
            await owner?.idle();
            await fs.rm(applicationPath(this.root, relative), {
              recursive: true,
              force: true,
            });
          }
        }
      );
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof ContextDependencyError ||
        (error instanceof Error && error.name === "AbortError")
      )
        throw error;
      throw new ContextDependencyError(
        "插件上下文处理失败，请检查插件状态后重新发起请求",
        { cause: error }
      );
    } finally {
      this.invocations--;
    }
  }
  private receiveContext(id: string, generation: string, raw: string) {
    const current = this.loaded.get(id),
      owner = current?.context;
    if (
      !owner ||
      current?.entry.manifest.type !== "javascript" ||
      this.engine.residentGeneration(id) !== generation
    )
      return;
    let data: ToolArguments;
    try {
      const frame: unknown = JSON.parse(raw);
      assertArguments(frame);
      assertArguments(frame.data);
      data = frame.data;
      if (
        !Number.isSafeInteger(data.requestId) ||
        typeof data.method !== "string"
      )
        return;
      assertArguments(data.args);
    } catch {
      return;
    }
    const result = Promise.resolve().then(() =>
      owner.run(data.method as string, data.args as ToolArguments)
    );
    void (async () => {
      let payload: ToolArguments;
      try {
        payload = { requestId: data.requestId, ...(await result) };
      } catch (error) {
        payload = {
          requestId: data.requestId,
          error: this.diagnostic(
            error,
            "插件配置或数据操作失败，请检查路径和保存状态"
          ),
        };
      }
      if (this.engine.residentGeneration(id) === generation)
        await this.engine.run(
          0,
          "sidecar_send_command",
          { pluginId: id, method: "context_result", params: payload },
          AbortSignal.timeout(10000)
        );
    })().catch(() => {});
  }
  private stop(current: Loaded): Promise<void> {
    current.processors = [];
    current.chatSettings = [];
    this.notify();
    if (current.stopping) return current.stopping;
    const task = (async () => {
      try {
        if (
          current.entry.manifest.type === "javascript" &&
          this.engine.residentGeneration(current.entry.id)
        )
          await this.engine
            .run(
              0,
              "sidecar_send_command",
              { pluginId: current.entry.id, method: "deactivate", params: {} },
              AbortSignal.timeout(5000)
            )
            .catch(() => {});
      } finally {
        await this.engine.stopPlugin(current.entry.id);
        await current.context?.close();
        current.context = undefined;
      }
    })().finally(() => {
      current.stopping = undefined;
    });
    current.stopping = task;
    return task;
  }
  private resident(current: Loaded, signal: AbortSignal): Promise<void> {
    this.assertExecutionAvailable();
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
      await current.stopping;
      await current.context?.close();
      if (current.entry.manifest.type === "javascript")
        current.context = new BackendPluginContext(
          current.entry.id,
          this.management,
          (saved) => {
            current.signature = hash([
              current.entry.revision,
              saved.revision,
              true,
            ]);
          }
        );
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
          : current.entry.manifest.type === "javascript"
            ? {
                startupMethod: "load",
                startupParams: {
                  entry: await this.javascriptEntry(current.entry),
                  applicationRoot: this.root,
                  pluginId: current.entry.id,
                  environment: await this.environment(),
                  methods: current.entry.manifest.methods ?? [],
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
      if (current.entry.manifest.type === "javascript") {
        const metadata = this.response(
          await this.engine.run(
            0,
            "sidecar_send_command",
            { pluginId: current.entry.id, method: "describe", params: {} },
            active
          )
        );
        assertArguments(metadata);
        this.setProcessors(current, metadata.processors);
        this.setChatSettings(current, metadata.chatSettings);
        current.state.methods = this.methods(current, metadata.methods).map(
          (m) => m.metadata
        );
      }
      active.throwIfAborted();
      if (
        this.engine.residentGeneration(current.entry.id) !== current.generation
      )
        throw new Error("Sidecar startup exited");
      this.status(current, "running");
    })()
      .catch(async (error) => {
        await this.stop(current);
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
    if (
      response.type === "error" &&
      response.code === "PLUGIN_CHAT_SETTINGS_INVALID"
    )
      pluginError(
        "PLUGIN_CHAT_SETTINGS_INVALID",
        "插件聊天设置声明无效，请检查内置控件、数据属性与字段路径"
      );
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
    this.assertExecutionAvailable();
    this.invocations++;
    try {
      return await this.executeInvocation(current, method, params, context);
    } finally {
      this.invocations--;
    }
  }
  private async executeInvocation(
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
    let owner: BackendPluginContext | undefined;
    try {
      if (current.entry.manifest.type === "javascript") {
        await this.resident(current, active);
        owner = current.context;
        unobserve = (() => {
          const generation = current.generation;
          const observer = (
            id: string,
            gen: string,
            type: string,
            name: string | null,
            raw: string
          ) => {
            if (
              id !== current.entry.id ||
              gen !== generation ||
              type !== "event" ||
              name !== "plugin_progress" ||
              active.aborted
            )
              return;
            try {
              const frame: unknown = JSON.parse(raw);
              assertArguments(frame);
              assertArguments(frame.data);
              if (
                frame.data.taskId === context.taskId &&
                typeof frame.data.message === "string"
              )
                context.reportProgress(
                  frame.data.message.slice(0, 4096),
                  typeof frame.data.value === "number"
                    ? frame.data.value
                    : undefined
                );
            } catch {
              /* Malformed progress never escapes the plugin boundary. */
            }
          };
          this.eventObservers.add(observer);
          return () => this.eventObservers.delete(observer);
        })();
        return this.response(
          await this.engine.run(
            0,
            "sidecar_send_command",
            {
              pluginId: current.entry.id,
              method: "invoke",
              params: {
                method,
                args: params,
                taskId: context.taskId,
                environment: await this.environment(),
                ...(context.agent
                  ? {
                      agent: {
                        id: context.agent.id,
                        repositoryRevision: context.agent.revision,
                        knowledgeAccess: context.agent.knowledgeAccess,
                      },
                    }
                  : {}),
              },
            },
            active
          )
        );
      }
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
      await owner?.idle();
    }
  }
  private async remove(current: Loaded) {
    if (current.registered)
      await this.registry.unregisterFactory(`plugin:${current.entry.id}`);
    else await this.stop(current);
    current.registered = false;
  }
  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      this.closing = true;
      this.lifetime.abort();
      await Promise.all(
        [...this.loaded.values()]
          .filter((c) => c.entry.manifest.type === "javascript")
          .map((c) => this.stop(c))
      );
      await this.engine.shutdown();
      await this.queue.catch(() => {});
      for (const current of this.loaded.values()) await this.remove(current);
    })());
  }
}
