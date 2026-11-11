// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { TranscriptionSettingsRepository } from "./settings";
import { BackendServices } from "../services";
import { ChatContextConfiguration } from "../chat/context-configuration";
import {
  createDefaultTranscriptionConfig,
  type TranscriptionSettingsSnapshot,
} from "../../shared/transcription/settings";
let root: string, repository: TranscriptionSettingsRepository;
const changed = vi.fn();
const command = (snapshot: TranscriptionSettingsSnapshot) => ({
  operationId: crypto.randomUUID(),
  expectedRevision: snapshot.revision,
  config: snapshot.config,
});
const file = () => path.join(root, "transcription/config.json");
beforeEach(async () => {
  root = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-transcription-settings-")
  );
  changed.mockReset();
  repository = new TranscriptionSettingsRepository(root, changed);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-transcription-settings-")
  )
    throw Error("Unexpected fixture path");
  await fs.rm(root, { recursive: true, force: true });
});
it("projects legacy fields without rewriting and retains unknown nested fields on save", async () => {
  await fs.mkdir(path.dirname(file()));
  const raw =
    "\uFEFF" +
    JSON.stringify({
      version: "legacy",
      image: { mode: "ocr", future: "keep", additionalPrompt: "image-extra" },
      ffmpegPath: "C:/tools/ffmpeg.exe",
      future: { flag: true },
    });
  await fs.writeFile(file(), raw);
  const before = await repository.read();
  expect(before.config).toMatchObject({
    maxConcurrentTasks: 2,
    image: {
      mode: "ocr",
      ocrEngineType: "default",
      additionalPrompt: "image-extra",
    },
    ffmpegPath: "C:/tools/ffmpeg.exe",
  });
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  const save = command(before);
  save.config.image.modelIdentifier = "fixture-model";
  await repository.save(save);
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toMatchObject({
    version: "legacy",
    future: { flag: true },
    image: { future: "keep", modelIdentifier: "fixture-model" },
  });
  expect(changed.mock.calls).toEqual([[]]);
  const reset = command(await repository.read());
  reset.config = createDefaultTranscriptionConfig();
  await repository.save(reset);
  const restored = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(restored.ffmpegPath).toBeUndefined();
  expect(restored.image.additionalPrompt).toBeUndefined();
  expect(restored.image).toMatchObject({ mode: "vlm", future: "keep" });
  expect((await repository.read()).config.ffmpegPath).toBeUndefined();
  if (process.platform !== "win32")
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
});
it("serializes competing edits and deduplicates retries only in the live owner", async () => {
  const initial = await repository.read();
  const first = {
      ...command(initial),
      config: { ...initial.config, timeout: 180 },
    },
    second = {
      ...command(initial),
      config: { ...initial.config, timeout: 240 },
    };
  const other = new TranscriptionSettingsRepository(root);
  try {
    const results = await Promise.allSettled([
      repository.save(first),
      other.save(second),
    ]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(
      1
    );
    expect(results.find((item) => item.status === "rejected")).toMatchObject({
      reason: { code: "TRANSCRIPTION_SETTINGS_CONFLICT" },
    });
    const accepted = results[0].status === "fulfilled" ? first : second;

    const acceptedOwner =
      results[0].status === "fulfilled" ? repository : other;
    const originalReceipt = results.find(
      (row) => row.status === "fulfilled"
    ) as PromiseFulfilledResult<{ revision: string }>;
    const update = command(await repository.read());
    update.config.timeout = 300;
    await repository.save(update);
    expect(await acceptedOwner.save(accepted)).toEqual(originalReceipt.value);
    await expect(
      acceptedOwner.save({
        ...accepted,
        config: { ...accepted.config, timeout: 360 },
      })
    ).rejects.toMatchObject({
      code: "TRANSCRIPTION_SETTINGS_OPERATION_CONFLICT",
    });
    await repository.shutdown();
    repository = new TranscriptionSettingsRepository(root, changed);
    await expect(repository.save(accepted)).rejects.toMatchObject({
      code: "TRANSCRIPTION_SETTINGS_CONFLICT",
    });
    expect((await repository.read()).config.timeout).toBe(300);
  } finally {
    await other.shutdown();
  }
});
it("preserves corrupt documents and rejects invalid public values without overwriting the last accepted configuration", async () => {
  await fs.mkdir(path.dirname(file()));
  for (const raw of [
    '{"image":{"mode":"invalid"}}',
    '{"timeout":"120"}',
    "{broken",
  ]) {
    await fs.writeFile(file(), raw);
    await expect(repository.read()).rejects.toMatchObject({
      code: "TRANSCRIPTION_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe(raw);
  }
  await fs.unlink(file());
  const initial = await repository.read();
  await repository.save(command(initial));
  const stored = await fs.readFile(file(), "utf8");
  const base = command(await repository.read());
  for (const config of [
    { ...base.config, maxConcurrentTasks: 9 },
    {
      ...base.config,
      image: { ...base.config.image, ocrEngineType: "unknown" },
    },
    {
      ...base.config,
      image: { ...base.config.image, mode: "vlm", injected: true },
    },
    { ...base.config, video: { ...base.config.video, maxFps: 0 } },
  ]) {
    await expect(
      repository.save({ ...base, operationId: crypto.randomUUID(), config })
    ).rejects.toMatchObject({ code: "TRANSCRIPTION_SETTINGS_INVALID" });
    expect(await fs.readFile(file(), "utf8")).toBe(stored);
  }
});
it("shares accepted settings with execution reads through direct RPC and keeps detached editor mutations local", async () => {
  const backend = new BackendServices({ root });
  try {
    const initial = (await backend.call(
      "transcriptionSettings.read",
      null
    )) as TranscriptionSettingsSnapshot;
    const input = command(initial);
    input.config.image.modelIdentifier = "saved-model";
    input.config.additionalPrompt = "saved-extra";
    await backend.call("transcriptionSettings.save", input);
    input.config.image.modelIdentifier = "unsaved-draft";
    const execution = new ChatContextConfiguration(root);
    expect(await execution.read("transcription/config.json")).toMatchObject({
      image: { modelIdentifier: "saved-model" },
      additionalPrompt: "saved-extra",
    });
    await expect(
      backend.call("transcriptionSettings.read", {})
    ).rejects.toMatchObject({ code: "TRANSCRIPTION_SETTINGS_INVALID" });
    expect(await backend.call("tools.listTasks", null)).toEqual([]);
  } finally {
    await backend.shutdown();
  }
});
it("holds competing reads during archive restore and notifies editors after the restored configuration is validated", async () => {
  await repository.save(command(await repository.read()));
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((done) => {
    entered = done;
  });
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const capture = repository.archiveScope(async () => {
    const document = JSON.parse(await fs.readFile(file(), "utf8"));
    document.timeout = 420;
    await fs.writeFile(file(), JSON.stringify(document));
    await repository.validateArchive(["transcription/config.json"]);
    entered();
    await gate;
  }, true);
  const other = new TranscriptionSettingsRepository(root);
  try {
    await ready;
    let completed = false;
    const reading = other.read().then((snapshot) => {
      completed = true;
      return snapshot;
    });
    await new Promise((done) => setTimeout(done, 25));
    expect(completed).toBe(false);
    release();
    await capture;
    expect((await reading).config.timeout).toBe(420);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    release();
    await capture;
    await other.shutdown();
  }
});
it("reads and saves a mounted configuration directory and closes admission on shutdown", async () => {
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(root, "transcription"),
    process.platform === "win32" ? "junction" : "dir"
  );
  const before = await repository.read();
  const input = command(before);
  input.config.timeout = 240;
  await repository.save(input);
  expect(
    JSON.parse(await fs.readFile(path.join(outside, "config.json"), "utf8"))
      .timeout
  ).toBe(240);
  await repository.shutdown();
  await expect(repository.read()).rejects.toMatchObject({
    code: "TRANSCRIPTION_SETTINGS_STOPPED",
  });
});
