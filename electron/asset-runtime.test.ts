// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssetRuntime } from "../src/background-runtime/assets/runtime";
import { AssetRuntimeClient } from "./asset-runtime-client";
import { transcriptionResultPath } from "../src/background-runtime/host/transcription-result";
import type { Asset } from "../src/types/asset-management";
let root: string;
let runtime: AssetRuntime;
let client: AssetRuntimeClient;
const inspect = vi.fn(async () => ({ metadata: {} }));
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-asset-owner-"));
  inspect.mockReset().mockResolvedValue({ metadata: {} });
  runtime = new AssetRuntime(root, {
    inspectMedia: inspect,
    trashItem: async () => {},
    emit: () => {},
  });
  client = new AssetRuntimeClient((method, payload) =>
    runtime.callPrivate(method, payload)
  );
});
afterEach(async () => {
  await runtime.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});
const importText = (value: string, name = "sample.txt") =>
  client.run("import_asset_from_bytes", {
    bytes: Buffer.from(value),
    originalName: name,
    options: { sourceModule: "original" },
  }) as Promise<Asset>;
it("shares native content, generated import, and validated transcription publication with one catalog", async () => {
  const context = runtime.contextCapabilities();
  const asset = await context.importGeneratedAsset!({
    base64: Buffer.from("generated fixture").toString("base64"),
    originalName: "generated.txt",
    source: "fixture",
  });
  expect(
    await client.run("get_asset_binary", { relativePath: asset.path })
  ).toEqual(Array.from(Buffer.from("generated fixture")));
  expect(await context.getAssetById!(asset.id)).toMatchObject({
    id: asset.id,
    origins: [expect.objectContaining({ type: "generated" })],
  });
  const publication = {
    assetId: asset.id,
    path: transcriptionResultPath(asset),
    provider: "fixture",
    updatedAt: new Date().toISOString(),
  };
  await context.publishTranscriptionResult!(publication);
  expect(
    await client.run("get_asset_by_id", { assetId: asset.id })
  ).toMatchObject({
    metadata: { derived: { transcription: { path: publication.path } } },
  });
  await expect(
    context.publishTranscriptionResult!({
      ...publication,
      path: publication.path.replace("documents", "audio"),
    })
  ).rejects.toThrow();
});
it("pins a backup root across RPCs and rolls back new files plus reused origins before queued reads continue", async () => {
  const old = await importText("old fixture");
  const assetRoot = path.join(root, "assets");
  const incoming = path.join(root, "incoming.txt");
  const reused = path.join(root, "reuse.txt");
  await fs.writeFile(incoming, "new fixture");
  await fs.writeFile(reused, "old fixture");
  let restored!: Asset;
  let queued!: Promise<unknown>;
  await expect(
    client.withBackupAssets(async (access) => {
      const archived = {
        path: incoming,
        name: "new.txt",
        mimeType: "text/plain",
        originalAssetId: "archived-id",
      };
      restored = await access.restore(archived, "backup.aio-recall");
      expect(
        (
          await access.restore(
            { path: reused, name: "reuse.txt", mimeType: "text/plain" },
            "backup.aio-recall"
          )
        ).id
      ).toBe(old.id);
      const newRoot = path.join(root, "custom");
      await fs.mkdir(path.join(root, "app-settings"), { recursive: true });
      await fs.writeFile(
        path.join(root, "app-settings/settings.json"),
        JSON.stringify({ customAssetPath: newRoot })
      );
      expect((await access.describe(old.id)).path).toBe(
        path.join(assetRoot, old.path)
      );
      let observed = false;
      queued = client.run("get_asset_base_path").then((value) => {
        observed = true;
        return value;
      });
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(observed).toBe(false);
      throw Error("database commit failed");
    })
  ).rejects.toThrow("database commit failed");
  expect(await queued).toBe(path.join(root, "custom"));
  await expect(
    fs.stat(path.join(assetRoot, restored.path))
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(incoming, "utf8")).toBe("new fixture");
  await fs.writeFile(path.join(root, "app-settings/settings.json"), "{}");
  expect(await client.run("list_all_assets")).toEqual([
    expect.objectContaining({
      id: old.id,
      origins: [expect.objectContaining({ sourceModule: "original" })],
    }),
  ]);
});
it("waits for an accepted restore before shutdown rollback and keeps terminal decisions idempotent", async () => {
  const incoming = path.join(root, "incoming.txt");
  await fs.writeFile(incoming, "pending fixture");
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  inspect.mockImplementationOnce(async () => {
    entered();
    await gate;
    return { metadata: {} };
  });
  const token = await runtime.callPrivate("assets.backupBegin", null);
  const restore = runtime.callPrivate("assets.backupCall", {
    token,
    operation: "restore",
    args: {
      path: incoming,
      name: "pending.txt",
      mimeType: "text/plain",
      sourcePath: "backup",
    },
  });
  await started;
  let stopped = false;
  const shutdown = runtime.shutdown().then(() => {
    stopped = true;
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(stopped).toBe(false);
  } finally {
    release();
  }
  const asset = (await restore) as Asset;
  await shutdown;
  await expect(
    fs.stat(path.join(root, "assets", asset.path))
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    runtime.callPrivate("assets.backupEnd", { token, commit: false })
  ).resolves.toBeNull();
  await expect(
    runtime.callPrivate("assets.backupEnd", { token, commit: true })
  ).rejects.toThrow("另一结果");
});
