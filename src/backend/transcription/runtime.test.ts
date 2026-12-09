// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChatTranscriptionTasks } from "../chat/transcription-tasks";
import { TranscriptionRuntime } from "./runtime";
import { createChatTranscriptionConfig } from "../../shared/chat/transcription-config";
import { DEFAULT_SETTINGS } from "../../shared/chat/default-settings";
import type {
  ExecuteOptions,
  ChatTranscriptionRuntime,
} from "../chat/transcription-runtime";
import type { Asset } from "../../types/asset-management";
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let root: string, owner: ChatTranscriptionTasks | undefined;
const asset = (id: string) =>
  ({
    id,
    type: "image",
    path: "images/" + id + ".png",
    name: id + ".png",
    mimeType: "image/png",
  }) as Asset;
const ports = () => ({
  getAssetById: vi.fn(async (id: string) => asset(id)),
  publishTranscriptionResult: vi.fn(async () => asset("asset")),
});
const result = (input: ExecuteOptions) =>
  ({
    asset: asset(input.assetId),
    result: { text: "recognized" },
    task: {
      id: input.execution!.id,
      resultPath: "derived/" + input.assetId + "/transcription.md",
    },
  }) as Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>;
const settings = async (extra = {}) =>
  fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({
      maxConcurrentTasks: 1,
      executionDelay: 0,
      maxRetries: 0,
      timeout: 120,
      customPrompt: "first",
      ...extra,
    })
  );
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-public-transcription-"));
  await fs.mkdir(path.join(root, "transcription"));
  await settings();
});
afterEach(async () => {
  await owner?.shutdown();
  owner = undefined;
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-public-transcription-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("replays accepted public commands across settings changes, hidden history and restart", async () => {
  const execute = vi.fn(async (input: ExecuteOptions) => result(input)),
    host = ports();
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  let api = new TranscriptionRuntime(owner, host);
  const command = {
    operationId: "op",
    assetId: "asset",
    overrideConfig: { customPrompt: "immutable" },
  };
  const receipt = await api.call("transcription.submit", command);
  await owner.wait(receipt.id);
  expect(receipt).toMatchObject({
    assetType: "image",
    filename: "asset.png",
    overrideConfig: command.overrideConfig,
  });
  expect(receipt).not.toHaveProperty("config");
  expect(receipt).not.toHaveProperty("fingerprint");
  const first = await api.call("transcription.list", {});
  expect(first.tasks).toHaveLength(1);
  const fullReads = vi.spyOn(owner.journal, "list");
  expect(
    await api.call("transcription.list", { version: first.version })
  ).toEqual({ version: first.version });
  expect(fullReads).not.toHaveBeenCalled();
  await api.call("transcription.hide", { ids: [receipt.id] });
  expect(
    (await api.call("transcription.list", { version: first.version })).tasks
  ).toEqual([]);
  await settings({ customPrompt: "second" });
  await owner.shutdown();
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  api = new TranscriptionRuntime(owner, host);
  const replay = await api.call("transcription.submit", command);
  expect(replay.id).toBe(receipt.id);
  expect(replay.hiddenAt).toBeTypeOf("number");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0].execution!.config.customPrompt).toBe("first");
  expect(
    (await api.call("transcription.list", { version: first.version })).tasks
  ).toEqual([]);
});
it("rejects active history cleanup and waits for cancellation resource drain", async () => {
  const started = gate(),
    aborted = gate(),
    release = gate(),
    host = ports();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    started.resolve();
    await new Promise<void>((done) =>
      input.signal!.addEventListener("abort", () => done(), { once: true })
    );
    aborted.resolve();
    await release.promise;
    throw Error("stopped");
  });
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  const api = new TranscriptionRuntime(owner, host);
  const task = await api.call("transcription.submit", {
    operationId: "cancel",
    assetId: "asset",
  });
  await started.promise;
  await expect(
    api.call("transcription.hide", { ids: [task.id] })
  ).rejects.toThrow("任务结束");
  let done = false;
  const cancellation = api
    .call("transcription.cancel", { id: task.id })
    .then((value) => {
      done = true;
      return value;
    });
  await aborted.promise;
  expect(done).toBe(false);
  expect(
    (await api.call("transcription.get", { id: task.id })).cancelRequested
  ).toBe(true);
  release.resolve();
  expect((await cancellation).status).toBe("cancelled");
  expect(host.publishTranscriptionResult).not.toHaveBeenCalled();
  await api.call("transcription.hide", { ids: [task.id] });
  expect((await owner.journal.operation("cancel"))?.status).toBe("cancelled");
});
it("rejects malformed overrides and reports definitive missing-asset rejection", async () => {
  const host = ports();
  owner = new ChatTranscriptionTasks(
    root,
    { execute: async (input) => result(input) },
    host
  );
  const api = new TranscriptionRuntime(owner, host);
  for (const overrideConfig of [
    { timeout: 0 },
    { image: { unknown: true } },
    { maxConcurrentTasks: 9 },
  ])
    await expect(
      api.call("transcription.submit", {
        operationId: "invalid",
        assetId: "asset",
        overrideConfig,
      })
    ).rejects.toMatchObject({ code: "TRANSCRIPTION_INVALID_REQUEST" });
  host.getAssetById.mockResolvedValueOnce(null as unknown as Asset);
  await expect(
    api.call("transcription.submit", {
      operationId: "missing",
      assetId: "missing",
    })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_ASSET_MISSING" });
  expect(await owner.list()).toEqual([]);
});

it("accepts audio transcription from legacy chat settings and preserves the selected parameters", async () => {
  const saved = structuredClone(DEFAULT_SETTINGS.transcription);
  Object.assign(saved.image, {
    enableSlicer: true,
    slicerConfig: { minCutHeight: 480 },
  });
  Object.assign(saved.video, { compressionPreset: "auto_size" });
  Object.assign(saved, { autoTranscribe: false, preferTranscribed: true });
  Object.assign(saved.audio, {
    modelIdentifier: "audio:chosen",
    customPrompt: "transcribe with timestamps",
    temperature: 1,
    maxTokens: 16384,
    maxDirectSizeMB: 12,
  });
  saved.enableRefusalDetection = false;
  saved.refusalKeywords = ["custom refusal"];
  const host = ports();
  host.getAssetById.mockResolvedValue({
    ...asset("audio"),
    type: "audio",
    path: "audio/sample.m4a",
    mimeType: "audio/mp4",
  });
  const execute = vi.fn(async (input: ExecuteOptions) => result(input));
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  const api = new TranscriptionRuntime(owner, host);
  await expect(
    api.call("transcription.submit", {
      operationId: "legacy-chat-audio-rejected",
      assetId: "audio",
      overrideConfig: {
        image: saved.image,
        audio: saved.audio,
        video: saved.video,
        document: saved.document,
      },
    })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_INVALID_REQUEST" });
  const overrideConfig = JSON.parse(
    JSON.stringify(createChatTranscriptionConfig(saved))
  );
  const task = await api.call("transcription.submit", {
    operationId: "legacy-chat-audio",
    assetId: "audio",
    overrideConfig,
  });
  expect((await owner.wait(task.id)).status).toBe("completed");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0].overrideConfig).toMatchObject({
    audio: {
      modelIdentifier: "audio:chosen",
      customPrompt: "transcribe with timestamps",
      temperature: 1,
      maxTokens: 16384,
      maxDirectSizeMB: 12,
      enableCompression: true,
      bitrate: "128k",
    },
    enableRefusalDetection: false,
    refusalKeywords: ["custom refusal"],
  });
  expect(saved.image).toHaveProperty("slicerConfig.minCutHeight", 480);
});
it("imports legacy display records once with exact backup, interrupted active work and lazy cached text", async () => {
  const bytes = Buffer.from(
    "\uFEFF" +
      JSON.stringify({
        future: { preserve: true },
        list: [
          {
            id: "old",
            assetId: "asset",
            assetType: "image",
            path: "images/asset.png",
            status: "processing",
            createdAt: 1,
            resultText: "cached",
          },
        ],
      })
  );
  await fs.writeFile(path.join(root, "transcription/tasks.json"), bytes);
  const execute = vi.fn(async (input: ExecuteOptions) => result(input)),
    host = ports();
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  let api = new TranscriptionRuntime(owner, host);
  const list = await api.call("transcription.list", {});
  expect(list.tasks).toHaveLength(1);
  const task = list.tasks![0];
  expect(task.status).toBe("interrupted");
  expect(task).not.toHaveProperty("resultText");
  expect(task).not.toHaveProperty("legacyResultText");
  expect(
    (await api.call("transcription.get", { id: task.id })).resultText
  ).toBe("cached");
  const backups = await fs.readdir(path.join(root, "transcription/backups"));
  expect(backups).toHaveLength(1);
  expect(
    await fs.readFile(path.join(root, "transcription/backups", backups[0]))
  ).toEqual(bytes);
  expect(
    await fs.readFile(path.join(root, "transcription/tasks.json"))
  ).toEqual(bytes);
  await api.call("transcription.hide", { ids: [task.id] });
  await owner.shutdown();
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  api = new TranscriptionRuntime(owner, host);
  expect((await api.call("transcription.list", {})).tasks).toEqual([]);
  expect(execute).not.toHaveBeenCalled();
});
it("keeps malformed legacy source untouched and refuses partial migration", async () => {
  const bytes = Buffer.from('{"list":[{"id":"old"}]}');
  await fs.writeFile(path.join(root, "transcription/tasks.json"), bytes);
  const host = ports();
  owner = new ChatTranscriptionTasks(
    root,
    { execute: async (input) => result(input) },
    host
  );
  const api = new TranscriptionRuntime(owner, host);
  await expect(api.call("transcription.list", {})).rejects.toThrow(
    "旧转写任务记录无效"
  );
  expect(
    await fs.readFile(path.join(root, "transcription/tasks.json"))
  ).toEqual(bytes);
});

