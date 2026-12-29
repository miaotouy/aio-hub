// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { DocumentConverter } from "../../background-runtime/documents/document-converter";
import { CONVERSION_WORKSPACE_GRACE_MS } from "../../background-runtime/documents/conversion-workspaces";
import type { Asset } from "../../types/asset-management";
let root: string, assets: AssetRuntime;
const old = new Date(Date.now() - CONVERSION_WORKSPACE_GRACE_MS - 60_000);
async function aged(directory: string, names = ["input.doc"]) {
  await fs.mkdir(directory, { recursive: true });
  for (const name of names) {
    const filename = path.join(directory, name);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, "private scratch");
  }
  const visit = async (filename: string): Promise<void> => {
    if ((await fs.lstat(filename)).isDirectory())
      for (const name of await fs.readdir(filename))
        await visit(path.join(filename, name));
    await fs.utimes(filename, old, old);
  };
  await visit(directory);
  return directory;
}
async function sweep(now?: number) {
  let removed = 0,
    failed = 0;
  for (let i = 0; i < 80; i++) {
    const result = await assets.manager.pruneTemporaryWorkspaces(now);
    removed += result.removed;
    failed += result.failed;
    if (!result.pending) return { removed, failed };
  }
  throw Error("Scratch scan exceeded fixture bound");
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-conversion-retention-"));
  assets = new AssetRuntime(root, {
    emit: vi.fn(),
    trashItem: async () => {},
    inspectMedia: async () => ({ metadata: {} }),
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await assets.shutdown();
  vi.useRealTimers();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-conversion-retention-")
  )
    throw Error("Unsafe fixture cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
// Protect expired private-byte reclamation without deleting current handoffs, external data or opaque remnants.
it("reclaims aged recognized import/conversion/preview scratch and preserves recent files, Office ownership and unknown names", async () => {
  const incoming = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID())
  );
  const converted = await aged(
    path.join(root, "assets/.conversion-cache/document-Ab3D5f"),
    ["output/result.docx", "profile/user/settings.xml"]
  );
  const preview = await aged(
    path.join(root, "work/conversions/preview-" + crypto.randomUUID()),
    ["result.docx"]
  );
  const reader = await aged(
    path.join(root, "work/conversions/read-" + crypto.randomUUID())
  );
  const check = await aged(
    path.join(root, "work/conversions/office-check-" + crypto.randomUUID()),
    ["check.txt"]
  );
  const office = await aged(
    path.join(root, "work/conversions/read-" + crypto.randomUUID()),
    [".conversion-cache/document-Xy2Z4a/office-owner.json", "input.doc"]
  );
  const unknown = await aged(path.join(root, "assets/.incoming/manual-notes"));
  const legacy = await aged(
    path.join(root, "assets/.conversion-cache", crypto.randomUUID())
  );
  const recent = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID())
  );
  await fs.writeFile(path.join(recent, "input.doc"), "still being written");
  const result = await sweep();
  expect(result).toEqual({ removed: 5, failed: 0 });
  for (const directory of [incoming, converted, preview, reader, check])
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  for (const directory of [office, unknown, legacy, recent])
    expect((await fs.stat(directory)).isDirectory()).toBe(true);
  expect(await fs.readFile(path.join(recent, "input.doc"), "utf8")).toBe(
    "still being written"
  );
});

it("pins canonical catalog aliases and keeps linked workspaces and their external targets intact", async () => {
  const asset = (await assets.run("import_asset_from_bytes", {
    bytes: [1, 2, 3],
    originalName: "fixture.bin",
    options: { generateThumbnail: false },
  })) as Asset;
  const referred = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID()),
    ["kept.md"]
  );
  const alias = path.join(root, "assets/linked-result");
  await fs.symlink(
    referred,
    alias,
    process.platform === "win32" ? "junction" : "dir"
  );
  // Historical/restored catalogs may retain paths that current writes already guard.
  await assets.manager.archiveScope(async () => {
    const filename = path.join(root, "assets/.catalog/assets.jsonl");
    const entries = (await fs.readFile(filename, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const entry = entries.find((item) => item.id === asset.id)!;
    entry.derived = {
      generation: {
        path: "linked-result/kept.md",
        updatedAt: new Date().toISOString(),
      },
    };
    await fs.writeFile(
      filename,
      entries.map((item) => JSON.stringify(item)).join("\n") + "\n"
    );
  });
  const external = await aged(path.join(root, "external"));
  const linked = path.join(root, "assets/.incoming", crypto.randomUUID());
  await fs.symlink(
    external,
    linked,
    process.platform === "win32" ? "junction" : "dir"
  );
  const nested = await aged(
    path.join(root, "work/conversions/read-" + crypto.randomUUID())
  );
  await fs.symlink(
    external,
    path.join(nested, "profile"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await fs.utimes(nested, old, old);
  const orphan = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID())
  );
  expect(await sweep()).toEqual({ removed: 1, failed: 0 });
  await expect(fs.stat(orphan)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(path.join(referred, "kept.md"), "utf8")).toBe(
    "private scratch"
  );
  expect(await fs.readFile(path.join(external, "input.doc"), "utf8")).toBe(
    "private scratch"
  );
  expect((await fs.lstat(linked)).isSymbolicLink()).toBe(true);
  expect((await fs.stat(nested)).isDirectory()).toBe(true);
});

