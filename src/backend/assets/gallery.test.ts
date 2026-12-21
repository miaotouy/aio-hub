// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import os from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { createMediaAssetImporter } from "../../background-runtime/media-generation";
import type {
  Asset,
  GalleryCleanupPreview,
  GalleryModule,
  GalleryPage,
} from "../../types/asset-management";

// Simulate a format that leaves the final bytes identical across different prompts.
vi.mock("../../utils/generatedMediaMetadataWriter", () => ({
  embedMetadata: async (bytes: ArrayBuffer) => bytes,
}));
const media = "media-generator",
  comfy = "comfyui";
const origin = (sourceModule: GalleryModule, type = "generated") => ({
  sourceModule,
  type,
  source: "fixture",
});
let root: string, runtime: AssetRuntime;
const comfyOutputs = new Set<string>();
const start = () =>
  new AssetRuntime(root, {
    emit() {},
    inspectMedia: async () => ({ metadata: {} }),
    trashItem: (filename) => fs.unlink(filename),
    galleryOutputs: async (module) =>
      module === comfy ? comfyOutputs : new Set<string>(),
  });
const run = <T = Asset>(command: string, args: Record<string, unknown> = {}) =>
  runtime.run(command, args) as Promise<T>;
const list = (filters: Record<string, unknown> = {}) =>
  run<GalleryPage>("list_gallery_assets", {
    page: 1,
    pageSize: 10,
    ...filters,
  });
const preview = (filters: Record<string, unknown> = {}) =>
  run<GalleryCleanupPreview>("preview_gallery_cleanup", filters);
