// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ToolHistoryRepository } from "./repository";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import type {
  HistoryIndex,
  HistoryModule,
} from "../../shared/runtime/tool-history";
import type { Asset } from "../../types/asset-management";

let root: string, assets: AssetRuntime;
const repositories: ToolHistoryRepository[] = [];
const trash = vi.fn();
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-history-"));
  trash.mockReset();
  trash.mockImplementation(async (filename: string) => {
    const relative = path.relative(root, filename);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw Error("Unsafe recycle");
    await fs.mkdir(path.join(root, "recycle"), { recursive: true });
    await fs.rename(filename, path.join(root, "recycle", crypto.randomUUID()));
  });
  assets = new AssetRuntime(root, {
    emit() {},
    inspectMedia: async () => ({ metadata: {} }),
    trashItem: trash,
  });
});
afterEach(async () => {
  await Promise.all(repositories.splice(0).map((repo) => repo.shutdown()));
  await assets.shutdown();
  vi.restoreAllMocks();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-history-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
function repo(module: HistoryModule) {
  const owner = new ToolHistoryRepository(
    root,
    module,
    (assetId, sourceModule) =>
      assets.run("remove_asset_source", { assetId, sourceModule }),
    (assetId, sourceModule) =>
      assets.run("add_asset_source", {
        assetId,
        origin: { type: "local", source: "", sourceModule },
      })
  );
  repositories.push(owner);
  return owner;
}
const importAsset = async (module: HistoryModule, seed = 1) =>
  (await assets.run("import_asset_from_bytes", {
    bytes: [seed, 2, 3],
    originalName: "fixture.wav",
    options: {
      sourceModule: module,
      generateThumbnail: false,
      enableDeduplication: true,
    },
  })) as Asset;
const add = (
  owner: ToolHistoryRepository,
  module: HistoryModule,
  id: string,
  asset: Asset
) =>
  owner.call({
    module,
    action: "add",
    record: { id, assetId: asset.id, text: id },
    item: { id, assetId: asset.id, assetPath: asset.path },
  });
const list = async (owner: ToolHistoryRepository, module: HistoryModule) =>
  (await owner.call({ module, action: "list" })) as HistoryIndex;

it.each(["smart-ocr", "color-picker"] as const)(
  "serializes %s windows and retains a shared asset until its final history is deleted",
  async (module) => {
    const first = repo(module),
      second = repo(module),
      asset = await importAsset(module);
    expect((await importAsset(module)).id).toBe(asset.id);
    await Promise.all([
      add(first, module, "one", asset),
      add(second, module, "two", asset),
    ]);
    expect(
      (await list(first, module)).records.map((item) => item.id).sort()
    ).toEqual(["one", "two"]);
    await first.call({ module, action: "delete", id: "one" });
    expect(trash).not.toHaveBeenCalled();
    expect(
      await assets.run("get_asset_by_id", { assetId: asset.id })
    ).not.toBeNull();
    expect(
      (await fs.stat(path.join(root, "assets", asset.path))).isFile()
    ).toBe(true);
    expect(
      await second.call({ module, action: "read", id: "two" })
    ).toMatchObject({ text: "two" });
    await second.call({ module, action: "delete", id: "two" });
    expect(
      await assets.run("get_asset_by_id", { assetId: asset.id })
    ).toBeNull();
    expect((await list(first, module)).records).toEqual([]);
  }
);
it("prunes to 50 color records without recycling their shared image, and clears the final source once", async () => {
  const module = "color-picker",
    owner = repo(module),
    asset = await importAsset(module);
  for (let i = 0; i < 51; i++) await add(owner, module, "item-" + i, asset);
  const index = await list(owner, module);
  expect(index.records).toHaveLength(50);
  expect(index.records.some((item) => item.id === "item-0")).toBe(false);
  expect(trash).not.toHaveBeenCalled();
  await expect(
    fs.stat(path.join(root, module, "history/item-0.json"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  await owner.call({ module, action: "clear" });
  expect((await list(owner, module)).records).toEqual([]);
  expect(await assets.run("get_asset_by_id", { assetId: asset.id })).toBeNull();
  expect(trash).toHaveBeenCalledOnce();
});
it.each(["{broken", '{"records":null}'])(
  "preserves an invalid index and details on attempted writes: %s",
  async (original) => {
    const module = "smart-ocr",
      owner = repo(module),
      asset = await importAsset(module),
      filename = path.join(root, module, "history-index.json");
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, original);
    await expect(add(owner, module, "new", asset)).rejects.toMatchObject({
      code: "HISTORY_INVALID",
    });
    await expect(owner.call({ module, action: "clear" })).rejects.toMatchObject(
      { code: "HISTORY_INVALID" }
    );
    expect(await fs.readFile(filename, "utf8")).toBe(original);
    await expect(
      fs.stat(path.join(root, module, "history/new.json"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(trash).not.toHaveBeenCalled();
  }
);
it("keeps indexed details and assets when publishing a deletion fails", async () => {
  const module = "smart-ocr",
    owner = repo(module),
    asset = await importAsset(module);
  await add(owner, module, "kept", asset);
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith("history-index.json")) throw Error("locked index");
    return rename(from, to);
  });
  await expect(
    owner.call({ module, action: "delete", id: "kept" })
  ).rejects.toThrow("locked index");
  expect((await list(owner, module)).records).toHaveLength(1);
  expect(
    await owner.call({ module, action: "read", id: "kept" })
  ).toMatchObject({ text: "kept" });
  expect(trash).not.toHaveBeenCalled();
});
it("orders color updates with deletion so a stale update cannot recreate a removed record", async () => {
  const module = "color-picker",
    owner = repo(module),
    asset = await importAsset(module);
  await add(owner, module, "gone", asset);
  await Promise.all([
    owner.call({ module, action: "delete", id: "gone" }),
    owner.call({
      module,
      action: "update",
      id: "gone",
      updates: { text: "late" },
    }),
  ]);
  expect(await owner.call({ module, action: "read", id: "gone" })).toBeNull();
});