it("waits for an already publishing result before acknowledging public cancellation", async () => {
  const publishing = gate(),
    release = gate(),
    host = ports();
  host.publishTranscriptionResult.mockImplementationOnce(async () => {
    publishing.resolve();
    await release.promise;
    return asset("asset");
  });
  owner = new ChatTranscriptionTasks(
    root,
    {
      execute: async (input) => {
        const reference = {
          assetId: input.assetId,
          path: result(input).task.resultPath!,
          updatedAt: new Date().toISOString(),
          provider: "fixture",
        };
        await input.beforePublish!(reference);
        await host.publishTranscriptionResult();
        return result(input);
      },
    },
    host
  );
  const api = new TranscriptionRuntime(owner, host);
  const task = await api.call("transcription.submit", {
    operationId: "publishing",
    assetId: "asset",
  });
  await publishing.promise;
  let acknowledged = false;
  const cancellation = api
    .call("transcription.cancel", { id: task.id })
    .then((value) => {
      acknowledged = true;
      return value;
    });
  await new Promise((done) => setTimeout(done, 20));
  expect(acknowledged).toBe(false);
  release.resolve();
  expect((await cancellation).status).toBe("completed");
});

it("honors accepted retry overrides using the same bounds as saved settings", async () => {
  await settings({ maxRetries: 2, timeout: 7200 });
  const host = ports(),
    execute = vi.fn(async () => {
      throw Error("failure");
    });
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  const api = new TranscriptionRuntime(owner, host);
  const task = await api.call("transcription.submit", {
    operationId: "override-retries",
    assetId: "asset",
    overrideConfig: { maxRetries: 0 },
  });
  expect((await owner.wait(task.id)).status).toBe("error");
  expect(execute).toHaveBeenCalledTimes(1);
});
