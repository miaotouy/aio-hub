// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { PluginPackageStore, type PluginRecyclePort } from "./package-store";
import { withPluginRepositoryLock } from "./repository-lock";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  PluginSettingsSave,
  PluginSettingsSnapshot,
  PluginStatesSave,
  PluginStatesSnapshot,
} from "../../shared/runtime/plugins";
import { assertArguments, assertJson } from "../tools/types";
import {
  PluginCatalog,
  pluginId,
  pluginError,
  hash,
  readBytes,
  parseDocument,
} from "./catalog";
import type { SettingsSchema } from "../../services/plugin-types";
const META = "__pluginBackend",
  STATES = "plugin-manager/plugin-states.json";
const queues = new Map<string, Promise<unknown>>();
interface Metadata {
  version: 1;
  generation: string;
  operations: Array<{ id: string; fingerprint: string }>;
}
function metadata(doc: Record<string, unknown>): Metadata | undefined {
  if (doc[META] === undefined) return;
  const m = doc[META];
  assertArguments(m);
  if (
    m.version !== 1 ||
    !isEntityId(m.generation) ||
    !Array.isArray(m.operations) ||
    m.operations.length > 128
  )
    pluginError(
      "PLUGIN_DOCUMENT_INVALID",
      "插件保存记录无效，请修复后重新加载"
    );
  for (const op of m.operations) {
    assertArguments(op);
    if (
      !isEntityId(op.id) ||
      typeof op.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(op.fingerprint)
    )
      pluginError(
        "PLUGIN_DOCUMENT_INVALID",
        "插件保存回执无效，请修复后重新加载"
      );
  }
  return m as unknown as Metadata;
}
function configValues(doc: Record<string, unknown>, schema?: SettingsSchema) {
  const defaults: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(schema?.properties ?? {})) {
    if ("defaultValue" in p) defaults[key] = structuredClone(p.defaultValue);
    else if ("default" in p) defaults[key] = structuredClone(p.default);
  }
  const { version: _, [META]: __, ...saved } = doc;
  return { ...defaults, ...saved };
}
function validateValues(
  values: Record<string, unknown>,
  schema?: SettingsSchema
) {
  for (const [key, v] of Object.entries(values)) {
    if (
      !key ||
      ["version", META, "__proto__", "constructor", "prototype"].includes(key)
    )
      pluginError("INVALID_ARGUMENTS", "配置键无效，请重新加载后保存");
    const p = schema?.properties[key] as unknown as
      Record<string, unknown> | undefined;
    if (!p) continue;
    if (p.type !== undefined && typeof v !== p.type)
      pluginError("INVALID_ARGUMENTS", "插件配置类型不匹配，请检查输入值");
    if (Array.isArray(p.enum) && !p.enum.includes(v))
      pluginError("INVALID_ARGUMENTS", "请选择插件支持的配置选项");
    if (
      (p.component === "ElSwitch" && typeof v !== "boolean") ||
      (p.component === "ElInputNumber" && typeof v !== "number") ||
      (p.component === "ElInput" && typeof v !== "string")
    )
      pluginError("INVALID_ARGUMENTS", "插件配置类型不匹配，请检查输入值");
  }
}
function states(doc: Record<string, unknown>): Record<string, boolean> {
  if (doc.enabledStates === undefined) return {};
  assertArguments(doc.enabledStates);
  for (const [id, v] of Object.entries(doc.enabledStates)) {
    pluginId(id);
    if (typeof v !== "boolean")
      pluginError("PLUGIN_DOCUMENT_INVALID", "插件启用记录无效，原文件已保留");
  }
  return doc.enabledStates as Record<string, boolean>;
}
/** Authoritative saved plugin policy and settings; renderer clients carry immutable edits. */
export class PluginManagement {
  readonly catalog: PluginCatalog;
  readonly packageStore: PluginPackageStore;
  private closing = false;
  private archiveBarrier?: Promise<void>;
  private pending = new Set<Promise<unknown>>();
  private operations: Promise<unknown> = Promise.resolve();
  constructor(
    private root: string,
    developmentRoot?: string,
    private changed?: (refreshRuntime: boolean) => void,
    recycle?: PluginRecyclePort
  ) {
    this.packageStore = new PluginPackageStore(root, recycle);
    this.catalog = new PluginCatalog(root, developmentRoot, this.packageStore);
  }
  private track<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing)
      pluginError("PLUGIN_MANAGEMENT_STOPPED", "插件管理正在退出");
    const barrier = this.archiveBarrier;
    const task = this.operations
      .catch(() => {})
      .then(() => barrier)
      .then(() => withPluginRepositoryLock(this.root, "settings", action));
    this.operations = task;
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task)).catch(() => {});
    return task;
  }
  async archiveScope<T>(action: () => Promise<T>): Promise<T> {
    const accepted = [...this.pending],
      previous = this.archiveBarrier;
    let release!: () => void;
    const barrier = new Promise<void>((done) => {
      release = done;
    });
    this.archiveBarrier = barrier;
    try {
      await previous;
      await Promise.allSettled(accepted);
      return await withPluginRepositoryLock(this.root, "settings", () =>
        this.packageStore.archiveScope(action)
      );
    } finally {
      if (this.archiveBarrier === barrier) this.archiveBarrier = undefined;
      release();
    }
  }
  /** Called only while both settings and package publication are frozen. */
  async validateArchive(paths?: readonly string[]) {
    await this.catalog.validateArchive(paths);
    if (!paths || paths.some((p) => p.toLowerCase() === STATES))
      this.statesSnapshot((await this.load(STATES)).doc);
    const configs = paths && [
      ...new Set([
        ...paths.filter((p) =>
          /^plugins-config\/[^/]+\/config\.json$/i.test(p)
        ),
        ...paths
          .filter((p) => /^plugins\/[^/]+\/manifest\.json$/i.test(p))
          .map((p) => "plugins-config/" + p.split("/")[1] + "/config.json"),
      ]),
    ];
    if (configs?.length === 0) return;
    const entries = await this.catalog.archiveEntries();
    const selected = configs ?? (await this.configurationPaths());
    for (const relative of selected) {
      const id = relative.split("/")[1];
      pluginId(id);
      const { doc } = await this.load(relative);
      validateValues(
        configValues(doc),
        entries.find((e) => e.id === id)?.manifest.settingsSchema
      );
    }
  }
  private async configurationPaths() {
    const directory = await applicationPath(this.root, "plugins-config");
    const children = await fs
      .readdir(directory, { withFileTypes: true })
      .catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
    if (children.length > 512)
      pluginError("PLUGIN_CATALOG_FULL", "插件配置目录过大，请先整理目录");
    return children
      .filter((c) => c.isDirectory())
      .map((c) => "plugins-config/" + c.name + "/config.json");
  }
  readCatalog() {
    return this.track(() => this.catalog.read());
  }
  private async load(relative: string) {
    const raw = await readBytes(this.root, relative);
    const doc = raw ? parseDocument(raw) : {};
    metadata(doc);
    return { raw, doc };
  }
  private settingsSnapshot(
    id: string,
    doc: Record<string, unknown>,
    schema?: SettingsSchema
  ): PluginSettingsSnapshot {
    const values = configValues(doc, schema),
      publicValues: Record<string, unknown> = {};
    for (const [key, p] of Object.entries(schema?.properties ?? {}))
      if (
        !("internal" in p && p.internal) &&
        !(
          "layout" in p &&
          (p as unknown as Record<string, unknown>).layout === "hidden"
        ) &&
        Object.prototype.hasOwnProperty.call(values, key)
      )
        publicValues[key] = structuredClone(values[key]);
    const schemaRevision = hash(schema ?? null);
    return {
      id,
      revision: hash([
        values,
        schemaRevision,
        metadata(doc)?.generation ?? null,
      ]),
      schemaRevision,
      ...(schema ? { schema: structuredClone(schema) } : {}),
      values,
      publicValues,
    };
  }
  readSettings(id: string) {
    return this.track(async () => {
      pluginId(id);
      const entry = await this.catalog.get(id);
      const { doc } = await this.load(`plugins-config/${id}/config.json`);
      return this.settingsSnapshot(id, doc, entry.manifest.settingsSchema);
    });
  }
  private statesSnapshot(doc: Record<string, unknown>): PluginStatesSnapshot {
    const enabledStates = states(doc);
    return {
      enabledStates: structuredClone(enabledStates),
      revision: hash([enabledStates, metadata(doc)?.generation ?? null]),
    };
  }
  readStates() {
    return this.track(async () =>
      this.statesSnapshot((await this.load(STATES)).doc)
    );
  }
  private edit<T>(
    relative: string,
    command: { operationId: string; expectedRevision: string },
    fingerprint: string,
    apply: (
      doc: Record<string, unknown>,
      replay: boolean
    ) => Promise<{ revision: string; result: T }>,
    committed?: (value: T) => void
  ) {
    return this.track(async () => {
      const key = path.resolve(this.root, relative);
      const previous = queues.get(key) ?? Promise.resolve();
      const task = previous
        .catch(() => {})
        .then(async () => {
          const directory = await applicationPath(this.root, "backend/plugins");
          await fs.mkdir(directory, { recursive: true });
          const lockPath = await applicationPath(
            this.root,
            `backend/plugins/${hash(relative)}.lock`
          );
          let compromised = false;
          const release = await lock(lockPath, {
            realpath: false,
            lockfilePath: lockPath,
            stale: 30000,
            update: 5000,
            retries: {
              retries: 100,
              factor: 1,
              minTimeout: 25,
              maxTimeout: 25,
            },
            onCompromised: () => {
              compromised = true;
            },
          });
          const check = async () => {
            if (compromised)
              pluginError(
                "PLUGIN_LOCK_LOST",
                "插件配置保存锁已失效，请重新加载后重试"
              );
            await applicationPath(this.root, relative);
            await applicationPath(
              this.root,
              `backend/plugins/${hash(relative)}.lock`
            );
          };
          try {
            await check();
            const { raw, doc } = await this.load(relative);
            const meta = metadata(doc),
              op = meta?.operations.find((o) => o.id === command.operationId);
            if (op && op.fingerprint !== fingerprint)
              pluginError(
                "OPERATION_CONFLICT",
                "此保存操作已用于其他插件配置，请重新加载"
              );
            const { revision, result } = await apply(doc, !!op);
            if (op) return result;
            if (revision !== command.expectedRevision)
              pluginError(
                "VERSION_CONFLICT",
                "插件配置已更新，请保留编辑并重新加载后保存"
              );
            doc[META] = {
              version: 1,
              generation: randomUUID(),
              operations: [
                ...(meta?.operations ?? []),
                { id: command.operationId, fingerprint },
              ].slice(-128),
            } satisfies Metadata;
            const next = await apply(doc, true);
            const content = JSON.stringify(doc, null, 2);
            if (Buffer.byteLength(content) > 1024 * 1024)
              pluginError("PLUGIN_DOCUMENT_FULL", "插件配置过大，请精简后重试");
            const current = await readBytes(this.root, relative);
            if (
              (current === undefined) !== (raw === undefined) ||
              (current && raw && !current.equals(raw))
            )
              pluginError(
                "VERSION_CONFLICT",
                "插件文件已有外部更新，请重新加载后保存"
              );
            if (raw && !meta)
              await writeAtomic(
                await applicationPath(
                  this.root,
                  `backend/plugins/backups/${hash(relative)}-${hash(raw.toString("base64"))}.json`
                ),
                raw,
                0o600
              );
            await check();
            const latest = await readBytes(this.root, relative);
            if (
              (latest === undefined) !== (raw === undefined) ||
              (latest && raw && !latest.equals(raw))
            )
              pluginError(
                "VERSION_CONFLICT",
                "插件文件已有外部更新，请重新加载后保存"
              );
            await writeAtomic(
              await applicationPath(this.root, relative),
              content,
              0o600
            );
            committed?.(next.result);
            try {
              this.changed?.(!committed);
            } catch {
              /* accepted state remains readable */
            }
            return next.result;
          } finally {
            await release().catch((error) => {
              if (!compromised) throw error;
            });
          }
        });
      queues.set(key, task);
      try {
        return await task;
      } finally {
        if (queues.get(key) === task) queues.delete(key);
      }
    });
  }
  saveSettings(
    input: PluginSettingsSave,
    committed?: (value: PluginSettingsSnapshot) => void
  ) {
    assertArguments(input);
    assertJson(input);
    if (
      Object.keys(input).some(
        (k) =>
          ![
            "id",
            "operationId",
            "expectedRevision",
            "schemaRevision",
            "values",
          ].includes(k)
      ) ||
      !isEntityId(input.operationId) ||
      !isEntityId(input.expectedRevision) ||
      !isEntityId(input.schemaRevision)
    )
      pluginError("INVALID_ARGUMENTS", "请完整加载插件配置后保存");
    pluginId(input.id);
    assertArguments(input.values);
    const c = structuredClone(input);
    const fingerprint = hash([
      c.id,
      c.expectedRevision,
      c.schemaRevision,
      c.values,
    ]);
    let manifestRevision: string | undefined;
    return this.edit(
      `plugins-config/${c.id}/config.json`,
      c,
      fingerprint,
      async (doc, replay) => {
        const entry = await this.catalog.get(c.id),
          schema = entry.manifest.settingsSchema;
        if (manifestRevision && manifestRevision !== entry.revision)
          pluginError("SCHEMA_CHANGED", "插件清单已更新，请重新加载后保存");
        const before = this.settingsSnapshot(c.id, doc, schema);
        if (replay) return { revision: before.revision, result: before };
        if (before.schemaRevision !== c.schemaRevision)
          pluginError("SCHEMA_CHANGED", "插件配置项已更新，请重新加载后保存");
        validateValues(c.values, schema);
        manifestRevision = entry.revision;
        Object.assign(doc, c.values);
        doc.version =
          schema?.version ??
          (typeof doc.version === "string" ? doc.version : "1.0.0");
        return {
          revision: before.revision,
          result: this.settingsSnapshot(c.id, doc, schema),
        };
      },
      committed
    );
  }
  saveStates(input: PluginStatesSave) {
    assertArguments(input);
    assertJson(input);
    if (
      Object.keys(input).some(
        (k) => !["operationId", "expectedRevision", "states"].includes(k)
      ) ||
      !isEntityId(input.operationId) ||
      !isEntityId(input.expectedRevision)
    )
      pluginError("INVALID_ARGUMENTS", "请完整加载插件启用状态后保存");
    assertArguments(input.states);
    for (const [id, v] of Object.entries(input.states)) {
      pluginId(id);
      if (v !== null && typeof v !== "boolean")
        pluginError("INVALID_ARGUMENTS", "插件启用状态无效");
    }
    const c = structuredClone(input);
    return this.edit(
      STATES,
      c,
      hash([c.expectedRevision, c.states]),
      async (doc, replay) => {
        const before = this.statesSnapshot(doc);
        if (!replay) {
          const enabledStates = states(doc);
          for (const [id, v] of Object.entries(c.states))
            if (v === null) delete enabledStates[id];
            else enabledStates[id] = v;
          doc.enabledStates = enabledStates;
          doc.version = typeof doc.version === "string" ? doc.version : "1.0.0";
        }
        return { revision: before.revision, result: this.statesSnapshot(doc) };
      }
    );
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
    await this.packageStore.close();
  }
}
