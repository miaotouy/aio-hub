// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { reactive, shallowReactive, shallowRef } from "vue";
import type { PluginProxy } from "./plugin-types";
import type {
  PluginCatalogSnapshot,
  PluginRuntimeSnapshot,
  PluginStatesSnapshot,
  PluginStatesSave,
} from "../shared/runtime/plugins";
import type { PluginChatSettingsContribution } from "../shared/runtime/plugin-chat-settings";
import type { ToolArguments } from "../shared/runtime/tools";
export interface PluginProjectionPorts {
  catalog(): Promise<PluginCatalogSnapshot>;
  readRuntime(): Promise<PluginRuntimeSnapshot>;
  refreshRuntime(): Promise<PluginRuntimeSnapshot>;
  readStates(): Promise<PluginStatesSnapshot>;
  saveStates(command: PluginStatesSave): Promise<PluginStatesSnapshot>;
  observe(changed: () => void): Promise<() => void>;
  invoke(id: string, method: string, args: ToolArguments): Promise<unknown>;
  restart(id: string, revision: string): Promise<void>;
}
/** Disposable projections carry identity and controls; Bun owns all executable resources. */
export function createPluginProjection(ports: PluginProjectionPorts) {
  const list = shallowRef<PluginProxy[]>([]);
  const error = shallowRef<string>();
  const chatSettings = shallowRef<PluginChatSettingsContribution[]>([]);
  const failures = shallowRef<PluginCatalogSnapshot["failures"]>([]);
  const states = reactive<
    Record<string, { enabled: boolean; isBroken: boolean }>
  >({});
  const models = new Map<string, PluginProxy>();
  const methodSets = shallowReactive(
    new Map<string, import("../shared/runtime/tools").ToolMethodDescriptor[]>()
  );
  const listeners = new Set<() => void>();
  const commands = new Map<string, PluginStatesSave>();
  let connected: Promise<void> | undefined,
    pending: Promise<void> | undefined,
    stop: (() => void) | undefined,
    disposed = false,
    revision = 0;
  const publish = () => {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        /* Other observers retain their projection. */
      }
    }
  };
  function apply(
    catalog: PluginCatalogSnapshot,
    runtime: PluginRuntimeSnapshot,
    policies: PluginStatesSnapshot
  ) {
    const keep = new Set<string>();
    const next: PluginProxy[] = [];
    for (const entry of catalog.entries) {
      keep.add(entry.id);
      let model = models.get(entry.id);
      if (!model) {
        const target: PluginProxy = shallowReactive<PluginProxy>({
          id: entry.id,
          name: entry.manifest.name,
          manifest: entry.manifest,
          installPath: entry.installPath,
          devMode: entry.devMode,
          enabled: false,
          async enable() {
            await setEnabled(entry.id, true);
          },
          async disable() {
            await setEnabled(entry.id, false);
          },
          getMetadata() {
            return { methods: structuredClone(methodSets.get(entry.id) ?? []) };
          },
          callPluginMethod(method: string, args: ToolArguments) {
            return invoke(entry.id, method, args);
          },
          async restartSidecar() {
            if (!target.manifestRevision) throw Error("请刷新插件列表后重试");
            await ports.restart(entry.id, target.manifestRevision);
            await refresh();
          },
        });
        model = new Proxy(target, {
          get(object, key) {
            if (key === "then") return undefined;
            // Forward Vue's reactive flags and reads of absent properties as well.
            // Using the inner reactive receiver keeps later property writes observable.
            const value = Reflect.get(object, key, object);
            if (value !== undefined || key in object) return value;
            if (
              typeof key === "string" &&
              object.getMetadata?.().methods.some((m) => m.name === key)
            )
              return (args: ToolArguments = {}) => invoke(entry.id, key, args);
          },
        });
        models.set(entry.id, model);
      }
      const live = runtime.entries.find((p) => p.id === entry.id);
      methodSets.set(
        entry.id,
        structuredClone(
          live?.sourceRevision === entry.revision && live.methods
            ? live.methods
            : (entry.manifest.methods ?? [])
        )
      );
      model.manifest = entry.manifest;
      model.name = entry.manifest.name;
      model.description = entry.manifest.description;
      model.installPath = entry.installPath;
      model.devMode = entry.devMode;
      model.manifestRevision = entry.revision;
      model.desiredEnabled = policies.enabledStates[entry.id] ?? true;
      model.runtimeStatus = live?.status ?? "starting";
      model.runtimeMessage = live?.error;
      model.enabled =
        live?.status === "running" && live.sourceRevision === entry.revision;
      model.isBroken = live?.status === "failed";
      model.error =
        live?.status === "failed"
          ? new Error(live.error ?? "插件暂时不可用，请检查配置后刷新")
          : undefined;
      model.diagnostics = undefined;
      states[entry.id] = { enabled: model.enabled, isBroken: model.isBroken };
      next.push(model);
    }
    for (const id of models.keys())
      if (!keep.has(id)) {
        models.delete(id);
        methodSets.delete(id);
        delete states[id];
        commands.delete(id);
      }
    chatSettings.value = catalog.entries.flatMap((entry) => {
      const live = runtime.entries.find((p) => p.id === entry.id);
      return live?.status === "running" &&
        live.enabled &&
        live.sourceRevision === entry.revision &&
        policies.enabledStates[entry.id] !== false &&
        live.chatSettings?.length
        ? [
            {
              pluginId: entry.id,
              pluginName: entry.manifest.name,
              sections: structuredClone(live.chatSettings),
            },
          ]
        : [];
    });
    list.value = next;
    failures.value = catalog.failures;
    error.value = runtime.error;
    publish();
  }
  function refresh(): Promise<void> {
    revision++;
    if (disposed) return Promise.resolve();
    let seen = revision;
    let succeeded = false;
    return (pending ??= Promise.resolve()
      .then(async () => {
        do {
          seen = revision;
          const [catalog, runtime, policies] = await Promise.all([
            ports.catalog(),
            ports.readRuntime(),
            ports.readStates(),
          ]);
          if (disposed) return;
          if (seen === revision) apply(catalog, runtime, policies);
        } while (seen !== revision);
        succeeded = true;
      })
      .catch((failure) => {
        if (!disposed) {
          error.value = "插件状态暂时无法读取，请刷新后重试";
          publish();
        }
        throw failure;
      })
      .finally(() => {
        pending = undefined;
        if (succeeded && !disposed && seen !== revision) return refresh();
      }));
  }
  function connect(): Promise<void> {
    if (disposed) return Promise.reject(Error("插件观察已关闭"));
    return (connected ??= (async () => {
      const unlisten = await ports.observe(() => {
        void refresh().catch(() => {});
      });
      if (disposed) {
        unlisten();
        return;
      }
      stop = unlisten;
      await refresh();
    })().catch((failure) => {
      stop?.();
      stop = undefined;
      connected = undefined;
      throw failure;
    }));
  }
  async function reload() {
    await connect();
    await ports.refreshRuntime();
    await refresh();
    commands.clear();
  }
  async function setEnabled(id: string, enabled: boolean) {
    const model = models.get(id);
    if (!model || disposed) throw Error("插件已变化，请刷新列表后重试");
    if (model.changing) return;
    model.changing = true;
    try {
      let command = commands.get(id);
      if (command && command.states[id] !== enabled)
        throw Error("上次保存结果尚待确认，请先刷新插件列表");
      if (!command) {
        const before = await ports.readStates();
        command = {
          operationId: crypto.randomUUID(),
          expectedRevision: before.revision,
          states: { [id]: enabled },
        };
        commands.set(id, command);
      }
      await ports.saveStates(command);
      commands.delete(id);
      await ports.refreshRuntime();
      await refresh();
    } catch (failure) {
      if ((failure as { code?: string }).code === "VERSION_CONFLICT")
        commands.delete(id);
      throw failure;
    } finally {
      model.changing = false;
    }
  }
  async function invoke(id: string, method: string, args: ToolArguments = {}) {
    const model = models.get(id);
    if (disposed) throw Error("插件观察已关闭");
    if (!model?.getMetadata?.().methods.some((m) => m.name === method))
      throw Error("插件方法暂不可用，请刷新列表后重试");
    if (!model.enabled)
      throw Error(
        model.runtimeMessage ?? "插件尚未运行，请检查启用设置和运行状态"
      );
    return ports.invoke(id, method, args);
  }
  return {
    list,
    chatSettings,
    states,
    error,
    failures,
    connect,
    refresh,
    reload,
    setEnabled,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      disposed = true;
      stop?.();
      stop = undefined;
      chatSettings.value = [];
      listeners.clear();
    },
  };
}
