// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { PluginPackageStore, type PluginRecyclePort } from "./package-store";
import { withPluginRepositoryQueue } from "./repository-queue";
import { JsonDocumentFile } from "../storage/json-document";
import fs from "node:fs/promises";
import {
  applicationPath,
  applicationDomainPath,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  PluginSettingsSave,
  PluginSettingsSnapshot,
  PluginStatesSave,
  PluginStatesSnapshot,
} from "../../shared/runtime/plugins";
import { assertArguments, assertJson } from "../tools/types";
import { PluginCatalog, pluginId, pluginError, hash } from "./catalog";
import type { SettingsSchema } from "../../services/plugin-types";
const STATES = "plugin-manager/plugin-states.json";
function configValues(doc: Record<string, unknown>, schema?: SettingsSchema) {
  const defaults: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(schema?.properties ?? {})) {
    if ("defaultValue" in p) defaults[key] = structuredClone(p.defaultValue);
    else if ("default" in p) defaults[key] = structuredClone(p.default);
  }
  const { version: _, ...saved } = doc;
  return { ...defaults, ...saved };
}
function validateValues(
  values: Record<string, unknown>,
  schema?: SettingsSchema
) {
  for (const [key, v] of Object.entries(values)) {
    if (
      !key ||
      ["version", "__proto__", "constructor", "prototype"].includes(key) ||
      /^__.*Backend$/.test(key)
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
  private pending = new Set<Promise<unknown>>();
  private files = new Map<string, JsonDocumentFile>();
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
    const task = withPluginRepositoryQueue(this.root, "settings", action);
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task)).catch(() => {});
    return task;
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean): Promise<T> {
    return this.track(async () => {
      try {
        return await this.packageStore.archiveScope(action);
      } finally {
        if (restoring)
          for (const file of this.files.values())
            await file.archiveScope(async () => {}, true);
      }
    });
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
    const directory = applicationPath(this.root, "plugins-config");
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
  private async documentFile(relative: string) {
    if (relative !== STATES) await applicationDomainPath(this.root, relative);
    let file = this.files.get(relative);
    if (!file) {
      file = new JsonDocumentFile({
        root: this.root,
        file: relative,
        code: "PLUGIN_DOCUMENT",
        label: "插件配置",
        limit: 1024 ** 2,
      });
      this.files.set(relative, file);
    }
    return file;
  }
  private async load(relative: string) {
    return { doc: (await (await this.documentFile(relative)).read()).value };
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
      revision: hash(values),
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
      revision: hash(enabledStates),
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
      doc: Record<string, unknown>
    ) => Promise<{ revision: string; result: T }>,
    committed?: (value: T) => void
  ) {
    return this.track(async () => {
      const file = await this.documentFile(relative);
      let accepted!: T;
      return file.transact(
        async (doc) => {
          const { revision, result } = await apply(doc);
          if (revision !== command.expectedRevision)
            pluginError(
              "VERSION_CONFLICT",
              "插件配置已更新，请保留编辑并重新加载后保存"
            );
          accepted = result;
          return { result, next: doc };
        },
        {
          operation: { id: command.operationId, fingerprint },
          committed: () => {
            try {
              committed?.(accepted);
            } finally {
              this.changed?.(!committed);
            }
          },
        }
      );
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
    return this.edit(
      `plugins-config/${c.id}/config.json`,
      c,
      fingerprint,
      async (doc) => {
        const entry = await this.catalog.get(c.id),
          schema = entry.manifest.settingsSchema;
        const before = this.settingsSnapshot(c.id, doc, schema);
        if (before.schemaRevision !== c.schemaRevision)
          pluginError("SCHEMA_CHANGED", "插件配置项已更新，请重新加载后保存");
        validateValues(c.values, schema);
        Object.assign(doc, c.values);
        doc.version =
          schema?.version ??
          (typeof doc.version === "string" ? doc.version : "1.0.0");
        if ((await this.catalog.get(c.id)).revision !== entry.revision)
          pluginError("SCHEMA_CHANGED", "插件清单已更新，请重新加载后保存");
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
      async (doc) => {
        const before = this.statesSnapshot(doc);
        const enabledStates = states(doc);
        for (const [id, v] of Object.entries(c.states))
          if (v === null) delete enabledStates[id];
          else enabledStates[id] = v;
        doc.enabledStates = enabledStates;
        doc.version = typeof doc.version === "string" ? doc.version : "1.0.0";
        return { revision: before.revision, result: this.statesSnapshot(doc) };
      }
    );
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
    for (const file of this.files.values()) await file.shutdown();
    await this.packageStore.close();
  }
}
