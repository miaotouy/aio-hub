// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import JSZip from "jszip";
import { validateZipEnvelope, type ZipLimits as Limits } from "./zip-envelope";
import { applicationPath, relativeApplicationPath } from "./application-path";
import { filePath, writeAtomic } from "./filesystem";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainFiles,
} from "../src/shared/runtime/repository-archive";
import type {
  RepositoryArchiveRpc,
  RepositorySnapshot,
} from "../src/shared/runtime/repository-archive";

// Chromium stores its profile alongside application files in userData.
const runtimeRoots = new Set([
  "webview2-profile",
  "ebwebview",
  "cache",
  "code cache",
  "gpucache",
  "gpupersistentcache",
  "extension state",
  "extension scripts",
  "extension rules",
  "file system",
  "dictionaries",
  "videodecodestats",
  "dawngraphitecache",
  "dawnwebgpucache",
  "dawncache",
  "crashpad",
  "crash reports",
  "blob_storage",
  "local storage",
  "session storage",
  "indexeddb",
  "service worker",
  "network",
  "shared dictionary",
  "webstorage",
  "extensions_crx_cache",
  "component_crx_cache",
  "browsermetrics",
  "logs",
  "devtools",
  "safebrowsing",
  "grshadercache",
  "shadercache",
]);
const runtimeFiles = new Set([
  "local state",
  "declarative_performance_observer.db",
  "declarative_performance_observer.db-journal",
  "quotamanager",
  "quotamanager-journal",
  "affiliation database",
  "affiliation database-journal",
  "reporting and nel",
  "reporting and nel-journal",
  "preferences",
  "secure preferences",
  "cookies",
  "cookies-journal",
  "history",
  "history-journal",
  "visited links",
  "transportsecurity",
  "sharedstorage",
  "sharedstorage-wal",
  "trust tokens",
  "trust tokens-journal",
  "dips",
  "dips-wal",
  "network persistent state",
  "first run",
  "lockfile",
  "singletonlock",
  "singletoncookie",
  "singletonsocket",
  "devtoolsactiveport",
  "last version",
  "browsermetrics-spare.pma",
]);
function excluded(relative: string): boolean {
  const parts = relative.toLowerCase().split("/");
  const name = parts.at(-1)!;
  return (
    runtimeRoots.has(parts[0]) ||
    parts.slice(0, 2).join("/") === "runtime/plugin-chat" ||
    parts.slice(0, 2).join("/") === "backend/tool-transfer" ||
    parts.slice(0, 2).join("/") === "backend/repository-transfer" ||
    parts.slice(0, 2).join("/") === "backend/repository-archives" ||
    parts.slice(0, 2).join("/") === "backend/repository-restores" ||
    parts.slice(0, 2).join("/") === "backend/repository-restores.lock" ||
    parts.some((part) => /\.aio-[a-f0-9-]+\.(tmp|previous)$/i.test(part)) ||
    parts.slice(0, 2).join("/") === "backend/file-replacements" ||
    Object.values(REPOSITORY_DOMAIN_PATHS).some((path) =>
      ["-wal", "-shm", "-journal"].some(
        (suffix) => relative.toLowerCase() === path + suffix
      )
    ) ||
    parts.slice(0, 3).join("/") === "microsoft/windows/caches" ||
    runtimeFiles.has(parts[0]) ||
    parts.some((part) => part === "logs") ||
    relative.toLowerCase() === "llm-chat/session-transfer" ||
    relative.toLowerCase().startsWith("llm-chat/session-transfer/") ||
    /^(llm-chat\/session-repository|backend\/tool-runtime)\.sqlite-(wal|shm|journal)$/.test(
      relative.toLowerCase()
    ) ||
    name.endsWith(".log") ||
    name === ".ds_store" ||
    name === "thumbs.db" ||
    parts[0].startsWith(".org.chromium.") ||
    parts[0] === "manifest.json"
  );
}

