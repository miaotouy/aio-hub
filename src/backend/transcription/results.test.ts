// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { ChatTranscriptionTasks } from "../chat/transcription-tasks";
import { TranscriptionRuntime } from "./runtime";
import { transcriptionResultPath } from "../../background-runtime/host/transcription-result";
import type { Asset } from "../../types/asset-management";
let root: string,
  assets: AssetRuntime,
  owner: ChatTranscriptionTasks | undefined,
  asset: Asset;
const emit = vi.fn();
const ports = () => ({
  emit,
  trashItem: vi.fn(),
  inspectMedia: async () => ({ metadata: {} }),
});
const command = (revision: string, text = "edited") => ({
  operationId: crypto.randomUUID(),
  assetId: asset.id,
  expectedRevision: revision,
  text,
});
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-result-edit-"));
  assets = new AssetRuntime(root, ports());
  emit.mockReset();
  asset = (await assets.run("import_asset_from_bytes", {
    bytes: [1, 2, 3],
    originalName: "fixture.wav",
    options: { generateThumbnail: false },
  })) as Asset;
  await fs.mkdir(path.join(root, "transcription"));
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({ maxRetries: 0, executionDelay: 0 })
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await owner?.shutdown();
  owner = undefined;
  await assets.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-result-edit-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("atomically publishes revision-bound text and replays receipts across newer edits and restart", async () => {
  const results = assets.transcriptionResults(),
    initial = await results.read(asset.id),
    first = command(initial.revision, "first 中文");
  expect(initial.text).toBeNull();
  const saved = await results.save(first);
  expect(await results.read(asset.id)).toEqual(saved);
  const next = await results.save(command(saved.revision, "second"));
  expect(next.revision).not.toBe(saved.revision);
  const replay = await results.save(
    JSON.parse(
      JSON.stringify({
        text: first.text,
        expectedRevision: first.expectedRevision,
        assetId: first.assetId,
        operationId: first.operationId,
      })
    )
  );
  expect(replay).toEqual(saved);
  expect((await results.read(asset.id)).text).toBe("second");
  await expect(
    results.save({ ...first, text: "changed identity" })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_RESULT_OPERATION_CONFLICT" });
  await expect(
    results.save(command(initial.revision, "stale"))
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_RESULT_CONFLICT" });
  expect(
    ((await assets.run("get_asset_by_id", { assetId: asset.id })) as Asset)
      .metadata
  ).not.toHaveProperty("_transcriptionEdits");
  await assets.shutdown();
  assets = new AssetRuntime(root, ports());
  expect(await assets.transcriptionResults().save(first)).toEqual(saved);
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "second"
  );
});
it("keeps the original body and catalog when the commit fails, then retries the same command", async () => {
  const results = assets.transcriptionResults(),
    first = await results.save(
      command((await results.read(asset.id)).revision, "original")
    ),
    body = path.join(root, "assets", first.info!.path!),
    before = await fs.readFile(path.join(root, "assets/.catalog/assets.jsonl"));
  const cmd = command(first.revision, "replacement"),
    rename = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith("assets.jsonl")) throw Error("disk full");
    return rename(from, to);
  });
  await expect(results.save(cmd)).rejects.toThrow("disk full");
  expect(await fs.readFile(body, "utf8")).toBe("original");
  expect(
    await fs.readFile(path.join(root, "assets/.catalog/assets.jsonl"))
  ).toEqual(before);
  expect(await results.read(asset.id)).toEqual(first);
  spy.mockRestore();
  const saved = await results.save(cmd);
  expect((await results.read(asset.id)).text).toBe("replacement");
  expect(saved.info!.path).not.toBe(first.info!.path);
  expect(await fs.readFile(body, "utf8")).toBe("original");
});
it("detects an external body update and preserves legacy bytes and metadata on read", async () => {
  const relative = transcriptionResultPath(asset),
    filename = path.join(root, "assets", relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const original = Buffer.from("\uFEFF原始正文");
  await fs.writeFile(filename, original);
  await assets.manager.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "transcription",
    data: {
      path: relative,
      updatedAt: new Date().toISOString(),
      provider: "legacy",
      warning: "legacy warning",
    },
  });
  const results = assets.transcriptionResults(),
    snapshot = await results.read(asset.id);
  expect(snapshot.text).toBe("原始正文");
  expect(await fs.readFile(filename)).toEqual(original);
  await fs.writeFile(filename, "external update");
  await expect(results.save(command(snapshot.revision))).rejects.toMatchObject({
    code: "TRANSCRIPTION_RESULT_CONFLICT",
  });
  expect(await fs.readFile(filename, "utf8")).toBe("external update");
});
it("preserves unknown catalog fields and accepts a committed save when event delivery fails", async () => {
  const location = path.join(root, "assets/.catalog/assets.jsonl"),
    raw = JSON.parse((await fs.readFile(location, "utf8")).trim());
  raw.future = { keep: true };
  await assets.shutdown();
  await fs.writeFile(location, JSON.stringify(raw) + "\n");
  assets = new AssetRuntime(root, ports());
  const results = assets.transcriptionResults();
  emit.mockImplementationOnce(() => {
    throw Error("event lost");
  });
  const cmd = command((await results.read(asset.id)).revision);
  const saved = await results.save(cmd);
  expect(await results.replay(cmd)).toEqual(saved);
  expect(
    JSON.parse((await fs.readFile(location, "utf8")).trim()).future
  ).toEqual({ keep: true });
});
it("rejects unrelated paths and missing bodies without creating replacement content", async () => {
  await assets.manager.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "transcription",
    data: { path: "derived/unrelated.md", updatedAt: new Date().toISOString() },
  });
  await expect(assets.transcriptionResults().read(asset.id)).rejects.toThrow(
    "路径"
  );
  await assets.manager.run("update_asset_derived_data", {
    assetId: asset.id,
    key: "transcription",
    data: {
      path: transcriptionResultPath(asset),
      updatedAt: new Date().toISOString(),
    },
  });
  await expect(assets.transcriptionResults().read(asset.id)).rejects.toThrow();
});
it("serializes new admissions behind the result commit and still replays an old save during active work", async () => {
  const host = assets.contextCapabilities(),
    results = assets.transcriptionResults(),
    entered = gate(),
    release = gate(),
    started = gate();
  owner = new ChatTranscriptionTasks(
    root,
    {
      execute: async (input) => {
        started.resolve();
        await new Promise<void>((done) =>
          input.signal!.addEventListener("abort", () => done(), { once: true })
        );
        throw Error("stopped");
      },
    },
    host
  );
  const api = new TranscriptionRuntime(owner, host, results),
    snapshot = await api.call("transcription.result.read", {
      assetId: asset.id,
    }),
    cmd = command(snapshot.revision);
  const save = results.save.bind(results);
  vi.spyOn(results, "save").mockImplementationOnce(async (request) => {
    entered.resolve();
    await release.promise;
    return save(request);
  });
  const saving = api.call("transcription.result.save", cmd);
  await entered.promise;
  let accepted = false;
  const admission = owner
    .admit({ operationId: "after-save", assetId: asset.id })
    .then((value) => {
      accepted = true;
      return value;
    });
  const duplicate = api.call("transcription.result.save", cmd).then(
    (result) => ({ result }),
    (error) => ({ error })
  );
  await new Promise((done) => setTimeout(done, 20));
  const admittedBeforeCommit = accepted;
  release.resolve();
  expect(admittedBeforeCommit).toBe(false);
  const saved = await saving;
  const task = await admission;
  await started.promise;
  expect(await duplicate).toEqual({ result: saved });
  expect(await api.call("transcription.result.save", cmd)).toEqual(saved);
  await expect(
    api.call(
      "transcription.result.save",
      command(saved.revision, "active edit")
    )
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_ACTIVE_TASK" });
  await owner.cancel(task.id);
});

it("retires old edit receipts within the bounded window and rejects their original stale commands", async () => {
  const results = assets.transcriptionResults(),
    first = command((await results.read(asset.id)).revision, "first"),
    initial = await results.save(first);
  let current = initial;
  for (let i = 0; i < 128; i++)
    current = await results.save(command(current.revision, "edit-" + i));
  expect(await results.replay(first)).toBeUndefined();
  await expect(results.save(first)).rejects.toMatchObject({
    code: "TRANSCRIPTION_RESULT_CONFLICT",
  });
  expect(await results.read(asset.id)).toEqual(current);
});