const discard = (
  assetId: string,
  sourceModule: GalleryModule,
  discarded = true
) => run("set_gallery_discarded", { assetId, sourceModule, discarded });
const add = (module: GalleryModule, type = "generated", seed = 1) =>
  run("import_asset_from_bytes", {
    originalName: "sample.png",
    bytes: [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, seed],
    options: { origin: origin(module, type) },
  });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-gallery-"));
  comfyOutputs.clear();
  runtime = start();
});
afterEach(async () => {
  await runtime.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-gallery-")
  )
    throw Error("Unexpected cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

it("keeps local inputs distinct from outputs on all deduplication paths and releases only the selected pair", async () => {
  const local = await add(comfy, "local"),
    assetId = local.id;
  const model = await add(media);
  expect(model.id).toBe(assetId);
  expect((await list({ sourceModule: comfy })).totalItems).toBe(0);
  expect(
    await run("list_assets_paginated", {
      payload: {
        page: 1,
        pageSize: 10,
        sortBy: "date",
        sortOrder: "desc",
        filterSourceModule: comfy,
        filterOrigin: "generated",
      },
    })
  ).toMatchObject({ totalItems: 0 });
  const both = await add(comfy);
  expect(both.origins).toHaveLength(3);
  expect((await list()).items).toMatchObject([
    { id: assetId, matchedSources: [media, comfy] },
  ]);
  expect(
    await run("remove_gallery_source", { assetId, sourceModule: comfy })
  ).toMatchObject({ origins: [origin(comfy, "local"), origin(media)] });
  const found = await run("find_asset_by_hash", {
    hash: local.metadata!.sha256,
    sourceToAdd: origin(comfy),
  });
  expect(found.origins).toHaveLength(3);
  await run("remove_asset_source", { assetId, sourceModule: comfy });
  await run("add_asset_source", { assetId, origin: origin(media, "local") });
  expect(
    await run("remove_gallery_source", { assetId, sourceModule: media })
  ).toMatchObject({ origins: [origin(media, "local")] });
});

it("rechecks both discarded sources after preparation and counts only releases that actually committed", async () => {
  const { id: assetId } = await add(media);
  await add(comfy);
  await discard(assetId, media);
  expect((await list()).items[0].matchedSources).toEqual([comfy]);
  await discard(assetId, comfy);
  expect((await list({ view: "discarded" })).totalItems).toBe(2);
  expect(await preview({ sourceModule: comfy })).toMatchObject({
    sourceCount: 1,
    fileCount: 0,
  });
  const plan = await preview();
  expect(plan).toMatchObject({ sourceCount: 2, fileCount: 1 });
  runtime.connectRemovalScope(async (_id, prepare) => {
    const work = await prepare();
    if (work.kind === "retained") return work.value;
    await discard(assetId, media, false);
    return (await work.commit()).value;
  });
  expect(
    await run("commit_gallery_cleanup", { targets: plan.targets })
  ).toEqual({ sourceCount: 1, fileCount: 0 });
  expect((await list()).items[0].origins).toMatchObject([origin(media)]);
  expect(
    await run("commit_gallery_cleanup", { targets: plan.targets })
  ).toEqual({ sourceCount: 0, fileCount: 0 });
});

it("only releases matching prompts and never deletes a file absent from the preview count", async () => {
  const { id: assetId } = await add(media);
  await add(comfy);
  await run("save_asset_generation", {
    assetId,
    metadata: { prompt: "mountain" },
  });
  expect(
    (await list({ searchQuery: "MOUNTAIN" })).items[0].matchedSources
  ).toEqual([media]);
  await discard(assetId, media);
  await discard(assetId, comfy);
  const before = await preview({ searchQuery: "mountain" });
  expect(before).toMatchObject({ sourceCount: 1, fileCount: 0 });
  await run("remove_gallery_source", { assetId, sourceModule: comfy });
  expect(
    await run("commit_gallery_cleanup", { targets: before.targets })
  ).toEqual({ sourceCount: 0, fileCount: 0 });
  const after = await preview({ searchQuery: "mountain" });
  expect(after).toMatchObject({ sourceCount: 1, fileCount: 1 });
  expect(
    await run("commit_gallery_cleanup", { targets: after.targets })
  ).toEqual({ sourceCount: 1, fileCount: 1 });
  expect(await run("get_asset_by_id", { assetId })).toBeNull();
});

it("keeps a star across restarts and module removal, and requires confirmation for the last retention", async () => {
  const { id: assetId, path: relative } = await add(media);
  await add(comfy);
  await discard(assetId, media);
  await discard(assetId, comfy);
  const { targets } = await preview();
  await run("set_asset_favorite", {
    assetId,
    favorite: true,
    sourceModule: comfy,
  });
  await runtime.shutdown();
  runtime = start();
  expect((await list()).items[0].matchedSources).toEqual([comfy]);
  expect((await list({ view: "discarded" })).items[0].matchedSources).toEqual([
    media,
  ]);
  await expect(discard(assetId, comfy)).rejects.toMatchObject({
    code: "ASSET_FAVORITED",
  });
  expect(await run("commit_gallery_cleanup", { targets })).toEqual({
    sourceCount: 0,
    fileCount: 0,
  });
  await run("remove_asset_source", { assetId, sourceModule: media });
  await run("remove_gallery_source", { assetId, sourceModule: comfy });
  expect(
    (await list({ view: "favorites", sourceModule: comfy })).totalItems
  ).toBe(0);
  expect((await list({ view: "favorites" })).items).toMatchObject([
    { id: assetId, matchedSources: [] },
  ]);
  expect(
    await run("set_asset_favorite", { assetId, favorite: false })
  ).toMatchObject({ requiresConfirmation: true, asset: { id: assetId } });
  expect((await fs.stat(path.join(root, "assets", relative))).isFile()).toBe(
    true
  );
  expect(
    await run("set_asset_favorite", {
      assetId,
      favorite: false,
      confirmDelete: true,
    })
  ).toEqual({ requiresConfirmation: false, asset: null });
  await expect(
    fs.stat(path.join(root, "assets", relative))
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("uses the generation task's custom proxy for media downloads and redirects", async () => {
  const urls: string[] = [];
  const proxy = createServer((req, res) => {
    urls.push(req.url!);
    if (urls.length === 1) {
      res.writeHead(302, { location: "http://cdn.invalid/result.jpg" });
      res.end();
    } else {
      res.end(Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==", "base64"));
    }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    const { port } = proxy.address() as { port: number };
    const result = await createMediaAssetImporter(
      runtime.manager,
      async () => "DIRECT"
    )(
      { type: "image", taskId: "proxy" },
      { profileId: "profile", modelId: "m", prompt: "image" },
      {
        content: "",
        images: [{ url: "http://model.invalid/image", mimeType: "image/jpeg" }],
      },
      new AbortController().signal,
      { mode: "custom", customUrl: `http://127.0.0.1:${port}` }
    );
    expect(result.assets).toHaveLength(1);
    expect(urls).toEqual([
      "http://model.invalid/image",
      "http://cdn.invalid/result.jpg",
    ]);
  } finally {
    proxy.close();
  }
});

it("keeps previous and revised prompts for identical output bytes, including legacy metadata and favorite-only results", async () => {
  const image = (prompt: string) =>
    createMediaAssetImporter(runtime.manager, async () => "")(
      { type: "image", taskId: prompt },
      { profileId: "profile", modelId: "m", prompt },
      {
        content: "",
        images: [
          {
            b64_json: "/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==",
            mimeType: "image/jpeg",
          },
        ],
        revisedPrompt: `修订${prompt}`,
      },
      new AbortController().signal,
      { mode: "none" }
    );
  const { id: assetId } = (await image("初稿")).assets[0];
  await discard(assetId, media);
  await runtime.shutdown();
  const catalog = path.join(root, "assets/.catalog/assets.jsonl");
  const old = JSON.parse(await fs.readFile(catalog, "utf8"));
  delete old.generationSearch;
  await fs.writeFile(catalog, JSON.stringify(old) + "\n");
  runtime = start();
  expect(
    (await list({ view: "discarded", searchQuery: "初稿" })).totalItems
  ).toBe(1);
  const results = await Promise.all([image("春雨"), image("夜色")]);
  expect(results.map((result) => result.assetIds)).toEqual([
    [assetId],
    [assetId],
  ]);
  expect((await list()).totalItems).toBe(0);
  await run("set_asset_favorite", { assetId, favorite: true });
  const asset = await run("remove_gallery_source", {
    assetId,
    sourceModule: media,
  });
  const current = JSON.parse(
    await fs.readFile(
      path.join(root, "assets", asset.metadata!.derived!.generation.path!),
      "utf8"
    )
  );
  expect(current.prompt).toBe("夜色");
  for (const searchQuery of ["修订初稿", "春雨", "修订夜色"])
    expect(
      (await list({ view: "favorites", searchQuery })).items.map(
        (item) => item.id
      )
    ).toEqual([assetId]);
});

it("expands every historical output before pagination, and repairs only proven old input/output collisions once", async () => {
  const catalog = path.join(root, "assets/.catalog/assets.jsonl"),
    sessions = path.join(root, "media-generator/sessions");
  await fs.mkdir(path.dirname(catalog), { recursive: true });
  await fs.mkdir(sessions, { recursive: true });
  const entries = Array.from({ length: 106 }, (_, i) => {
    const id = String(i).padStart(3, "0");
    return {
      id,
      name: id + ".png",
      path: `images/${id}.png`,
      assetType: "image",
      mimeType: "image/png",
      size: 1,
      createdAt: "2025-01-01T00:00:00Z",
      origins: [
        i < 101 ? origin(media) : origin(i < 104 ? media : comfy, "local"),
      ],
    };
  });
  await fs.writeFile(
    catalog,
    entries.map((item) => JSON.stringify(item)).join("\n")
  );
  comfyOutputs.add("104");
  const nodes = [
    ...entries.slice(0, 100).map((entry) => ({
      resultAssetId: entry.id,
      input: { prompt: "Aurora" },
    })),
    {
      resultAssetIds: ["100", "101"],
      resultAssets: [{ id: "101" }, { id: "102" }],
      input: { modelId: "Aurora" },
    },
    { resultAsset: { id: "102" } },
  ].map((taskSnapshot, i) => ({
    content: i === 101 ? "old body" : "",
    metadata: { taskSnapshot },
  }));
  await fs.writeFile(
    path.join(sessions, "legacy.json"),
    JSON.stringify({ nodes: { ...nodes } })
  );
  const page = await list({
    page: 11,
    searchQuery: "aurora",
    filterType: "image",
  });
  expect(page.totalItems).toBe(103);
  expect(page.items.map((item) => item.id)).toEqual(["100", "101", "102"]);
  expect(
    (await list({ searchQuery: "old body" })).items.map((item) => item.id)
  ).toEqual(["102"]);
  expect(
    (await list({ sourceModule: comfy })).items.map((item) => item.id)
  ).toEqual(["104"]);
  await run("remove_gallery_source", { assetId: "104", sourceModule: comfy });
  await runtime.shutdown();
  runtime = start();
  expect((await list({ sourceModule: comfy })).totalItems).toBe(0);
});

it("finds literal punctuation in historical prompts from a mounted sessions directory", async () => {
  const asset = await add(media);
  const mounted = path.join(root, "mounted-sessions");
  await fs.mkdir(mounted);
  await fs.mkdir(path.join(root, "media-generator"), { recursive: true });
  await fs.symlink(
    mounted,
    path.join(root, "media-generator/sessions"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await fs.writeFile(path.join(mounted, "damaged.json"), "{unfinished");
  await fs.writeFile(
    path.join(mounted, "history.json"),
    JSON.stringify({
      nodes: {
        user: {
          content: "中文 A+B.1",
          metadata: { taskSnapshot: { resultAssetId: asset.id } },
        },
      },
    })
  );

  expect(
    (await list({ searchQuery: "a+b.1" })).items.map((item) => item.id)
  ).toEqual([asset.id]);
  expect((await list({ searchQuery: "a.b" })).totalItems).toBe(0);
});
