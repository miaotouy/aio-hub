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

import {
  readResult,
  replayResult,
  saveResult,
  resultSave,
  resultDelete,
  prepareResultDelete,
  removeResult,
  cleanupResultDelete,
} from "./transcription-results";
import {
  removeOwnedFiles,
  releaseFrom,
  type AssetRelease,
  type AssetRemovalPreparation,
  type AssetRemovalTarget,
  type AssetRemovalResult,
} from "./removal";
import { TranscriptionBodyRetention } from "./transcription-retention";
import {
  ConversionWorkspaceRetention,
  holdConversionWorkspace,
} from "../documents/conversion-workspaces";
import { createModuleLogger } from "../../backend/logging";
import { ToolRuntimeError } from "../../backend/tools/types";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  absoluteFilePath,
  writeAtomic,
  canonicalPath,
} from "../host/application-files";
import {
  AssetStore,
  assetId,
  assetPath,
  assetTypes,
  binary,
  entryFromAsset,
  exists,
  hashFile,
  mergeOrigin,
  galleryModule,
  origin,
  record,
  text,
  typeDirectories,
} from "./asset-store";
import { assetTypeFor, detectAnimation, detectAssetMime } from "./asset-mime";
import { needsAnimationCheck } from "../../shared/animated-image";
import { needsMediaCheck } from "../../shared/media-formats";
import type { Asset, AssetType, CatalogEntry } from "./asset-store";
import {
  DocumentConverter,
  type PreparedDocument,
} from "../documents/document-converter";
import {
  transcriptionPublication,
  transcriptionResultPath,
} from "../host/transcription-result";
import type { AssetInspection } from "./types";
import { AssetImportTrace } from "./import-diagnostics";
import { galleryPage, previewCleanup, repairGalleryOrigins } from "./gallery";
import { publishGeneration } from "./gallery-history";
import type {
  AssetImportOptions,
  AssetImportWarning,
  DerivedDataInfo,
  GalleryModule,
  ListAssetsPaginatedPayload,
} from "../../types/asset-management";
class AssetRollbackError extends Error {
  constructor(
    readonly errors: unknown[],
    message: string
  ) {
    super(message);
    this.name = "AssetRollbackError";
  }
}
export interface AssetHost {
  root: string;
  galleryOutputs?: (module: GalleryModule) => Promise<Set<string>>;
  documents?: DocumentConverter;
  trashItem: (filename: string) => Promise<void>;
  emit: (event: string, payload: unknown) => void;
  inspectMedia: (
    filename: string,
    type: AssetType,
    generateThumbnail: boolean
  ) => Promise<AssetInspection>;
}

export interface BackupAssetSource {
  path: string | null;
  name: string;
  mimeType: string;
  missingReason: string | null;
}
export interface BackupAssetAccess {
  describe(id: string): Promise<BackupAssetSource>;
  existing(id: string): Promise<Asset | null>;
  restore(
    input: { path: string; name: string; mimeType: string },
    sourcePath: string
  ): Promise<Asset>;
}