it("retries a busy orphan on a later sweep and stops the periodic scan once both retention domains finish", async () => {
  const orphan = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID())
  );
  const remove = fs.rm.bind(fs);
  const spy = vi
    .spyOn(fs, "rm")
    .mockImplementation(async (filename, options) => {
      if (String(filename) === orphan)
        throw Object.assign(Error("busy fixture"), { code: "EBUSY" });
      return remove(filename, options);
    });
  expect(await sweep()).toEqual({ removed: 0, failed: 1 });
  spy.mockRestore();
  expect(await sweep()).toEqual({ removed: 1, failed: 0 });
  const late = await aged(
    path.join(root, "work/conversions/preview-" + crypto.randomUUID())
  );
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    await assets.run("get_asset_base_path");
  }
  await expect(fs.stat(late)).rejects.toMatchObject({ code: "ENOENT" });
  expect(vi.getTimerCount()).toBe(1);
  const next = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID())
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await fs.stat(next)).isDirectory()).toBe(true);
});

it("keeps imports out of the default library while storage settings are damaged and retries after repair", async () => {
  const file = path.join(root, "app-settings/settings.json");
  const custom = path.join(root, "自定义 素材");
  const upload = () =>
    assets.run("import_asset_from_bytes", {
      bytes: [1, 2, 3],
      originalName: "example.txt",
      options: { sourceModule: "test", generateThumbnail: false },
    }) as Promise<Asset>;
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (const invalid of ["{", '{"customAssetPath":42}']) {
    await fs.writeFile(file, invalid);
    await expect(upload()).rejects.toThrow(/应用设置|资产存储目录/);
  }
  await fs.writeFile(file, JSON.stringify({ customAssetPath: custom }));
  const imported = await upload();
  expect(await fs.readFile(path.join(custom, imported.path))).toEqual(
    Buffer.from([1, 2, 3])
  );
  await expect(fs.stat(path.join(root, "assets"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("closes an in-progress scan before restored settings switch the asset root", async () => {
  await aged(path.join(root, "assets/.incoming", crypto.randomUUID()));
  expect((await assets.manager.pruneTemporaryWorkspaces()).pending).toBe(true);
  const former = await aged(
    path.join(root, "assets/.incoming", crypto.randomUUID())
  );
  const custom = path.join(root, "自定义 素材");
  const current = await aged(
    path.join(custom, ".incoming", crypto.randomUUID())
  );
  await assets.manager.archiveScope(async () => {
    await fs.mkdir(path.join(root, "app-settings"), { recursive: true });
    await fs.writeFile(
      path.join(root, "app-settings/settings.json"),
      JSON.stringify({ customAssetPath: custom })
    );
  });
  expect(await sweep()).toEqual({ removed: 1, failed: 0 });
  expect(await assets.run("get_asset_base_path")).toBe(custom);
  expect((await fs.stat(former)).isDirectory()).toBe(true);
  await expect(fs.stat(current)).rejects.toMatchObject({ code: "ENOENT" });
});

// Protect native compatibility discovery and the physical catalog-owner shutdown boundary.
it("routes native converter discovery through the catalog queue and drains an admitted check on shutdown", async () => {
  const check = {
    available: true,
    version: "fixture converter",
    message: null,
  };
  const candidates = [
    {
      ...check,
      provider: "libreOffice",
      path: "fixture",
      requiresPath: true,
      label: "LibreOffice",
    },
  ];
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const call = vi
    .spyOn(DocumentConverter.prototype, "command")
    .mockImplementation(async (name) => {
      if (name === "detect_libreoffice_path") return "fixture";
      if (name === "detect_asset_manager_document_converters")
        return candidates;
      entered();
      await gate;
      return check;
    });
  const request = (command: string, args: Record<string, unknown> = {}) =>
    assets.callPrivate("assets.hostRun", { command, args });
  expect(await request("detect_libreoffice_path")).toBe("fixture");
  expect(await request("detect_asset_manager_document_converters")).toEqual(
    candidates
  );
  const pending = request("check_asset_manager_document_converter", {
    provider: "libreOffice",
    path: "fixture",
  });
  await started;
  let stopped = false;
  const stop = assets.shutdown().then(() => {
    stopped = true;
  });
  try {
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(call).toHaveBeenLastCalledWith(
      "check_asset_manager_document_converter",
      { provider: "libreOffice", path: "fixture" }
    );
    release();
    expect(await pending).toEqual(check);
    await stop;
    await expect(request("detect_libreoffice_path")).rejects.toThrow(
      "资产服务正在退出"
    );
  } finally {
    release();
    await pending;
    await stop;
  }
});
