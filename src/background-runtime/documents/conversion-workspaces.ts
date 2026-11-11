// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import type { Dir, Stats } from "node:fs";
import path from "node:path";
import {
  applicationPath,
  canonicalPath,
  containedApplicationPath,
} from "../host/application-files";
import type { AssetStore, CatalogEntry } from "../assets/asset-store";
import { assetPath } from "../host/asset-path";

export const CONVERSION_WORKSPACE_GRACE_MS = 24 * 60 * 60 * 1000;
const uuid =
  "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const key = (filename: string) =>
  process.platform === "win32" ? filename.toLowerCase() : filename;
const inside = (filename: string, directory: string) =>
  filename === directory || filename.startsWith(directory + path.sep);
const active = new Set<string>();
/** Keep scratch pinned until its producing operation and cleanup have settled. */
export async function holdConversionWorkspace(directory: string) {
  const identity = key(await canonicalPath(directory));
  active.add(identity);
  return () => {
    active.delete(identity);
  };
}
const pinned = (directory: string) => {
  for (const item of active)
    if (inside(item, directory) || inside(directory, item)) return true;
  return false;
};
const referenced = (directory: string, paths: Set<string>) => {
  for (const item of paths) if (inside(item, directory)) return true;
  return false;
};
const stamp = (info: Stats) =>
  JSON.stringify([info.dev, info.ino, info.mtimeMs, info.ctimeMs]);
type Container = { root: string; relative: string; pattern: RegExp };
type OpenContainer = Container & { handle: Dir; identity: string };
/** Bounded maintenance of import scratch, conversion profiles and published previews. */
export class ConversionWorkspaceRetention {
  private root = "";
  private index = 0;
  private directory?: OpenContainer;
  private references?: {
    entries: Map<string, CatalogEntry>;
    iterator: MapIterator<CatalogEntry>;
    paths: Set<string>;
    ready: boolean;
  };
  constructor(private applicationRoot: string) {}
  async reset() {
    const directory = this.directory;
    this.directory = undefined;
    this.root = "";
    this.index = 0;
    this.references = undefined;
    await directory?.handle.close();
  }
  private async container(container: Container) {
    const filename = await containedApplicationPath(
      container.root,
      container.relative
    );
    const info = await fs.lstat(filename);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    return { filename, identity: JSON.stringify([info.dev, info.ino]) };
  }
  private async expired(directory: string, now: number) {
    const cutoff = now - CONVERSION_WORKSPACE_GRACE_MS;
    const stack = [{ filename: directory, depth: 0 }];
    let count = 0;
    while (stack.length) {
      const current = stack.pop()!;
      const info = await fs.lstat(current.filename);
      if (
        ++count > 1024 ||
        current.depth > 16 ||
        info.isSymbolicLink() ||
        info.mtimeMs > cutoff
      )
        return false;
      if (info.isFile()) continue;
      if (!info.isDirectory()) return false;
      // Stream the bounded inspection too; a large/unrecognized workspace stays available.
      for await (const entry of await fs.opendir(current.filename)) {
        if (
          entry.name.toLowerCase() === "office-owner.json" ||
          stack.length + count >= 1024
        )
          return false;
        stack.push({
          filename: path.join(current.filename, entry.name),
          depth: current.depth + 1,
        });
      }
    }
    return true;
  }
  async step(store: AssetStore, now = Date.now()) {
    if (this.root !== store.root) {
      await this.reset();
      this.root = store.root;
    }
    if (this.references?.entries !== store.entries)
      this.references = {
        entries: store.entries,
        iterator: store.entries.values(),
        paths: new Set(),
        ready: false,
      };
    const references = this.references;
    const containers: Container[] = [
      {
        root: applicationPath(this.applicationRoot, "work"),
        relative: "conversions",
        pattern: new RegExp(
          "^(?:read|preview|office-check)-" + uuid + "$",
          "i"
        ),
      },
      {
        root: store.root,
        relative: ".incoming",
        pattern: new RegExp("^" + uuid + "$", "i"),
      },
      {
        root: store.root,
        relative: ".conversion-cache",
        pattern: /^document-[a-zA-Z0-9]{6}$/,
      },
    ];
    let removed = 0,
      failed = 0;
    for (let budget = 32; budget > 0; budget--) {
      if (!references.ready) {
        const next = references.iterator.next();
        if (next.done) references.ready = true;
        else
          for (const relative of [
            next.value.path,
            ...Object.values(next.value.derived ?? {}).flatMap((info) =>
              info.path ? [info.path] : []
            ),
          ])
            references.paths.add(
              key(await canonicalPath(await assetPath(store.root, relative)))
            );
        continue;
      }
      if (!this.directory) {
        const next = containers[this.index++];
        if (!next) {
          this.index = 0;
          this.references = undefined;
          return { pending: false, removed, failed };
        }
        try {
          const container = await this.container(next);
          if (container)
            this.directory = {
              ...next,
              identity: container.identity,
              handle: await fs.opendir(container.filename),
            };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed++;
        }
        continue;
      }
      const current = this.directory;
      try {
        const container = await this.container(current);
        if (!container || container.identity !== current.identity) {
          await current.handle.close();
          this.directory = undefined;
          continue;
        }
        const entry = await current.handle.read();
        if (!entry) {
          await current.handle.close();
          this.directory = undefined;
          continue;
        }
        if (!entry.isDirectory() || !current.pattern.test(entry.name)) continue;
        const filename = await containedApplicationPath(
          current.root,
          current.relative + "/" + entry.name
        );
        const info = await fs.lstat(filename);
        const identity = key(await canonicalPath(filename));
        if (
          !info.isDirectory() ||
          info.isSymbolicLink() ||
          info.mtimeMs > now - CONVERSION_WORKSPACE_GRACE_MS ||
          pinned(identity) ||
          referenced(identity, references.paths)
        )
          continue;
        // Inspect at most one aged tree per queue turn, then let foreground work proceed.
        if (await this.expired(filename, now)) {
          const parent = await this.container(current);
          const latest = await fs.lstat(filename);
          if (
            parent?.identity === current.identity &&
            latest.isDirectory() &&
            !latest.isSymbolicLink() &&
            stamp(latest) === stamp(info) &&
            !pinned(identity)
          ) {
            await fs.rm(filename, { recursive: true, force: true });
            removed++;
          }
        }
        return { pending: true, removed, failed };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed++;
        this.directory = undefined;
        await current.handle.close().catch(() => {});
      }
    }
    return { pending: true, removed, failed };
  }
}
