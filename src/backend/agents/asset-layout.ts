// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { containedApplicationPath } from "../../background-runtime/host/application-files";

const batchName = /^import-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const key = (name: string) => name.normalize("NFC").toLowerCase();

/** Only inspect the two levels written by the importer. User subtrees travel intact. */
export async function inspectAssetLayout(root: string, signal: AbortSignal) {
  const read = async (relative: string) => {
    signal.throwIfAborted();
    const dir = await containedApplicationPath(root, relative);
    return fs.readdir(dir, { withFileTypes: true });
  };
  const entries = await read("assets").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });
  const occupied = new Set(entries.map((item) => key(item.name)));
  const flatten = new Set<string>();
  const files = new Map<string, string | null>();
  const remember = (dir: string, name: string) => {
    files.set(name, files.has(name) ? null : `${dir}/${name}`);
  };
  for (const entry of entries) {
    if (entry.isFile()) remember("assets", entry.name);
    if (!entry.isDirectory() || !batchName.test(entry.name)) continue;
    const batch = `assets/${entry.name}`;
    const outer = await read(batch);
    const nested = outer.some(
      (item) => item.name === "assets" && item.isDirectory()
    );
    const inner = nested ? await read(`${batch}/assets`) : [];
    const names = new Set<string>();
    let conflict = false;
    for (const [dir, children] of [
      [batch, outer],
      [`${batch}/assets`, inner],
    ] as const) {
      for (const child of children) {
        if (dir === batch && nested && child.name === "assets") continue;
        if (child.isFile()) remember(dir, child.name);
        const name = key(child.name);
        if (occupied.has(name) || names.has(name)) conflict = true;
        names.add(name);
      }
    }
    // Keep a conflicting batch intact, including its thumbnail directory.
    if (conflict || !names.size || (nested && !inner.length)) continue;
    for (const name of names) occupied.add(name);
    flatten.add(batch);
    if (nested) flatten.add(`${batch}/assets`);
  }
  return {
    flatten: [...flatten],
    files,
    destination(relative: string) {
      const batch = relative.split("/", 2).join("/");
      if (!flatten.has(batch)) return relative;
      const member = relative.slice(batch.length + 1);
      return member.startsWith("assets/") ? member : "assets/" + member;
    },
  };
}
