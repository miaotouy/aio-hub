// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { PluginPackageStore } from "./package-store";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  applicationDomainPath,
  applicationPath,
  containedApplicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import { assertArguments, assertJson, ToolRuntimeError } from "../tools/types";
import type {
  PluginManifest,
  SettingsSchema,
} from "../../services/plugin-types";
import type {
  PluginCatalogEntry,
  PluginCatalogSnapshot,
} from "../../shared/runtime/plugins";
export function pluginError(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
export const hash = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_key, item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0
              )
            )
          : item
      )
    )
    .digest("hex");
export function pluginId(value: unknown): asserts value is string {
  if (
    !isEntityId(value) ||
    value.startsWith(".") ||
    value === "__proto__" ||
    value === "constructor" ||
    value === "prototype"
  )
    pluginError("INVALID_ARGUMENTS", "请选择有效插件");
}
export async function readBytes(
  root: string,
  relative: string,
  limit = 1024 * 1024
): Promise<Buffer | undefined> {
  let file;
  try {
    file = await fs.open(await applicationDomainPath(root, relative), "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit)
      pluginError(
        "PLUGIN_DOCUMENT_INVALID",
        "插件文件过大或格式无效，原文件已保留"
      );
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        size,
        bytes.length - size,
        null
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > limit)
      pluginError("PLUGIN_DOCUMENT_INVALID", "插件文件过大，原文件已保留");
    return bytes.subarray(0, size);
  } finally {
    await file.close();
  }
}
export function parseDocument(bytes: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .replace(/^\uFEFF/, "")
    );
    assertArguments(value);
    assertJson(value);
    return value;
  } catch {
    pluginError(
      "PLUGIN_DOCUMENT_INVALID",
      "插件文件损坏，原文件已保留，请修复后重新加载"
    );
  }
}
function validateSettingsEnvelope(value: unknown) {
  if (value === undefined) return;
  assertArguments(value);
  if (
    typeof value.version !== "string" ||
    !value.version ||
    value.version.length > 128
  )
    pluginError("PLUGIN_MANIFEST_INVALID", "插件配置版本无效");
  assertArguments(value.properties);
  if (Object.keys(value.properties).length > 512)
    pluginError("PLUGIN_MANIFEST_INVALID", "插件配置项过多");
}

