// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import { createHash } from "node:crypto";
import path from "node:path";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { ChatTranscriptionTasks } from "../chat/transcription-tasks";
import { TranscriptionRuntime } from "../transcription/runtime";
import { transcriptionResultPath } from "../../background-runtime/host/transcription-result";
import type { Asset } from "../../types/asset-management";
import type { ChatTranscriptionRuntime } from "../chat/transcription-runtime";
let root: string,
  assets: AssetRuntime,
  owner: ChatTranscriptionTasks | undefined,
  asset: Asset;
const releases: (() => void)[] = [];
const emit = vi.fn(),
  trash = vi.fn();
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  releases.push(resolve);
  return { promise, resolve };
}
const ports = () => ({
  emit,
  trashItem: trash,
  inspectMedia: async () => ({ metadata: {} }),
});
async function importAsset(seed = 1) {
  return (await assets.run("import_asset_from_bytes", {
    bytes: [seed, 2, 3],
    originalName: "fixture.wav",
    options: { sourceModule: "one", generateThumbnail: false },
  })) as Asset;
}
const location = (relative: string) => path.join(root, "assets", relative);
const write = async (relative: string, text = "derived") => {
  const filename = location(relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, text);
  return filename;
};
function connect(
  execute: ChatTranscriptionRuntime["execute"] = async () => {
    throw Error("unused");
  },
  host = assets.contextCapabilities()
) {
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  assets.connectRemovalScope((id, prepare) =>
    owner!.withAssetRemoval(id, prepare)
  );
  return new TranscriptionRuntime(owner, host, assets.transcriptionResults());
}
async function save(text: string) {
  const results = assets.transcriptionResults(),
    baseline = await results.read(asset.id);
  return results.save({
    operationId: crypto.randomUUID(),
    assetId: asset.id,
    expectedRevision: baseline.revision,
    text,
  });
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-asset-removal-"));
  emit.mockReset();
  trash.mockReset();
  trash.mockImplementation(async (filename: string) => {
    const relative = path.relative(root, filename);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw Error("Unsafe fixture recycle");
    await fs.mkdir(path.join(root, "recycle"), { recursive: true });
    await fs.rename(filename, path.join(root, "recycle", crypto.randomUUID()));
  });
  assets = new AssetRuntime(root, ports());
  asset = await importAsset();
  await fs.mkdir(path.join(root, "transcription"));
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({ maxRetries: 0, executionDelay: 0 })
  );
});
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  vi.restoreAllMocks();
  await owner?.shutdown();
  owner = undefined;
  await assets.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-asset-removal-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("publishes source changes once and preserves existing source details on repeated additions", async () => {
  const origin = { type: "local", source: "new", sourceModule: "two" };
  emit.mockClear();
  const added = (await assets.run("add_asset_source", {
    assetId: asset.id,
    origin,
  })) as Asset;
  expect(added.origins).toHaveLength(2);
  expect(
    emit.mock.calls.filter(([event]) => event === "asset-updated")
  ).toHaveLength(1);
  emit.mockClear();
  const repeated = await assets.run("add_asset_source", {
    assetId: asset.id,
    origin: { ...origin, source: "ignored" },
  });
  expect(repeated).toEqual(added);
  const found = await assets.run("find_asset_by_hash", {
    hash: createHash("sha256")
      .update(Buffer.from([1, 2, 3]))
      .digest("hex"),
    sourceToAdd: origin,
  });
  expect(found).toEqual(added);
  expect(emit).not.toHaveBeenCalled();
});
it("recycles owned derivatives and edit versions while retaining shared physical aliases and unrelated files", async () => {
  const first = await save("shared edit"),
    second = await save("current"),
    other = await importAsset(9),
    directory = path.posix.dirname(second.info!.path!);
  await write(directory + "/transcription.md");
  await write(directory + "/transcription-edit-unpublished.md");
  const notes = await write(directory + "/notes.md", "keep"),
    caption = await write("derived/caption.vtt"),
    thumbnail = await write(".thumbnails/" + asset.id + ".jpg");
  await assets.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "captions",
    data: { path: "derived/caption.vtt", updatedAt: new Date().toISOString() },
  });
  const alias =
    directory +
    "/../" +
    asset.id +
    "/" +
    path.posix.basename(first.info!.path!);
  await assets.run("update_asset_derived_data", {
    assetId: other.id,
    key: "generation",
    data: { path: alias, updatedAt: new Date().toISOString() },
  });
  connect();
  await assets.run("remove_asset_completely", { assetId: asset.id });
  expect(await assets.run("get_asset_by_id", { assetId: asset.id })).toBeNull();
  expect(await fs.readFile(location(first.info!.path!), "utf8")).toBe(
    "shared edit"
  );
  expect(await fs.readFile(notes, "utf8")).toBe("keep");
  for (const filename of [
    location(asset.path),
    location(second.info!.path!),
    caption,
    thumbnail,
    location(directory + "/transcription.md"),
    location(directory + "/transcription-edit-unpublished.md"),
  ])
    await expect(fs.stat(filename)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    ((await assets.run("get_asset_by_id", { assetId: other.id })) as Asset)
      .metadata?.derived?.generation.path
  ).toBe(alias);
  await assets.run("remove_asset_completely", { assetId: asset.id });
});
it("retains active work when detaching a shared source, then drains the final deletion before recycling and hides terminal history", async () => {
  const started = gate(),
    aborted = gate(),
    release = gate();
  const api = connect(async (input) => {
    started.resolve();
    await new Promise<void>((done) =>
      input.signal!.addEventListener(
        "abort",
        () => {
          aborted.resolve();
          done();
        },
        { once: true }
      )
    );
    await release.promise;
    throw Error("stopped");
  });
  await assets.run("add_asset_source", {
    assetId: asset.id,
    origin: { type: "local", source: "", sourceModule: "two" },
  });
  const command = { operationId: "active", assetId: asset.id },
    task = await api.call("transcription.submit", command);
  await started.promise;
  expect(
    await assets.run("remove_asset_source", {
      assetId: asset.id,
      sourceModule: "one",
    })
  ).toMatchObject({ deleted: false });
  expect((await owner!.get(task.id))?.cancelRequested).toBeUndefined();
  const deleting = assets.run("remove_asset_source", {
    assetId: asset.id,
    sourceModule: "two",
  });
  await aborted.promise;
  expect(trash).not.toHaveBeenCalled();
  expect((await fs.stat(location(asset.path))).isFile()).toBe(true);
  await expect(
    api.call("transcription.submit", {
      operationId: "blocked",
      assetId: asset.id,
    })
  ).rejects.toMatchObject({ code: "ASSET_REMOVAL_PENDING" });
  const current = await assets.transcriptionResults().read(asset.id);
  await expect(
    api.call("transcription.result.save", {
      operationId: "blocked-edit",
      assetId: asset.id,
      expectedRevision: current.revision,
      text: "blocked",
    })
  ).rejects.toMatchObject({ code: "ASSET_REMOVAL_PENDING" });
  expect((await api.call("transcription.submit", command)).id).toBe(task.id);
  release.resolve();
  expect(await deleting).toEqual({ deleted: true, asset: null });
  expect((await api.call("transcription.list", {})).tasks).toEqual([]);
  expect(await api.call("transcription.get", { id: task.id })).toMatchObject({
    status: "cancelled",
    hiddenAt: expect.any(Number),
  });
  await expect(
    api.call("transcription.submit", {
      operationId: "after-delete",
      assetId: asset.id,
    })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_ASSET_MISSING" });
});
it("waits for an already-admitted publication and removes its late body and metadata together", async () => {
  const publishing = gate(),
    release = gate(),
    relative = transcriptionResultPath(asset);
  const api = connect(async (input) => {
    const reference = {
      assetId: asset.id,
      path: relative,
      provider: "fixture",
      updatedAt: new Date().toISOString(),
    };
    await input.beforePublish!(reference);
    publishing.resolve();
    await release.promise;
    await write(relative, "late body");
    const published =
      await assets.contextCapabilities().publishTranscriptionResult!(reference);
    return {
      asset: published,
      result: { text: "late body" },
      task: { resultPath: relative },
    } as Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>;
  });
  await api.call("transcription.submit", {
    operationId: "publish",
    assetId: asset.id,
  });
  await publishing.promise;
  const deleting = assets.run("remove_asset_completely", { assetId: asset.id });
  await vi.waitFor(async () => {
    await expect(
      api.call("transcription.submit", {
        operationId: "blocked-during-publication",
        assetId: asset.id,
      })
    ).rejects.toMatchObject({ code: "ASSET_REMOVAL_PENDING" });
  });
  expect(trash).not.toHaveBeenCalled();
  release.resolve();
  await deleting;
  await expect(fs.stat(location(relative))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect((await api.call("transcription.list", {})).tasks).toEqual([]);
});
it("keeps the source and catalog retryable when a derived recycle fails and tolerates a lost post-commit notification", async () => {
  await save("text");
  const filename = await write("derived/locked.vtt");
  await assets.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "captions",
    data: { path: "derived/locked.vtt", updatedAt: new Date().toISOString() },
  });
  await assets.shutdown();
  const catalog = location(".catalog/assets.jsonl");
  const legacy = JSON.parse((await fs.readFile(catalog, "utf8")).trim());
  legacy.derived = {
    legacy: { path: asset.path, updatedAt: new Date().toISOString() },
    ...legacy.derived,
  };
  await fs.writeFile(catalog, JSON.stringify(legacy) + "\n");
  assets = new AssetRuntime(root, ports());
  connect();
  const recycle = trash.getMockImplementation()!;
  trash.mockImplementation(async (target) => {
    if (target === filename) throw Error("locked");
    return recycle(target);
  });
  await expect(
    assets.run("remove_asset_completely", { assetId: asset.id })
  ).rejects.toThrow("locked");
  expect((await fs.stat(location(asset.path))).isFile()).toBe(true);
  expect(
    await assets.run("get_asset_by_id", { assetId: asset.id })
  ).not.toBeNull();
  await owner!.shutdown();
  owner = undefined;
  await assets.shutdown();
  assets = new AssetRuntime(root, ports());
  connect();
  trash.mockImplementation(recycle);
  emit.mockImplementation((event: string) => {
    if (event === "asset-deleted") throw Error("notification lost");
  });
  await assets.run("remove_asset_completely", { assetId: asset.id });
  expect(await assets.run("get_asset_by_id", { assetId: asset.id })).toBeNull();
  await expect(
    assets.transcriptionResults().save({
      operationId: "stale-edit",
      assetId: asset.id,
      expectedRevision: "a".repeat(64),
      text: "local",
    })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_ASSET_MISSING" });
  expect(
    trash.mock.calls.filter(([file]) => file === location(asset.path))
  ).toHaveLength(1);
});
it("binds an in-flight deletion to the original root while cancellation drains", async () => {
  const started = gate(),
    release = gate(),
    aborted = gate();
  const api = connect(async (input) => {
    started.resolve();
    await new Promise<void>((done) =>
      input.signal!.addEventListener(
        "abort",
        () => {
          aborted.resolve();
          done();
        },
        { once: true }
      )
    );
    await release.promise;
    throw Error("stopped");
  });
  await api.call("transcription.submit", {
    operationId: "root-switch",
    assetId: asset.id,
  });
  await started.promise;
  const deleting = assets.run("remove_asset_completely", { assetId: asset.id }),
    observed = deleting.then(
      (value) => ({ value }),
      (error) => ({ error })
    );
  await aborted.promise;
  const other = path.join(root, "other-assets");
  await fs.cp(path.join(root, "assets"), other, { recursive: true });
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ customAssetPath: other })
  );
  release.resolve();
  expect(await observed).toMatchObject({ error: expect.any(Error) });
  expect(trash).not.toHaveBeenCalled();
  await fs.writeFile(path.join(root, "app-settings/settings.json"), "{}");
  await assets.run("remove_asset_completely", { assetId: asset.id });
  expect((await fs.stat(path.join(other, asset.path))).isFile()).toBe(true);
});
it("keeps asset validation and admission ordered ahead of a concurrent removal", async () => {
  const entered = gate(),
    release = gate(),
    host = assets.contextCapabilities(),
    get = host.getAssetById!;
  host.getAssetById = async (id, signal) => {
    const value = await get(id, signal);
    entered.resolve();
    await release.promise;
    return value;
  };
  const api = connect(async () => {
    throw Error("should be cancelled before execution");
  }, host);
  const submitting = api.call("transcription.submit", {
    operationId: "read-race",
    assetId: asset.id,
  });
  await entered.promise;
  let removed = false;
  const deleting = assets
    .run("remove_asset_completely", { assetId: asset.id })
    .then(() => {
      removed = true;
    });
  await new Promise((done) => setTimeout(done, 20));
  const removedBeforeAdmission = removed;
  release.resolve();
  await submitting;
  await deleting;
  expect(removedBeforeAdmission).toBe(false);
  expect((await api.call("transcription.list", {})).tasks).toEqual([]);
});

it("reports only failed batch removals and preserves an internal index referenced by legacy metadata", async () => {
  const other = await importAsset(8),
    relative =
      "derived/" +
      (process.platform === "win32" ? ".INDEX.JSON" : ".index.json");
  await write(relative, "index");
  await assets.shutdown();
  const catalog = location(".catalog/assets.jsonl"),
    entries = (await fs.readFile(catalog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  entries.find((entry) => entry.id === asset.id).derived = {
    legacy: { path: relative },
  };
  await fs.writeFile(
    catalog,
    entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n"
  );
  assets = new AssetRuntime(root, ports());
  connect();
  expect(
    await assets.run("remove_assets_completely", {
      assetIds: [asset.id, other.id, other.id],
    })
  ).toEqual([asset.id]);
  expect(await fs.readFile(location(relative), "utf8")).toBe("index");
  expect(
    await assets.run("get_asset_by_id", { assetId: asset.id })
  ).not.toBeNull();
  expect(await assets.run("get_asset_by_id", { assetId: other.id })).toBeNull();
  expect((await fs.stat(location(asset.path))).isFile()).toBe(true);
});