const retentionLogger = createModuleLogger("backend/assets/retention");
/** One durable catalog owner across renderer windows; operations serialize through a single queue. */
export class AssetManager {
  private store: AssetStore;
  private checkedMedia = new WeakSet<CatalogEntry>();
  private documents: DocumentConverter;
  private queue = Promise.resolve<unknown>(undefined);
  private closing = false;
  private retention = new TranscriptionBodyRetention();
  private temporaryRetention: ConversionWorkspaceRetention;
  private retentionPhase: "transcription" | "conversion" = "transcription";
  private retentionTimer?: ReturnType<typeof setTimeout>;
  constructor(private host: AssetHost) {
    this.store = new AssetStore(host.root);
    this.temporaryRetention = new ConversionWorkspaceRetention(host.root);
    this.documents =
      host.documents ??
      new DocumentConverter({ ...host, detectMime: detectAssetMime });
    this.scheduleRetention(10_000);
  }
  private scheduleRetention(delay: number) {
    if (this.closing) return;
    if (this.retentionTimer) clearTimeout(this.retentionTimer);
    this.retentionTimer = setTimeout(() => {
      this.retentionTimer = undefined;
      void this.pruneRetainedFiles().then(
        (result) => {
          if (result.failed)
            retentionLogger.warn(
              "部分旧正文或转换暂存暂时无法清理，将在后续扫描重试",
              { count: result.failed }
            );
          this.scheduleRetention(result.pending ? 250 : 60 * 60 * 1000);
        },
        (error) => {
          retentionLogger.warn(
            "旧正文与转换暂存清理暂时无法进行，将在后续扫描重试",
            error
          );
          this.scheduleRetention(60 * 60 * 1000);
        }
      );
    }, delay);
    this.retentionTimer.unref?.();
  }
  private async pruneRetainedFiles() {
    const transcription = this.retentionPhase === "transcription";
    const result = await (transcription
      ? this.pruneTranscriptionBodies()
      : this.pruneTemporaryWorkspaces());
    if (!result.pending) {
      this.retentionPhase = transcription ? "conversion" : "transcription";
      if (transcription) return { ...result, pending: true };
    }
    return result;
  }
  /** Queued maintenance shares the physical catalog owner with imports and restore. */
  pruneTemporaryWorkspaces(now = Date.now()) {
    if (this.closing) return Promise.reject(Error("资产目录正在退出"));
    const work = this.queue
      .catch(() => {})
      .then(async () => {
        await this.store.selectRoot();
        return this.temporaryRetention.step(this.store, now);
      });
    this.queue = work;
    return work;
  }
  /** Maintenance uses the catalog queue; callers cannot select files or a different root. */
  pruneTranscriptionBodies() {
    if (this.closing) return Promise.reject(Error("资产目录正在退出"));
    const work = this.queue
      .catch(() => {})
      .then(async () => {
        await this.store.selectRoot();
        return this.retention.step(this.store);
      });
    this.queue = work;
    return work;
  }
  run(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error("资产目录正在退出"));
    const trace = [
      "import_asset_from_path",
      "import_asset_from_bytes",
    ].includes(name)
      ? new AssetImportTrace()
      : undefined;
    if (trace)
      trace.inputKind = name === "import_asset_from_bytes" ? "bytes" : "path";
    const operation = this.queue
      .catch(() => {})
      .then(async () => {
        trace?.add("queue", performance.now() - trace.started);
        try {
          if (trace) {
            await trace.measure("selectRoot", () => this.store.selectRoot());
          } else {
            await this.store.selectRoot(name === "rebuild_catalog_index");
          }
          if (
            name === "list_gallery_assets" ||
            (name === "list_assets_paginated" &&
              record(args.payload).filterOrigin === "generated")
          )
            await repairGalleryOrigins(this.store, this.host);
          const snapshot = this.store.entries;
          try {
            return await this.command(name, args, trace);
          } catch (error) {
            this.store.entries = snapshot;
            throw error;
          }
        } catch (error) {
          trace?.record(this.host.root, error);
          throw error;
        }
      });
    this.queue = operation;
    return operation;
  }
  /** Freeze catalog reads and writes until the archive consumer releases its file view. */
  archiveScope<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error("资产目录正在退出"));
    const operation = this.queue
      .catch(() => {})
      .then(async () => {
        await this.retention.reset();
        await this.temporaryRetention.reset();
        this.retentionPhase = "transcription";
        return action();
      })
      .finally(() => {
        // The archive may have replaced the catalog or its root setting, including after compensation.
        this.store.invalidate();
      });
    this.queue = operation;
    return operation;
  }
  /** Read the published catalog before the durable receipt; never create a restored custom root here. */
  async validateArchive(paths?: readonly string[]): Promise<void> {
    if (
      paths &&
      !paths.some((path) =>
        /^(?:app-settings\/settings\.json)$|(?:^|\/)\.catalog\/assets\.jsonl$/i.test(
          path
        )
      )
    )
      return;
    const restored = new AssetStore(this.host.root);
    await restored.selectRoot(false, { createRoot: false });
  }
  /** Hold the catalog owner across a backup operation so root changes and deletions cannot race it. */
  withBackupAssets<T>(
    task: (assets: BackupAssetAccess) => Promise<T>
  ): Promise<T> {
    if (this.closing) return Promise.reject(new Error("资产目录正在退出"));
    const operation = this.queue
      .catch(() => {})
      .then(async () => {
        await this.retention.reset();
        await this.temporaryRetention.reset();
        this.retentionPhase = "transcription";
        await this.store.selectRoot();
        const snapshot = this.store.entries;
        const existing = async (id: string) => {
          const entry = this.store.entries.get(assetId(id));
          if (!entry) return null;
          const full = await assetPath(this.store.root, entry.path);
          try {
            const info = await fs.lstat(full);
            if (!info.isFile() || info.isSymbolicLink()) return null;
            return this.store.asset(entry);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw error;
          }
        };
        try {
          return await task({
            existing,
            describe: async (id) => {
              try {
                const asset = await existing(id);
                if (!asset)
                  return {
                    path: null,
                    name: id,
                    mimeType: "application/octet-stream",
                    missingReason: "资产或原始文件不存在",
                  };
                return {
                  path: await assetPath(this.store.root, asset.path),
                  name: asset.name,
                  mimeType: asset.mimeType,
                  missingReason: null,
                };
              } catch (error) {
                return {
                  path: null,
                  name: id,
                  mimeType: "application/octet-stream",
                  missingReason: String(error),
                };
              }
            },
            restore: async (input, sourcePath) =>
              this.importAsset(
                {
                  originalPath: input.path,
                  originalName: input.name,
                  originalMimeType: input.mimeType,
                  options: {
                    enableDeduplication: true,
                    generateThumbnail: false,
                    origin: {
                      type: "local",
                      source: sourcePath,
                      sourceModule: "recall",
                    },
                  },
                },
                false,
                true
              ) as Promise<Asset>,
          });
        } catch (error) {
          const created = [...this.store.entries.values()].filter(
            (entry) => !snapshot.has(entry.id)
          );
          if (this.store.entries !== snapshot) {
            try {
              await this.store.save(snapshot);
            } catch (rollback) {
              throw new AssetRollbackError(
                [error, rollback],
                "恢复失败，资产索引回滚失败；本次文件已保留，请检查存储权限"
              );
            }
          }
          const failures: unknown[] = [];
          for (const entry of created) {
            try {
              const full = await assetPath(this.store.root, entry.path);
              await fs.rm(full, { force: true });
              await fs.rm(
                await assetPath(
                  this.store.root,
                  ".thumbnails/" + entry.id + ".jpg"
                ),
                { force: true }
              );
              await this.syncMonth(path.dirname(full));
              try {
                try {
                  this.host.emit("asset-deleted", { assetId: entry.id });
                } catch {
                  /* Catalog removal remains committed if notification fails. */
                }
              } catch {
                /* The catalog deletion is committed. */
              }
            } catch (cleanup) {
              failures.push(cleanup);
            }
          }
          if (failures.length)
            throw new AssetRollbackError(
              [error, ...failures],
              "恢复失败，部分新建资产文件清理失败，请检查存储权限"
            );
          throw error;
        }
      });
    this.queue = operation;
    return operation;
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    if (this.retentionTimer) clearTimeout(this.retentionTimer);
    await this.queue.catch(() => {});
    try {
      await this.retention.reset();
    } finally {
      await this.temporaryRetention.reset();
    }
  }

  private async findBackupDuplicate(
    hash: string
  ): Promise<CatalogEntry | undefined> {
    // Backup restore uses exact original bytes across the catalog. Conversion aliases stay separate.
    for (const entry of this.store.entries.values()) {
      if (entry.sha256 !== hash) continue;
      const full = await assetPath(this.store.root, entry.path);
      if ((await exists(full)) && (await hashFile(full)) === hash) return entry;
    }
  }

  private progress(
    originalPath: string,
    phase: string,
    convertedName: string | null = null
  ) {
    this.host.emit("asset-import-progress", {
      originalPath,
      phase,
      detail: null,
      convertedName,
    });
  }
  private async update(
    entry: CatalogEntry,
    event = "asset-updated"
  ): Promise<Asset> {
    await this.store.save(new Map(this.store.entries).set(entry.id, entry));
    const asset = await this.store.asset(entry);
    this.host.emit(event, asset);
    return asset;
  }
  private async syncMonth(parent: string) {
    try {
      await this.store.monthIndex(parent);
    } catch (error) {
      console.warn("资产月度索引保存失败，可通过重建哈希索引恢复", error);
    }
  }
  // 旧索引可能把纯音轨放在 videos/，也可能把有画面的 Ogg 放在 audio/。
  // 只在实际使用时检查，保留 ID 和路径，后续目录写入会带上纠正后的类型。
  private async checkMedia(entry: CatalogEntry) {
    if (this.checkedMedia.has(entry)) return;
    if (needsAnimationCheck(entry.mimeType, entry.animated)) {
      const full = await assetPath(this.store.root, entry.path);
      entry.animated = await detectAnimation(full, entry.mimeType).catch(
        () => undefined
      );
      this.checkedMedia.add(entry);
      return;
    }
    if (!needsMediaCheck(entry.mimeType, entry.name)) return;
    const full = await assetPath(this.store.root, entry.path);
    if (!(await exists(full))) return;
    const mime = await detectAssetMime(
      full,
      entry.name,
      this.store.ffprobePath
    );
    if (mime.startsWith("audio/") || mime.startsWith("video/")) {
      entry.assetType = mime.startsWith("audio/") ? "audio" : "video";
      entry.mimeType = mime;
    }
    this.checkedMedia.add(entry);
  }

  private async findHash(
    hash: string,
    type?: AssetType
  ): Promise<CatalogEntry | undefined> {
    if (!/^[a-f0-9]{64}$/i.test(hash)) throw new Error("资产哈希需为 SHA-256");
    const month = new Date().toISOString().slice(0, 7);
    let original: CatalogEntry | undefined;
    for (const entry of this.store.entries.values()) {
      if (entry.sha256 !== hash && entry.originalSha256 !== hash) continue;
      const folder = path.posix.dirname(entry.path);
      if (
        !assetTypes.some(
          (kind) => folder === typeDirectories[kind] + "/" + month
        )
      )
        continue;
      await this.checkMedia(entry);
      if (type && entry.assetType !== type) continue;
      if (await exists(await assetPath(this.store.root, entry.path))) {
        // Prefer a completed conversion when the original-format asset was imported earlier.
        if (entry.originalSha256 === hash) return entry;
        original ??= entry;
      }
    }
    if (original) return original;
    for (const kind of type ? [type] : assetTypes) {
      const directory = typeDirectories[kind] + "/" + month;
      const file = await assetPath(this.store.root, directory + "/.index.json");
      if (!(await exists(file))) continue;
      const index = record(JSON.parse(await fs.readFile(file, "utf8")));
      const filenames = index[hash];
      if (!Array.isArray(filenames)) continue;
      for (const filename of filenames) {
        const relative = directory + "/" + assetId(filename);
        const full = await assetPath(this.store.root, relative);
        if (await exists(full)) {
          const entry = await this.buildEntry(relative);
          // A stale month index cannot associate an unrelated file with this hash.
          if (entry.sha256 === hash) return entry;
        }
      }
    }
  }
  private options(value: unknown): AssetImportOptions {
    if (value == null) return {};
    const input = record(value);
    for (const key of ["generateThumbnail", "enableDeduplication"])
      if (input[key] != null && typeof input[key] !== "boolean")
        throw new Error("资产导入选项无效");
    return {
      ...input,
      ...(input.origin == null ? {} : { origin: origin(input.origin) }),
    } as AssetImportOptions;
  }
  private async importAsset(
    args: Record<string, unknown>,
    fromBytes: boolean,
    backupRaw = false,
    trace?: AssetImportTrace
  ): Promise<unknown> {
    const timing = trace ?? new AssetImportTrace();
    timing.inputKind = backupRaw ? "restore" : fromBytes ? "bytes" : "path";
    timing.beginProcessing();
    timing.catalogEntries = this.store.entries.size;
    try {
      const result = await this.importAssetContent(
        args,
        fromBytes,
        backupRaw,
        timing
      );
      timing.record(this.host.root);
      return result;
    } catch (error) {
      // run() records ordinary imports, including failures before this method.
      if (!trace) timing.record(this.host.root, error);
      throw error;
    }
  }
  private async importAssetContent(
    args: Record<string, unknown>,
    fromBytes: boolean,
    backupRaw: boolean,
    timing: AssetImportTrace
  ): Promise<unknown> {
    const options = this.options(args.options);
    timing.deduplicationEnabled = options.enableDeduplication !== false;
    timing.thumbnailRequested = options.generateThumbnail !== false;
    const originalPath = fromBytes ? "" : absoluteFilePath(args.originalPath);
    let name =
      fromBytes || backupRaw
        ? path.basename(text(args.originalName))
        : path.basename(originalPath);
    if (!name || name === "." || name === "..")
      throw new Error("资产文件名无效");
    timing.sourceName = name;
    const newOrigin = origin(
      options.origin ?? {
        type: fromBytes ? "clipboard" : "local",
        source: fromBytes ? "clipboard" : originalPath,
        sourceModule: options.sourceModule ?? "unknown",
      }
    );
    timing.sourceModule = newOrigin.sourceModule;
    const id = randomUUID();
    const temporary = await assetPath(
      this.store.root,
      ".incoming/" + id + "/" + name
    );
    let target: string | undefined,
      prepared: PreparedDocument | undefined,
      saved = false;
    let sourceBytes: Uint8Array | undefined;
    let retryOriginalDuplicate = false;
    let releaseTemporary: (() => void) | undefined;
    const warnings: AssetImportWarning[] = [];
    const duplicate = (
      hash: string | undefined,
      type: AssetType,
      beforePreparation = false
    ) =>
      timing.measure("deduplicate", async () => {
        if (!hash) return;
        const existing = backupRaw
          ? await this.findBackupDuplicate(hash)
          : await this.findHash(hash, type);
        if (!existing) return;
        if (
          beforePreparation &&
          (await this.documents.shouldPrepareAgain(
            existing.name,
            existing.mimeType
          ))
        ) {
          retryOriginalDuplicate = true;
          return;
        }
        let asset: Asset;
        const updated = structuredClone(existing);
        if (mergeOrigin(updated, newOrigin)) {
          asset = await this.update(updated, "asset-imported");
        } else {
          asset = await this.store.asset(existing);
          this.host.emit("asset-imported", asset);
        }
        timing.asset = asset;
        timing.outcome = "deduplicated";
        return asset;
      });
    this.progress(originalPath, "preparing");
    try {
      await timing.measure("sourceCopy", async () => {
        await fs.mkdir(path.dirname(temporary), { recursive: true });
        releaseTemporary = await holdConversionWorkspace(
          path.dirname(temporary)
        );
        if (fromBytes) {
          if (args.bytesBase64 != null) {
            if (typeof args.bytesBase64 !== "string" || args.bytes != null)
              throw new TypeError("资产内容需为有效 Base64 或字节数组");
            try {
              sourceBytes = Buffer.from(atob(args.bytesBase64), "latin1");
            } catch {
              throw new TypeError("资产 Base64 内容无效");
            }
          } else {
            sourceBytes = binary(args.bytes);
          }
          timing.sourceSize = sourceBytes.byteLength;
          await fs.writeFile(temporary, sourceBytes);
        } else {
          const info = await fs.stat(originalPath);
          if (!info.isFile()) throw new Error("导入路径需为普通文件");
          timing.sourceSize = info.size;
          await fs.copyFile(originalPath, temporary);
        }
      });
      let { mimeType, type } = await timing.measure(
        "detectSource",
        async () => {
          const mimeType = backupRaw
            ? text(args.originalMimeType)
            : await detectAssetMime(temporary, name, this.store.ffprobePath);
          const type = await assetTypeFor(
            mimeType,
            temporary,
            !fromBytes && !backupRaw
          );
          return { mimeType, type };
        }
      );
      const originalHash =
        options.enableDeduplication === false
          ? undefined
          : await (async () => {
              this.progress(originalPath, "hashing");
              return timing.measure("hashSource", async () =>
                sourceBytes
                  ? createHash("sha256").update(sourceBytes).digest("hex")
                  : hashFile(temporary)
              );
            })();
      const before = await duplicate(
        originalHash,
        type,
        !fromBytes && !backupRaw
      );
      if (before)
        return fromBytes || backupRaw ? before : { asset: before, warnings };
      if (!fromBytes && !backupRaw) {
        prepared = await timing.measure("prepareDocument", () =>
          this.documents.prepare(
            temporary,
            path.dirname(temporary),
            originalPath,
            undefined,
            undefined,
            mimeType
          )
        );
        warnings.push(...prepared.warnings);
      }
      const source = prepared?.path ?? temporary;
      const converted = source !== temporary;
      timing.converted = converted;
      const convertedName = converted ? path.basename(source) : null;
      let sha256 = originalHash;
      // Only a retained legacy original deferred by shouldPrepareAgain needs another lookup.
      // No catalog writer can intervene while this import holds the directory queue.
      if (prepared && !converted && retryOriginalDuplicate) {
        const unchanged = await duplicate(originalHash, type);
        if (unchanged) return { asset: unchanged, warnings };
      }
      if (converted) {
        name = path.basename(source);
        ({ mimeType, type } = await timing.measure(
          "detectConverted",
          async () => {
            const mimeType = await detectAssetMime(source);
            return { mimeType, type: await assetTypeFor(mimeType, source) };
          }
        ));
        if (originalHash) {
          this.progress(originalPath, "hashing", convertedName);
          sha256 = await timing.measure("hashConverted", () =>
            hashFile(source)
          );
          const after = await duplicate(sha256, type);
          if (after) return { asset: after, warnings };
        }
      }
      let folder =
        typeDirectories[type] + "/" + new Date().toISOString().slice(0, 7);
      if (options.subfolder != null) {
        folder = text(options.subfolder).replace(/[^\p{L}\p{N}_-]/gu, "");
        if (!folder) throw new Error("资产子目录需包含字母、数字或下划线");
      }
      const relative = folder + "/" + id + (path.extname(name) || ".bin");
      target = await assetPath(this.store.root, relative);
      this.progress(originalPath, "copying", convertedName);
      const destination = target;
      await timing.measure("moveFile", async () => {
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.rename(source, destination);
      });
      if (
        options.generateThumbnail !== false &&
        ["image", "audio"].includes(type)
      )
        this.progress(originalPath, "thumbnailing", convertedName);
      const inspected = await timing.measure("inspectMedia", () =>
        this.host.inspectMedia(
          destination,
          type,
          options.generateThumbnail !== false
        )
      );
      const animated =
        backupRaw || !needsAnimationCheck(mimeType)
          ? undefined
          : await detectAnimation(destination, mimeType, sourceBytes).catch(
              () => undefined
            );
      const asset: Asset = {
        id,
        name,
        type,
        mimeType,
        path: relative,
        size: (await fs.stat(target)).size,
        createdAt: new Date().toISOString(),
        sourceModule: newOrigin.sourceModule,
        origins: [newOrigin],
        metadata: {
          ...inspected.metadata,
          ...(animated === undefined ? {} : { animated }),
          ...(sha256 ? { sha256 } : {}),
          ...(converted && originalHash
            ? { originalSha256: originalHash }
            : {}),
        },
      };
      timing.asset = asset;
      if (inspected.thumbnail) {
        asset.thumbnailPath = ".thumbnails/" + id + ".jpg";
        const thumbnail = await assetPath(this.store.root, asset.thumbnailPath);
        const thumbnailBytes = inspected.thumbnail;
        await timing.measure("writeThumbnail", () =>
          writeAtomic(thumbnail, thumbnailBytes)
        );
      }
      asset.metadata!.importTiming = timing.snapshot();
      const entry = entryFromAsset(asset);
      if (!backupRaw) this.checkedMedia.add(entry);
      await timing.measure("saveCatalog", () =>
        this.store.save(new Map(this.store.entries).set(id, entry))
      );
      saved = true;
      await timing.measure("syncMonth", () =>
        this.syncMonth(path.dirname(destination))
      );
      this.host.emit("asset-imported", asset);
      timing.asset = asset;
      timing.outcome = "created";
      return fromBytes || backupRaw ? asset : { asset, warnings };
    } finally {
      await timing.measure("cleanup", async () => {
        try {
          try {
            await prepared?.cleanup();
          } finally {
            await fs.rm(path.dirname(temporary), {
              recursive: true,
              force: true,
            });
          }
        } finally {
          releaseTemporary?.();
        }
        if (!saved && target) {
          await fs.rm(target, { force: true });
          await fs.rm(
            await assetPath(this.store.root, ".thumbnails/" + id + ".jpg"),
            { force: true }
          );
        }
      });
    }
  }
  private async buildEntry(relative: string): Promise<CatalogEntry> {
    const full = await assetPath(this.store.root, relative);
    const info = await fs.stat(full);
    if (!info.isFile()) throw new Error("资产需为普通文件");
    const id = assetId(path.posix.parse(relative).name);
    const existing = this.store.entries.get(id);
    const old = existing?.path === relative ? existing : undefined;
    const mimeType = await detectAssetMime(full, full, this.store.ffprobePath);
    const assetType = await assetTypeFor(mimeType, full);
    const entry: CatalogEntry = {
      id,
      path: relative,
      name: old?.name ?? path.basename(full),
      size: info.size,
      mimeType,
      assetType,
      createdAt: old?.createdAt ?? info.birthtime.toISOString(),
      origins: structuredClone(old?.origins ?? []),
      ...(old ? structuredClone(old) : {}),
      sha256: await hashFile(full),
      ...(old ? { path: relative, size: info.size } : {}),
      ...(assetType === "audio" || assetType === "video"
        ? { assetType, mimeType }
        : {}),
    };
    this.checkedMedia.add(entry);
    return entry;
  }
  private async scan(): Promise<string[]> {
    const files = new Set<string>();
    for (const directory of Object.values(typeDirectories)) {
      const full = await assetPath(this.store.root, directory);
      if (!(await exists(full))) continue;
      for (const month of await fs.readdir(full, { withFileTypes: true })) {
        if (!month.isDirectory() || month.isSymbolicLink()) continue;
        const folder = directory + "/" + month.name;
        const resolved = await assetPath(this.store.root, folder);
        for (const item of await fs.readdir(resolved, { withFileTypes: true }))
          if (
            item.isFile() &&
            !item.isSymbolicLink() &&
            !item.name.startsWith(".")
          )
            files.add(folder + "/" + item.name);
      }
    }
    for (const entry of this.store.entries.values())
      if (await exists(await assetPath(this.store.root, entry.path)))
        files.add(entry.path);
    return [...files];
  }
  private async listAll(): Promise<Asset[]> {
    const files = await this.scan();
    const entries = new Map(this.store.entries);
    const visible: CatalogEntry[] = [];
    for (const relative of files) {
      const id = assetId(path.posix.parse(relative).name);
      let entry = entries.get(id);
      if (entry && entry.path !== relative)
        throw new Error("目录中存在重复资产 ID，请先重命名同名文件后重建索引");
      if (!entry) {
        entry = await this.buildEntry(relative);
        entries.set(id, entry);
      }
      visible.push(entry);
    }
    if (entries.size !== this.store.entries.size)
      await this.store.save(entries);
    return Promise.all(visible.map((entry) => this.store.asset(entry)));
  }
  private async rebuild(catalog: boolean): Promise<string> {
    const files = await this.scan(),
      entries = new Map<string, CatalogEntry>();
    for (let index = 0; index < files.length; index++) {
      const entry = await this.buildEntry(files[index]);
      if (entries.has(entry.id))
        throw new Error("目录中存在重复资产 ID，请先重命名同名文件后重建索引");
      entries.set(entry.id, entry);
      this.host.emit("rebuild-index-progress", {
        current: index + 1,
        total: files.length,
        currentType: typeDirectories[entry.assetType],
      });
    }
    await this.store.save(entries);
    const parents = new Set(
      files.map((relative) =>
        path.dirname(path.join(this.store.root, relative))
      )
    );
    for (const parent of parents) await this.store.monthIndex(parent);
    return (
      (catalog ? "目录索引" : "哈希索引") +
      "重建完成，共处理 " +
      files.length +
      " 个资产。"
    );
  }
  private async remove(entry: CatalogEntry): Promise<void> {
    const full = await assetPath(this.store.root, entry.path);
    // Keep the entry for explicit retry until all unshared owned files are recycled.
    await removeOwnedFiles(this.store, entry, (filename) =>
      this.host.trashItem(filename)
    );
    const entries = new Map(this.store.entries);
    entries.delete(entry.id);
    await this.store.save(entries);
    await this.syncMonth(path.dirname(full));
    try {
      this.host.emit("asset-deleted", { assetId: entry.id });
    } catch {
      /* Catalog removal remains committed if notification fails. */
    }
  }
  private async paginate(value: unknown) {
    const input = record(value) as unknown as ListAssetsPaginatedPayload;
    if (
      !Number.isSafeInteger(input.page) ||
      input.page < 1 ||
      !Number.isSafeInteger(input.pageSize) ||
      input.pageSize < 1 ||
      !["date", "name", "size"].includes(input.sortBy) ||
      !["asc", "desc"].includes(input.sortOrder)
    )
      throw new Error("资产分页参数无效");
    const all = [...this.store.entries.values()];
    const counts = new Map<string, number>();
    if (input.showDuplicatesOnly)
      for (const entry of all)
        if (entry.sha256)
          counts.set(entry.sha256, (counts.get(entry.sha256) ?? 0) + 1);
    const filterOrigin =
      input.filterOrigin === "all" ? undefined : input.filterOrigin;
    const filterModule =
      input.filterSourceModule === "all" ? undefined : input.filterSourceModule;
    const filtered = all.filter(
      (entry) =>
        (!input.filterType ||
          input.filterType === "all" ||
          entry.assetType === input.filterType) &&
        ((!filterOrigin && !filterModule) ||
          entry.origins.some(
            (item) =>
              (!filterOrigin || item.type === filterOrigin) &&
              (!filterModule || item.sourceModule === filterModule)
          )) &&
        (!input.searchQuery ||
          entry.name.toLowerCase().includes(input.searchQuery.toLowerCase())) &&
        (!input.showDuplicatesOnly ||
          (!!entry.sha256 && (counts.get(entry.sha256) ?? 0) > 1))
    );
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    filtered.sort((a, b) => {
      const result =
        input.sortBy === "size"
          ? a.size - b.size
          : input.sortBy === "name"
            ? compare(a.name, b.name)
            : compare(a.createdAt, b.createdAt);
      return (
        (input.sortOrder === "asc" ? result : -result) || compare(a.id, b.id)
      );
    });
    const start = (input.page - 1) * input.pageSize,
      totalPages = Math.ceil(filtered.length / input.pageSize);
    return {
      items: await Promise.all(
        filtered
          .slice(start, start + input.pageSize)
          .map((entry) => this.store.asset(entry))
      ),
      totalItems: filtered.length,
      totalPages,
      hasMore: input.page < totalPages,
      page: input.page,
    };
  }
  private async derivedPath(relative: string): Promise<string> {
    const full = await assetPath(this.store.root, relative);
    const resolved = await canonicalPath(full);
    const root = await canonicalPath(this.store.root);
    const rel = path.relative(root, resolved).split("\\").join("/");
    if (
      [".catalog", ".thumbnails", ".incoming"].includes(rel.split("/")[0]) ||
      path.basename(full) === ".index.json"
    )
      throw new Error("衍生数据路径指向资产内部索引或缓存");
    for (const entry of this.store.entries.values())
      if (
        (await canonicalPath(await assetPath(this.store.root, entry.path))) ===
        resolved
      )
        throw new Error("衍生数据路径指向原始资产，已保留该文件");
    return full;
  }
  private async evaluateRelease(
    entry: CatalogEntry | undefined,
    release: AssetRelease
  ): Promise<AssetRemovalResult> {
    if (!entry) return { removed: false, asset: null };
    const { next, sourceCount, changed, retained, requiresConfirmation } =
      releaseFrom(entry, release);
    if (!retained) return { removed: true, asset: null, sourceCount };
    return {
      removed: false,
      sourceCount,
      requiresConfirmation,
      asset: changed ? await this.update(next) : await this.store.asset(entry),
    };
  }
  private async command(
    name: string,
    args: Record<string, unknown>,
    trace?: AssetImportTrace
  ): Promise<unknown> {
    switch (name) {
      case "list_gallery_assets":
        return galleryPage(this.store, this.host.root, args);
      case "preview_gallery_cleanup":
        return previewCleanup(this.store, this.host.root, args);
      case "save_asset_generation": {
        const entry = this.store.get(args.assetId);
        const next = await publishGeneration(
          this.store,
          entry,
          record(args.metadata)
        );
        return this.update(next);
      }
      case "set_asset_favorite":
      case "set_gallery_discarded": {
        const entry = structuredClone(this.store.get(args.assetId));
        const favorite = name === "set_asset_favorite";
        const module =
          favorite && args.sourceModule === undefined
            ? undefined
            : galleryModule(args.sourceModule);
        const source = entry.origins.find(
          (item) => item.type === "generated" && item.sourceModule === module
        );
        if (module && !source)
          throw new ToolRuntimeError(
            "GALLERY_SOURCE_MISSING",
            "生成来源已移除，请刷新画廊"
          );
        const now = new Date().toISOString();
        if (favorite) {
          if (args.favorite !== true) throw Error("收藏参数无效");
          entry.favoritedAt ??= now;
          if (source) delete source.discardedAt;
          return {
            asset: await this.update(entry),
            requiresConfirmation: false,
          };
        }
        if (!source || typeof args.discarded !== "boolean")
          throw Error("弃用参数无效");
        if (args.discarded) {
          if (entry.favoritedAt)
            throw new ToolRuntimeError("ASSET_FAVORITED", "请先取消收藏再弃用");
          source.discardedAt ??= now;
        } else delete source.discardedAt;
        return this.update(entry);
      }
      case "_prepare_asset_removal": {
        const id = assetId(args.assetId),
          entry = this.store.entries.get(id);
        const release = args.release as AssetRelease | undefined;
        if (release) {
          const result = await this.evaluateRelease(entry, release);
          if (!result.removed)
            return {
              kind: "retained",
              result,
            } satisfies AssetRemovalPreparation;
        }
        if (
          entry &&
          args.relativePath !== undefined &&
          (await assetPath(this.store.root, args.relativePath)) !==
            (await assetPath(this.store.root, entry.path))
        )
          throw Error("资产路径与 ID 不匹配");
        return {
          kind: "remove",
          target: {
            root: this.store.root,
            assetId: id,
            ...(entry ? { path: entry.path } : {}),
            release,
          },
        } satisfies AssetRemovalPreparation;
      }
      case "_finish_asset_removal": {
        const target = args as unknown as AssetRemovalTarget;
        if (target.root !== this.store.root)
          throw Error("资产目录已切换，请切回原目录后重试删除");
        const entry = this.store.entries.get(target.assetId);
        if (!entry)
          return {
            removed: !target.release,
            asset: null,
          } satisfies AssetRemovalResult;
        if (target.path !== entry.path)
          throw Error("资产路径已更新，请重新确认删除");
        const result = target.release
          ? await this.evaluateRelease(entry, target.release)
          : { removed: true, asset: null };
        if (!result.removed) return result;
        await this.remove(entry);
        return result;
      }
      case "_prepare_transcription_delete":
        return prepareResultDelete(this.store, resultDelete(args));
      case "_delete_transcription_result": {
        const { target, ...command } = args;
        const result = await removeResult(
          this.store,
          resultDelete(command),
          target as import("../../shared/transcription/results").TranscriptionResultDeleteTarget
        );
        try {
          const entry = this.store.entries.get(result.assetId);
          if (entry)
            this.host.emit("asset-updated", await this.store.asset(entry));
        } catch {
          /* Deletion is already committed. */
        }
        return result;
      }
      case "_cleanup_transcription_delete": {
        const { target, ...command } = args;
        return cleanupResultDelete(
          this.store,
          resultDelete(command),
          target as import("../../shared/transcription/results").TranscriptionResultDeleteTarget
        );
      }
      case "_read_transcription_result":
        return readResult(this.store, assetId(args.assetId));
      case "_replay_transcription_result":
        return replayResult(this.store, resultSave(args));
      case "_save_transcription_result": {
        const result = await saveResult(this.store, resultSave(args));
        this.retention.request(result.assetId);
        this.retentionPhase = "transcription";
        this.scheduleRetention(1000);
        try {
          this.host.emit(
            "asset-updated",
            await this.store.asset(this.store.get(result.assetId))
          );
        } catch {
          /* A committed edit remains accepted if notification fails. */
        }
        return result;
      }
      case "_publish_transcription": {
        const input = transcriptionPublication(args);
        const current = await this.store.asset(this.store.get(input.assetId));
        if ("path" in input && input.path !== transcriptionResultPath(current))
          throw new Error("转写结果与当前资产不匹配");
        const { assetId, ...data } = input;
        return this.command("update_asset_derived_data", {
          assetId,
          key: "transcription",
          data,
        });
      }
      case "detect_libreoffice_path":
      case "detect_asset_manager_document_converters":
      case "check_asset_manager_document_converter":
        return this.documents.command(name, args);
      case "convert_legacy_document":
        return this.documents.preview(args.path, this.store.root);
      case "get_asset_base_path":
        return this.store.root;
      case "import_asset_from_path":
        return this.importAsset(args, false, false, trace);
      case "import_asset_from_bytes":
        return this.importAsset(args, true, false, trace);
      case "list_all_assets":
        return this.listAll();
      case "get_asset_by_id": {
        const entry = this.store.entries.get(assetId(args.assetId));
        if (!entry) return null;
        await this.checkMedia(entry);
        return this.store.asset(entry);
      }
      case "get_asset_binary":
        return Array.from(
          await fs.readFile(await assetPath(this.store.root, args.relativePath))
        );
      case "get_asset_base64":
        return (
          await fs.readFile(await assetPath(this.store.root, args.relativePath))
        ).toString("base64");
      case "read_text_file": {
        const bytes = await fs.readFile(
          await assetPath(this.store.root, args.relativePath)
        );
        if (bytes.includes(0)) throw new Error("文件不是有效的文本文件");
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      }
      case "list_assets_paginated":
        return this.paginate(args.payload);
      case "get_asset_stats": {
        const stats = {
          totalAssets: 0,
          totalSize: 0,
          typeCounts: Object.create(null) as Record<string, number>,
          sourceModuleCounts: Object.create(null) as Record<string, number>,
          originCounts: Object.create(null) as Record<string, number>,
        };
        for (const entry of this.store.entries.values()) {
          stats.totalAssets++;
          stats.totalSize += entry.size;
          stats.typeCounts[entry.assetType] =
            (stats.typeCounts[entry.assetType] ?? 0) + 1;
          for (const type of new Set(entry.origins.map((item) => item.type)))
            stats.originCounts[type] = (stats.originCounts[type] ?? 0) + 1;
          for (const module of new Set(
            entry.origins.map((item) => item.sourceModule)
          ))
            stats.sourceModuleCounts[module] =
              (stats.sourceModuleCounts[module] ?? 0) + 1;
        }
        return stats;
      }
      case "find_asset_by_hash": {
        const entry = await this.findHash(text(args.hash));
        if (!entry) return null;
        if (args.sourceToAdd != null) {
          const next = structuredClone(entry),
            added = origin(args.sourceToAdd);
          if (mergeOrigin(next, added)) return this.update(next);
        }
        return this.store.asset(entry);
      }
      case "add_asset_source": {
        const entry = structuredClone(this.store.get(args.assetId)),
          added = origin(args.origin);
        return mergeOrigin(entry, added)
          ? this.update(entry)
          : this.store.asset(entry);
      }
      case "remove_asset_source": {
        const entry = structuredClone(this.store.get(args.assetId));
        entry.origins = entry.origins.filter(
          (item) => item.sourceModule !== text(args.sourceModule)
        );
        if (!entry.origins.length && !entry.favoritedAt) {
          await this.remove(entry);
          return { deleted: true, asset: null };
        }
        return { deleted: false, asset: await this.update(entry) };
      }
      case "delete_asset":
      case "remove_asset_completely": {
        const entry = this.store.get(args.assetId);
        if (
          name === "delete_asset" &&
          (await assetPath(this.store.root, args.relativePath)) !==
            (await assetPath(this.store.root, entry.path))
        )
          throw new Error("资产路径与 ID 不匹配");
        return this.remove(entry);
      }
      case "remove_assets_completely": {
        if (!Array.isArray(args.assetIds)) throw new Error("资产 ID 列表无效");
        const failed: string[] = [];
        for (const id of new Set(args.assetIds.map(assetId))) {
          const entry = this.store.entries.get(id);
          if (entry)
            try {
              await this.remove(entry);
            } catch {
              failed.push(id);
            }
        }
        return failed;
      }
      case "update_asset_derived_data": {
        const entry = structuredClone(this.store.get(args.assetId));
        const key = text(args.key),
          input = record(args.data);
        const data: DerivedDataInfo = { updatedAt: text(input.updatedAt) };
        for (const field of ["path", "provider", "error", "warning"] as const)
          if (input[field] != null) data[field] = text(input[field]);
        if (data.path) await this.derivedPath(data.path);
        const current = entry.derived?.[key];
        if (
          key === "transcription" &&
          current &&
          Date.parse(current.updatedAt) > Date.parse(data.updatedAt)
        )
          return this.store.asset(entry);
        entry.derived = { ...entry.derived, [key]: data };
        return this.update(entry);
      }
      case "remove_asset_derived_data": {
        const entry = structuredClone(this.store.get(args.assetId)),
          key = text(args.key),
          relative = entry.derived?.[key]?.path;
        if (relative) {
          const full = await this.derivedPath(relative);
          const referenced = [...this.store.entries.values()].some((asset) =>
            Object.entries(asset.derived ?? {}).some(
              ([otherKey, info]) =>
                info.path === relative &&
                (asset.id !== entry.id || otherKey !== key)
            )
          );
          if (!referenced) await fs.rm(full, { force: true });
        }
        if (entry.derived) {
          delete entry.derived[key];
          if (!Object.keys(entry.derived).length) delete entry.derived;
        }
        return this.update(entry);
      }
      case "update_audio_waveform": {
        const current = this.store.get(args.assetId);
        await this.checkMedia(current);
        const entry = structuredClone(current);
        if (entry.assetType !== "audio") throw new Error("资产需为音频类型");
        const waveform = binary(args.waveform);
        if (!waveform.length || waveform.length > 1024)
          throw new Error("音频波形数据长度需在 1 到 1024 之间");
        entry.audioWaveform = Array.from(waveform);
        return this.update(entry);
      }
      case "save_asset_thumbnail": {
        const entry = this.store.get(args.assetId),
          source = text(args.base64Data),
          encoded = source.includes(",")
            ? source.slice(source.indexOf(",") + 1)
            : source;
        if (
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            encoded
          )
        )
          throw new Error("缩略图 Base64 无效");
        await writeAtomic(
          await assetPath(
            this.store.root,
            ".thumbnails/" + assetId(entry.id) + ".jpg"
          ),
          Buffer.from(encoded, "base64")
        );
        const asset = await this.store.asset(entry);
        this.host.emit("asset-updated", asset);
        return asset;
      }
      case "rebuild_hash_index":
        return this.rebuild(false);
      case "rebuild_catalog_index":
        return this.rebuild(true);
      case "find_duplicate_files": {
        const hashes = new Map<string, CatalogEntry[]>();
        for (const entry of this.store.entries.values())
          if (
            entry.sha256 &&
            (await exists(await assetPath(this.store.root, entry.path)))
          ) {
            const group = hashes.get(entry.sha256) ?? [];
            group.push(entry);
            hashes.set(entry.sha256, group);
          }
        const duplicates = [...hashes]
          .filter(([, entries]) => entries.length > 1)
          .map(([hash, entries]) => ({
            hash,
            files: entries.map((entry) => entry.path),
            size: entries[0].size,
            count: entries.length,
          }));
        return {
          duplicates,
          totalGroups: duplicates.length,
          totalFiles: duplicates.reduce((sum, item) => sum + item.count, 0),
          wastedSpace: duplicates.reduce(
            (sum, item) => sum + (item.count - 1) * item.size,
            0
          ),
        };
      }
      default:
        throw new Error("未知资产命令: " + name);
    }
  }
}