/** The manifest envelope has already been validated during discovery. */
export function hasSettingItems(schema: SettingsSchema): boolean {
  return Object.entries(schema.properties).every(
    ([key, field]) =>
      key &&
      !/[.\[\]]/.test(key) &&
      !["version", "__proto__", "constructor", "prototype"].includes(key) &&
      !/^__.*Backend$/.test(key) &&
      field !== null &&
      typeof field === "object" &&
      typeof field.id === "string" &&
      field.id.length > 0 &&
      typeof field.label === "string" &&
      typeof field.component === "string" &&
      field.component.length > 0 &&
      field.modelPath === key &&
      (field.options === undefined || Array.isArray(field.options))
  );
}
function manifest(value: Record<string, unknown>): PluginManifest {
  pluginId(value.id);
  if (
    typeof value.name !== "string" ||
    !value.name ||
    typeof value.version !== "string" ||
    !value.version ||
    !["javascript", "native", "sidecar"].includes(value.type as string)
  )
    pluginError("PLUGIN_MANIFEST_INVALID", "插件清单缺少名称、版本或有效类型");
  assertArguments(value.host);
  if (
    typeof value.host.appVersion !== "string" ||
    (value.host.apiVersion !== undefined &&
      (!Number.isSafeInteger(value.host.apiVersion) ||
        (value.host.apiVersion as number) < 1))
  )
    pluginError("PLUGIN_MANIFEST_INVALID", "插件宿主要求无效");
  const checkPath = (filename: unknown) => {
    if (typeof filename !== "string")
      pluginError("PLUGIN_MANIFEST_INVALID", "插件入口路径无效");
    try {
      relativeApplicationPath(
        filename.replace(/\\/g, "/").replace(/^\.\//, "")
      );
    } catch {
      pluginError("PLUGIN_MANIFEST_INVALID", "插件入口需要位于插件目录中");
    }
  };
  if (value.main !== undefined) checkPath(value.main);
  if (value.ui !== undefined) {
    assertArguments(value.ui);
    checkPath(value.ui.component);
  }
  for (const [kind, field] of [
    ["native", "library"],
    ["sidecar", "executable"],
  ]) {
    if (value[kind] === undefined) continue;
    const spec = value[kind];
    assertArguments(spec);
    assertArguments(spec[field]);
    for (const filename of Object.values(spec[field])) checkPath(filename);
  }
  validateSettingsEnvelope(value.settingsSchema);
  return value as unknown as PluginManifest;
}
/** Metadata discovery only; loading plugin code belongs to the runtime owner. */
export class PluginCatalog {
  constructor(
    private root: string,
    private developmentRoot?: string,
    private packages?: PluginPackageStore
  ) {
    if (developmentRoot && !path.isAbsolute(developmentRoot))
      pluginError("PLUGIN_HOST_INVALID", "插件开发目录需要绝对路径");
  }
  /** Archive caller already owns the package queue; never enqueue recursively. */
  async archiveEntries() {
    return (await this.scan()).entries;
  }
  async validateArchive(paths?: readonly string[]) {
    const manifests = paths?.filter((p) =>
      /^plugins\/[^/]+\/manifest\.json$/i.test(p)
    );
    if (!manifests) {
      const catalog = await this.scan();
      if (catalog.failures.length)
        pluginError("PLUGIN_MANIFEST_INVALID", "插件清单无效，请检查配置包");
      return;
    }
    for (const relative of manifests) {
      const raw = await readBytes(this.root, relative);
      if (!raw) continue;
      const data = manifest(parseDocument(raw));
      if (data.id !== relative.split("/")[1])
        pluginError("PLUGIN_MANIFEST_INVALID", "插件目录与清单标识不一致");
    }
  }
  private entries() {
    return this.packages ? this.packages.read(() => this.scan()) : this.scan();
  }
  private async scan() {
    const sources = new Map<string, string>();
    const entries: PluginCatalogEntry[] = [],
      failures: PluginCatalogSnapshot["failures"] = [];
    for (const origin of [
      { root: this.root, folder: "plugins", dev: false },
      ...(this.developmentRoot
        ? [{ root: this.developmentRoot, folder: "", dev: true }]
        : []),
    ]) {
      const directory = origin.folder
        ? applicationPath(origin.root, origin.folder)
        : origin.root;
      let children;
      try {
        children = await fs.readdir(directory, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        pluginError(
          "PLUGIN_DIRECTORY_UNAVAILABLE",
          "插件目录暂时无法读取，请检查目录权限后重试"
        );
      }
      if (children.length > 512)
        pluginError("PLUGIN_CATALOG_FULL", "插件目录项过多，请先整理目录");
      for (const child of children.sort((a, b) =>
        a.name.localeCompare(b.name, "en")
      )) {
        if (!child.isDirectory() && !child.isSymbolicLink()) continue;
        try {
          pluginId(child.name);
          const relative = [origin.folder, child.name, "manifest.json"]
            .filter(Boolean)
            .join("/");
          const raw = await readBytes(origin.root, relative);
          if (!raw) continue;
          const data = manifest(parseDocument(raw));
          const id = data.id + (origin.dev ? "-dev" : "");
          pluginId(id);
          if (!origin.dev && child.name !== data.id)
            pluginError("PLUGIN_MANIFEST_INVALID", "插件目录与清单标识不一致");
          const source = path.dirname(
            await containedApplicationPath(
              directory,
              child.name + "/manifest.json"
            )
          );
          const directoryIdentity = origin.dev
            ? undefined
            : await fs.stat(source, { bigint: true });
          // A staged replacement has a new directory identity even with identical manifest bytes.
          const revision = hash([
            raw.toString("base64"),
            directoryIdentity
              ? [
                  directoryIdentity.dev.toString(),
                  directoryIdentity.ino.toString(),
                  directoryIdentity.birthtimeNs.toString(),
                ]
              : null,
          ]);
          sources.set(id, source);
          entries.push({
            id,
            manifest: data,
            installPath: origin.dev ? "plugins/" + child.name : source,
            devMode: origin.dev,
            revision,
          });
        } catch {
          failures.push({
            id: child.name + (origin.dev ? "-dev" : ""),
            message: "插件清单暂时无法读取，请检查清单格式、目录和链接后刷新",
          });
        }
      }
    }
    const ids = new Set<string>();
    for (const e of entries) {
      if (ids.has(e.id))
        pluginError(
          "PLUGIN_ID_CONFLICT",
          "插件标识重复，请整理安装目录与开发目录后刷新"
        );
      ids.add(e.id);
    }
    if (Buffer.byteLength(JSON.stringify(entries)) > 8 * 1024 * 1024)
      pluginError("PLUGIN_CATALOG_FULL", "插件清单内容过多，请先整理目录");
    for (const failure of this.packages?.failures() ?? []) {
      const index = entries.findIndex((e) => e.id === failure.id && !e.devMode);
      if (index !== -1) entries.splice(index, 1);
      sources.delete(failure.id);
      if (!failures.some((e) => e.id === failure.id)) failures.push(failure);
    }
    return { entries, failures, sources };
  }
  async get(id: string) {
    pluginId(id);
    const catalog = await this.entries();
    const entry = catalog.entries.find((e) => e.id === id);
    if (!entry)
      pluginError(
        "PLUGIN_NOT_FOUND",
        "插件清单暂时不可用，请刷新插件列表后重试"
      );
    return entry;
  }
  /** Private, host-approved source. Public development paths remain presentation URLs. */
  async runtimeSource(id: string, revision: string) {
    pluginId(id);
    const catalog = await this.entries();
    const entry = catalog.entries.find((e) => e.id === id);
    if (!entry || entry.revision !== revision)
      pluginError(
        "PLUGIN_SOURCE_CHANGED",
        "插件文件已变化，请刷新插件列表后重试"
      );
    return { entry, directory: catalog.sources.get(id)! };
  }
  async read(): Promise<PluginCatalogSnapshot> {
    const catalog = await this.entries();
    // Dedicated settings reads carry private defaults; directory consumers only need presentation metadata.
    for (const { manifest } of catalog.entries) {
      const schema = manifest.settingsSchema;
      if (!schema) continue;
      if (!hasSettingItems(schema)) {
        // Keep the settings tab reachable so it can explain the required update.
        manifest.settingsSchema = { version: schema.version, properties: {} };
        continue;
      }
      for (const field of Object.values(schema.properties)) {
        if (
          field.secret ||
          field.internal ||
          field.layout === "hidden" ||
          field.props?.type === "password" ||
          field.props?.showPassword
        ) {
          delete (field as { default?: unknown }).default;
          delete field.defaultValue;
        }
      }
    }
    return { entries: catalog.entries, failures: catalog.failures };
  }
}
