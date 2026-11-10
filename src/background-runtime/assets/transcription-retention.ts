// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import type { Dir } from "node:fs";
import path from "node:path";
import { canonicalPath } from "../host/application-files";
import { assetPath, type AssetStore, type CatalogEntry } from "./asset-store";
import { transcriptionResultPath } from "../host/transcription-result";

export const TRANSCRIPTION_BODY_GRACE_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 64;
/** Only catalog-owned edit namespaces are visited. Canonical publication files keep their task lifetime. */
export class TranscriptionBodyRetention {
  private root?: string;
  private pending: string[] = [];
  private index = 0;
  private directory?: { id: string; relative: string; handle: Dir };
  private restart = true;
  private references?: {
    entries: Map<string, CatalogEntry>;
    iterator: MapIterator<CatalogEntry>;
    paths: Set<string>;
    ready: boolean;
  };
  request(assetId: string) {
    if (
      !this.pending.slice(this.index).includes(assetId) &&
      this.directory?.id !== assetId
    )
      this.pending.push(assetId);
  }
  async reset() {
    const directory = this.directory;
    this.directory = undefined;
    this.restart = true;
    this.references = undefined;
    this.pending = [];
    this.index = 0;
    if (directory) await directory.handle.close();
  }
  private async safeDirectory(root: string, relative: string) {
    let ancestor = "";
    for (const part of relative.split("/")) {
      ancestor += (ancestor ? "/" : "") + part;
      const stat = await fs.lstat(await assetPath(root, ancestor));
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    }
    return true;
  }
  async step(store: AssetStore, now = Date.now()) {
    if (this.root !== store.root) {
      await this.reset();
      this.root = store.root;
    }
    if (this.restart) {
      this.pending = [...store.entries.keys()];
      this.index = 0;
      this.restart = false;
    }
    const identity = (filename: string) =>
      process.platform === "win32" ? filename.toLowerCase() : filename;
    if (this.references?.entries !== store.entries)
      this.references = {
        entries: store.entries,
        iterator: store.entries.values(),
        paths: new Set(),
        ready: false,
      };
    const references = this.references;
    let removed = 0,
      failed = 0;
    for (let budget = BATCH_SIZE; budget > 0; budget--) {
      if (!references.ready) {
        const next = references.iterator.next();
        if (next.done) references.ready = true;
        else {
          const entry = next.value;
          // Pin physical paths, including aliases, before any deletion. Catalog changes rebuild this index.
          for (const relative of [
            entry.path,
            ...Object.values(entry.derived ?? {}).flatMap((info) =>
              info.path ? [info.path] : []
            ),
          ])
            references.paths.add(
              identity(
                await canonicalPath(await assetPath(store.root, relative))
              )
            );
        }
        continue;
      }
      if (!this.directory) {
        const id = this.pending[this.index++];
        if (id === undefined) {
          this.restart = true;
          this.references = undefined;
          this.pending = [];
          this.index = 0;
          return { pending: false, removed, failed };
        }
        const entry = store.entries.get(id);
        if (!entry) continue;
        try {
          const relative = path.posix.dirname(transcriptionResultPath(entry));
          if (await this.safeDirectory(store.root, relative))
            this.directory = {
              id,
              relative,
              handle: await fs.opendir(await assetPath(store.root, relative)),
            };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed++;
        }
        continue;
      }
      const current = this.directory;
      try {
        const entry = store.entries.get(current.id);
        if (
          !entry ||
          path.posix.dirname(transcriptionResultPath(entry)) !==
            current.relative ||
          !(await this.safeDirectory(store.root, current.relative))
        ) {
          await current.handle.close();
          this.directory = undefined;
          continue;
        }
        const file = await current.handle.read();
        if (!file) {
          await current.handle.close();
          this.directory = undefined;
          continue;
        }
        if (
          !file.isFile() ||
          !/^transcription-edit-[a-zA-Z0-9_-]{1,256}[.]md$/.test(file.name)
        )
          continue;
        const relative = current.relative + "/" + file.name;
        try {
          const filename = await assetPath(store.root, relative);
          if (references.paths.has(identity(await canonicalPath(filename))))
            continue;
          const stat = await fs.lstat(filename);
          if (
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.mtimeMs > now - TRANSCRIPTION_BODY_GRACE_MS
          )
            continue;
          await fs.rm(await assetPath(store.root, relative), { force: true });
          removed++;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed++;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed++;
        // An unreadable directory is retried by the next sweep.
        await current.handle.close().catch(() => {});
        this.directory = undefined;
      }
    }
    return { pending: true, removed, failed };
  }
}
