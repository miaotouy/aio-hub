// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { TRANSCRIPTION_BODY_GRACE_MS } from "../../background-runtime/assets/transcription-retention";
import { transcriptionResultPath } from "../../background-runtime/host/transcription-result";
import type { Asset } from "../../types/asset-management";
let root: string, assets: AssetRuntime, asset: Asset;
const ports = () => ({
  emit: vi.fn(),
  trashItem: vi.fn(),
  inspectMedia: async () => ({ metadata: {} }),
});
const old = new Date(Date.now() - TRANSCRIPTION_BODY_GRACE_MS - 60_000);
const aged = async (filename: string, text = "old body") => {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, text);
  await fs.utimes(filename, old, old);
  return filename;
};
const save = async (text: string) => {
  const results = assets.transcriptionResults(),
    snapshot = await results.read(asset.id),
    command = {
      operationId: crypto.randomUUID(),
      assetId: asset.id,
      expectedRevision: snapshot.revision,
      text,
    };
  return { command, snapshot: await results.save(command) };
};
async function sweep() {
  let removed = 0,
    failed = 0;
  for (let batch = 0; batch < 30; batch++) {
    const step = await assets.manager.pruneTranscriptionBodies();
    removed += step.removed;
    failed += step.failed;
    if (!step.pending) return { removed, failed };
  }
  throw Error("Retention did not finish within the fixture bound");
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-body-retention-"));
  assets = new AssetRuntime(root, ports());
  asset = (await assets.run("import_asset_from_bytes", {
    bytes: [7, 8, 9],
    originalName: "fixture.wav",
    options: { generateThumbnail: false },
  })) as Asset;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await assets.shutdown();
  vi.useRealTimers();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-body-retention-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("reclaims aged unpublished and replaced edit bodies while preserving live aliases, canonical publication and replay receipts", async () => {
  const first = await save("first"),
    second = await save("second"),
    third = await save("current"),
    directory = path.dirname(
      path.join(root, "assets", third.snapshot.info!.path!)
    );
  for (const result of [first, second, third])
    await fs.utimes(
      path.join(root, "assets", result.snapshot.info!.path!),
      old,
      old
    );
  const orphan = await aged(
      path.join(directory, "transcription-edit-orphan.md")
    ),
    canonical = await aged(path.join(directory, "transcription.md")),
    unrelated = await aged(path.join(directory, "notes.md"));
  await fs.writeFile(
    path.join(directory, "transcription-edit-recent.md"),
    "pending"
  );
  const relative = second.snapshot.info!.path!;
  await assets.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "generation",
    data: {
      path:
        path.posix.dirname(relative) +
        "/../" +
        asset.id +
        "/" +
        path.posix.basename(relative),
      updatedAt: new Date().toISOString(),
    },
  });
  expect(await sweep()).toEqual({ removed: 2, failed: 0 });
  await expect(fs.stat(orphan)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    fs.stat(path.join(root, "assets", first.snapshot.info!.path!))
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await fs.readFile(
      path.join(root, "assets", second.snapshot.info!.path!),
      "utf8"
    )
  ).toBe("second");
  for (const filename of [
    canonical,
    unrelated,
    path.join(directory, "transcription-edit-recent.md"),
  ])
    expect((await fs.stat(filename)).isFile()).toBe(true);
  expect(await assets.transcriptionResults().save(first.command)).toEqual(
    first.snapshot
  );
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "current"
  );
});
it("yields through large directories and protects a reference added between batches", async () => {
  const current = await save("current"),
    directory = path.dirname(
      path.join(root, "assets", current.snapshot.info!.path!)
    );
  for (let i = 0; i < 150; i++)
    await aged(path.join(directory, "transcription-edit-" + i + ".md"));
  const first = await assets.manager.pruneTranscriptionBodies();
  expect(first.pending).toBe(true);
  expect(first.removed).toBeGreaterThan(0);
  expect(first.removed).toBeLessThanOrEqual(64);
  const survivor = (await fs.readdir(directory)).find((name) =>
    /^transcription-edit-\d+[.]md$/.test(name)
  )!;
  expect(survivor).toBeTruthy();
  await assets.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "generation",
    data: {
      path: path.posix.dirname(current.snapshot.info!.path!) + "/" + survivor,
      updatedAt: new Date().toISOString(),
    },
  });
  expect((await sweep()).removed + first.removed).toBe(149);
  expect(await fs.readFile(path.join(directory, survivor), "utf8")).toBe(
    "old body"
  );
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "current"
  );
});
it("continues past a locked body and reclaims it after owner restart without failing the accepted save", async () => {
  const first = await save("first"),
    second = await save("current"),
    filename = path.join(root, "assets", first.snapshot.info!.path!),
    directory = path.dirname(filename),
    other = await aged(path.join(directory, "transcription-edit-other.md"));
  await fs.utimes(filename, old, old);
  const remove = fs.rm.bind(fs),
    spy = vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
      if (target === filename)
        throw Object.assign(Error("locked"), { code: "EPERM" });
      return remove(target, options);
    });
  expect(await sweep()).toEqual({ removed: 1, failed: 1 });
  await expect(fs.stat(other)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await assets.transcriptionResults().save(second.command)).toEqual(
    second.snapshot
  );
  await assets.shutdown();
  spy.mockRestore();
  assets = new AssetRuntime(root, ports());
  expect(await sweep()).toEqual({ removed: 1, failed: 0 });
  await expect(fs.stat(filename)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await assets.transcriptionResults().save(first.command)).toEqual(
    first.snapshot
  );
});
it("abandons an in-flight scan when the asset root changes and leaves the original namespace untouched", async () => {
  const current = await save("current"),
    directory = path.dirname(
      path.join(root, "assets", current.snapshot.info!.path!)
    );
  for (let i = 0; i < 75; i++)
    await aged(path.join(directory, "transcription-edit-" + i + ".md"));
  expect((await assets.manager.pruneTranscriptionBodies()).pending).toBe(true);
  const remaining = await fs.readdir(directory),
    otherRoot = path.join(root, "other-assets");
  await fs.cp(path.join(root, "assets"), otherRoot, {
    recursive: true,
    preserveTimestamps: true,
  });
  await fs.mkdir(path.join(root, "app-settings"), { recursive: true });
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ customAssetPath: otherRoot })
  );
  expect((await sweep()).removed).toBe(remaining.length - 1);
  expect(await fs.readdir(directory)).toEqual(remaining);
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "current"
  );
});
it("leaves redirected derived directories and their targets untouched", async () => {
  const directory = path.dirname(
      path.join(root, "assets", transcriptionResultPath(asset))
    ),
    outside = path.join(root, "outside");
  const filename = await aged(
    path.join(outside, "transcription-edit-foreign.md")
  );
  await fs.mkdir(path.dirname(directory), { recursive: true });
  await fs.symlink(
    outside,
    directory,
    process.platform === "win32" ? "junction" : "dir"
  );
  await sweep();
  expect(await fs.readFile(filename, "utf8")).toBe("old body");
});