const limits: Limits = {
  archive: 256 * 1024 ** 2,
  expanded: 1024 ** 3,
  file: 256 * 1024 ** 2,
  entries: 20000,
};
interface Manifest {
  timestamp: string;
  app_version: string;
  file_count: number;
}
function mergeJson(target: unknown, source: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(source)) {
    const merged = [...target];
    for (const value of source)
      if (!merged.some((item) => isDeepStrictEqual(item, value)))
        merged.push(value);
    return merged;
  }
  if (
    target &&
    source &&
    typeof target === "object" &&
    typeof source === "object" &&
    !Array.isArray(target) &&
    !Array.isArray(source)
  ) {
    const merged = { ...target } as Record<string, unknown>;
    for (const [key, value] of Object.entries(source))
      Object.defineProperty(merged, key, {
        value: Object.hasOwn(merged, key)
          ? mergeJson(merged[key], value)
          : value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    return merged;
  }
  return source;
}

/** Existing snake_case ZIP manifest; preflight and stage all entries before touching live data. */
export class ConfigArchive {
  private queue = Promise.resolve<unknown>(undefined);
  private limits: Limits;
  constructor(
    private root: string,
    private version: string,
    overrides: Partial<Limits> = {},
    private repositories?: {
      call<M extends keyof RepositoryArchiveRpc>(
        method: M,
        payload: RepositoryArchiveRpc[M]["params"]
      ): Promise<RepositoryArchiveRpc[M]["result"]>;
    }
  ) {
    this.limits = { ...limits, ...overrides };
  }
  run(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        switch (name) {
          case "list_config_files":
            return this.list();
          case "export_all_configs_to_zip":
            return this.export();
          case "import_all_configs_from_zip":
            if (typeof args.merge !== "boolean")
              throw new Error("请选择合并或覆盖导入模式");
            return this.import(
              filePath(args.zipFilePath, undefined, {}),
              args.merge
            );
          default:
            throw new Error("未知配置归档命令: " + name);
        }
      });
    this.queue = task;
    return task;
  }
  private async list() {
    const result: Record<string, string[]> = Object.create(null);
    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || excluded(entry.name)) continue;
      const directory = await applicationPath(this.root, entry.name);
      const names: string[] = [];
      for (const file of await fs.readdir(directory, { withFileTypes: true })) {
        if (
          !file.isFile() ||
          !file.name.endsWith(".json") ||
          excluded(entry.name + "/" + file.name)
        )
          continue;
        await applicationPath(this.root, entry.name + "/" + file.name);
        names.push(file.name);
      }
      if (names.length) result[entry.name] = names.sort();
    }
    return result;
  }
  private async export() {
    const zip = new JSZip();
    let count = 0,
      total = 0;
    const visit = async (directory = "") => {
      for (const entry of await fs.readdir(path.join(this.root, directory), {
        withFileTypes: true,
      })) {
        const relative = directory ? directory + "/" + entry.name : entry.name;
        if (excluded(relative)) continue;
        await applicationPath(this.root, relative);
        if (entry.isSymbolicLink())
          throw new Error("配置备份包含链接，请先处理: " + relative);
        if (entry.isDirectory()) {
          await visit(relative);
          continue;
        }
        if (!entry.isFile()) continue;
        const domain = Object.entries(REPOSITORY_DOMAIN_PATHS).find(
          ([, file]) => file === relative
        );
        const domainSource = domain
          ? snapshot?.domains?.[domain[0] as keyof RepositoryDomainFiles]
          : undefined;
        if (domain && !domainSource) continue;
        if (++count > this.limits.entries)
          throw new Error("配置文件数量超出备份上限");
        // Defer opening files until JSZip consumes each stream.
        const service = this;
        zip.file(
          relative,
          Readable.from(
            (async function* () {
              const source = createReadStream(
                relative === "llm-chat/session-repository.sqlite" && snapshot
                  ? snapshot.sessions
                  : relative === "backend/tool-runtime.sqlite" && snapshot
                    ? snapshot.tools
                    : (domainSource ??
                      (await applicationPath(service.root, relative)))
              );
              let size = 0;
              try {
                for await (const chunk of source) {
                  size += chunk.length;
                  total += chunk.length;
                  if (
                    size > service.limits.file ||
                    total > service.limits.expanded
                  )
                    throw new Error(
                      "配置数据超出备份大小上限，请分批备份大型资产"
                    );
                  yield chunk;
                }
              } catch (error) {
                throw new Error(
                  "读取配置文件失败 " +
                    relative +
                    ": " +
                    (error as Error).message
                );
              } finally {
                source.destroy();
              }
            })()
          ),
          { binary: true, createFolders: false }
        );
      }
    };
    let snapshot: RepositorySnapshot | undefined;
    let snapshotId: string | undefined;
    let failed = false;
    try {
      const existing = await Promise.all(
        [
          "llm-chat/session-repository.sqlite",
          "backend/tool-runtime.sqlite",
        ].map(async (relative) => {
          const filename = await applicationPath(this.root, relative);
          return fs.stat(filename).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return false;
              throw error;
            }
          );
        })
      );
      if (this.repositories || existing.some(Boolean)) {
        if (!this.repositories)
          throw new Error("业务后台暂不可用，请稍后重试配置备份");
        snapshotId = crypto.randomUUID();
        snapshot = await this.repositories.call("repositories.export", {
          id: snapshotId,
        });
      }
      await visit();
      const manifest: Manifest = {
        timestamp: await this.timestamp(),
        app_version: this.version,
        file_count: count,
      };
      zip.file("manifest.json", JSON.stringify(manifest, null, 2));
      const chunks: Buffer[] = [];
      let size = 0;
      const stream = zip.generateNodeStream({
        type: "nodebuffer",
        streamFiles: true,
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });
      await pipeline(
        stream,
        new Writable({
          write: (chunk: Buffer, _encoding, done) => {
            size += chunk.length;
            if (size > this.limits.archive) {
              done(new Error("ZIP 超出 256 MiB 备份上限，请分批备份大型资产"));
              return;
            }
            chunks.push(chunk);
            done();
          },
        })
      );
      return new Uint8Array(Buffer.concat(chunks));
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (snapshotId)
        await this.repositories!.call("repositories.release", {
          id: snapshotId,
          ...(snapshot?.lease ? { lease: snapshot.lease } : {}),
        }).catch((error) => {
          if (!failed) throw error;
        });
    }
  }
  private async timestamp(): Promise<string> {
    let timezone: string | undefined;
    try {
      const settings = JSON.parse(
        await fs.readFile(
          await applicationPath(this.root, "app-settings/settings.json"),
          "utf8"
        )
      );
      if (typeof settings.timezone === "string" && settings.timezone !== "auto")
        timezone = settings.timezone;
    } catch {
      /* Default to the local time zone. */
    }
    const now = new Date();
    try {
      const parts = new Intl.DateTimeFormat("sv-SE", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
        timeZoneName: "longOffset",
      }).formatToParts(now);
      const part = (type: string) =>
        parts.find((item) => item.type === type)?.value;
      const offset = part("timeZoneName")?.replace("GMT", "") || "+00:00";
      return (
        part("year") +
        "-" +
        part("month") +
        "-" +
        part("day") +
        "T" +
        part("hour") +
        ":" +
        part("minute") +
        ":" +
        part("second") +
        offset
      );
    } catch {
      return now.toISOString();
    }
  }
  private async import(filename: string, merge: boolean): Promise<string> {
    const handle = await fs.open(filename, "r");
    let data: Buffer;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > this.limits.archive)
        throw new Error("请选择 256 MiB 以内的配置 ZIP 文件");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > this.limits.archive)
          throw new Error("ZIP 文件超出导入大小上限");
        chunks.push(chunk);
      }
      data = Buffer.concat(chunks);
    } finally {
      await handle.close();
    }
    const entryCount = validateZipEnvelope(data, this.limits);
    const zip = await JSZip.loadAsync(data);
    const entries = Object.values(zip.files);
    if (entries.length !== entryCount)
      throw new Error("ZIP 中包含重复或归一化冲突的条目");
    if (entries.length > this.limits.entries * 2 + 1)
      throw new Error("ZIP 条目数量超出导入上限");
    const names = new Set<string>();
    const files: {
      entry: JSZip.JSZipObject;
      relative: string;
    }[] = [];
    for (const entry of entries) {
      const original = entry.unsafeOriginalName ?? entry.name;
      const relative = relativeApplicationPath(
        entry.dir ? original.replace(/\/$/, "") : original
      );
      if (entry.dir) {
        if ((Number(entry.unixPermissions) & 0o170000) === 0o120000)
          throw new Error("ZIP 中含符号链接");
        continue;
      }
      const key = relative.toLowerCase();
      if (names.has(key)) throw new Error("ZIP 中包含重复文件名: " + relative);
      names.add(key);
      if ((Number(entry.unixPermissions) & 0o170000) === 0o120000)
        throw new Error("ZIP 中含符号链接: " + relative);
      if (relative === "manifest.json") continue;
      if (excluded(relative))
        throw new Error("ZIP 中含运行缓存或保留路径: " + relative);
      await applicationPath(this.root, relative);
      files.push({ entry, relative });
    }
    for (const file of files) {
      const segments = file.relative.toLowerCase().split("/");
      for (let i = 1; i < segments.length; i++)
        if (names.has(segments.slice(0, i).join("/")))
          throw new Error("ZIP 文件与目录路径冲突: " + file.relative);
    }
    if (files.length > this.limits.entries)
      throw new Error("ZIP 文件数量超出导入上限");
    const staging = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-config-import-")
    );
    let total = 0;
    const staged = async (
      entry: JSZip.JSZipObject,
      name: string,
      max = this.limits.file
    ) => {
      let size = 0;
      await pipeline(
        entry.nodeStream(),
        new Transform({
          transform: (chunk: Buffer, _encoding, done) => {
            size += chunk.length;
            total += chunk.length;
            done(
              size > max || total > this.limits.expanded
                ? new Error("ZIP 解压数据超出导入大小上限")
                : null,
              chunk
            );
          },
        }),
        createWriteStream(path.join(staging, name), { flags: "wx" })
      );
    };
    let heldImport: string | undefined;
    try {
      const manifestEntry = zip.file("manifest.json");
      if (!manifestEntry) throw new Error("ZIP 文件中未找到清单文件");
      await staged(manifestEntry, "manifest", 1024 ** 2);
      const manifest: Manifest = JSON.parse(
        await fs.readFile(path.join(staging, "manifest"), "utf8")
      );
      if (
        !manifest ||
        typeof manifest.timestamp !== "string" ||
        typeof manifest.app_version !== "string" ||
        !Number.isSafeInteger(manifest.file_count) ||
        manifest.file_count !== files.length
      )
        throw new Error("配置清单格式或文件数量不匹配");
      for (let i = 0; i < files.length; i++)
        await staged(files[i].entry, String(i));
      // CRC validation is deferred until bounded extraction has checked every expanded size.
      await JSZip.loadAsync(data, { checkCRC32: true });
      // Recheck all live destinations before the first write.
      for (const file of files) await applicationPath(this.root, file.relative);
      let imported = 0,
        merged = 0;
      const errors: string[] = [];
      const sessionIndex = files.findIndex(
        (file) =>
          file.relative.toLowerCase() === "llm-chat/session-repository.sqlite"
      );
      const toolIndex = files.findIndex(
        (file) => file.relative.toLowerCase() === "backend/tool-runtime.sqlite"
      );
      const domains = Object.entries(REPOSITORY_DOMAIN_PATHS)
        .map(([key, file]) => ({
          key,
          index: files.findIndex(
            (entry) => entry.relative.toLowerCase() === file
          ),
        }))
        .filter((entry) => entry.index >= 0);
      const domainIndices = new Set(domains.map((entry) => entry.index));
      if (domains.length && toolIndex < 0)
        throw new Error("配置包缺少配套工具数据库，请重新导出完整配置");
      if (toolIndex >= 0 && sessionIndex < 0)
        throw new Error("配置包缺少配套会话数据库，请重新导出完整配置");
      if (sessionIndex >= 0) {
        if (!this.repositories)
          throw new Error("业务后台暂不可用，请稍后重试配置导入");
        const operationId = crypto.randomUUID();
        const sessions = `llm-chat/session-transfer/${operationId}.sqlite`;
        const tools =
          toolIndex < 0
            ? undefined
            : `backend/tool-transfer/${operationId}.sqlite`;
        const domainFiles: RepositoryDomainFiles = {};
        for (const domain of domains)
          domainFiles[domain.key as keyof RepositoryDomainFiles] =
            `backend/repository-transfer/${operationId}-${domain.key}.sqlite`;
        const temporary: string[] = [];
        try {
          for (const [index, relative] of [
            [sessionIndex, sessions],
            [toolIndex, tools],
            ...domains.map(
              (domain) =>
                [
                  domain.index,
                  domainFiles[domain.key as keyof RepositoryDomainFiles],
                ] as const
            ),
          ] as const) {
            if (index < 0 || !relative) continue;
            const target = await applicationPath(this.root, relative);
            temporary.push(target);
            await writeAtomic(
              target,
              await fs.readFile(path.join(staging, String(index)))
            );
          }
          const fileManifest = `backend/repository-transfer/${operationId}-files.json`;
          const ordinary = files
            .map((file, index) => ({ file, index }))
            .filter(
              ({ index }) =>
                index !== sessionIndex &&
                index !== toolIndex &&
                !domainIndices.has(index)
            );
          const entries: { relative: string; staged: string }[] = [];
          for (const [index, entry] of ordinary.entries()) {
            const staged = `backend/repository-transfer/${operationId}-${index}.bin`;
            const target = await applicationPath(this.root, staged);
            temporary.push(target);
            await writeAtomic(
              target,
              await fs.readFile(path.join(staging, String(entry.index)))
            );
            entries.push({ relative: entry.file.relative, staged });
          }
          const manifestTarget = await applicationPath(this.root, fileManifest);
          temporary.push(manifestTarget);
          await writeAtomic(
            manifestTarget,
            Buffer.from(JSON.stringify(entries))
          );
          heldImport = operationId;
          const receipt = await this.repositories.call("repositories.import", {
            operationId,
            sessions,
            ...(tools ? { tools } : {}),
            ...(domains.length ? { domains: domainFiles } : {}),
            files: fileManifest,
            merge,
          });
          imported +=
            (toolIndex < 0 ? 1 : 2) + domains.length + (receipt.fileCount ?? 0);
          merged += receipt.mergedCount ?? 0;
        } finally {
          for (const target of temporary) {
            for (const suffix of ["", "-wal", "-shm", "-journal"])
              await fs.rm(target + suffix, { force: true });
          }
        }
      }
      for (let i = 0; i < files.length && sessionIndex < 0; i++) {
        if (i === sessionIndex || i === toolIndex || domainIndices.has(i))
          continue;
        const file = files[i];
        try {
          const target = await applicationPath(this.root, file.relative);
          let content = await fs.readFile(path.join(staging, String(i)));
          if (merge && file.relative.endsWith(".json")) {
            try {
              const existing = JSON.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(
                  await fs.readFile(target)
                )
              );
              const incoming = JSON.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(content)
              );
              content = Buffer.from(
                JSON.stringify(mergeJson(existing, incoming), null, 2)
              );
              merged++;
            } catch (error) {
              // Rust compatibility: malformed JSON and absent destinations use the imported bytes.
              if (
                !(error instanceof SyntaxError) &&
                !(error instanceof TypeError) &&
                (error as NodeJS.ErrnoException).code !== "ENOENT"
              )
                throw error;
            }
          }
          await writeAtomic(target, content);
          imported++;
        } catch (error) {
          errors.push(file.relative + ": " + (error as Error).message);
        }
      }
      if (errors.length)
        throw new Error(
          "导入了 " +
            imported +
            " 个文件，但有 " +
            errors.length +
            " 个错误:\n" +
            errors.join("\n")
        );
      return (
        "成功导入 " +
        imported +
        " 个文件" +
        (merge && merged ? "（其中 " + merged + " 个已合并）" : "") +
        "\n导出时间: " +
        manifest.timestamp +
        "\n导出版本: " +
        manifest.app_version
      );
    } finally {
      try {
        if (heldImport)
          await this.repositories!.call("repositories.finishImport", {
            operationId: heldImport,
          });
      } finally {
        await fs.rm(staging, { recursive: true, force: true });
      }
    }
  }
}
