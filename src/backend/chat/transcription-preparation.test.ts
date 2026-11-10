// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ChatTranscriptionTasks } from "./transcription-tasks";
import { ChatTranscriptionPreparation } from "./transcription-preparation";
import { DEFAULT_SETTINGS } from "../../tools/llm-chat/config/defaultSettings";
import type {
  ExecuteOptions,
  ChatTranscriptionRuntime,
} from "./transcription-runtime";
import type { Asset } from "../../types/asset-management";
import type { TranscriptionPublication } from "../../background-runtime/host/transcription-result";
import type { ChatTranscriptionPreparationOptions } from "./transcription-preparation";
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let root: string,
  tasks: ChatTranscriptionTasks,
  preparation: ChatTranscriptionPreparation;
let records: Map<string, Asset>,
  execute: ReturnType<
    typeof vi.fn<
      (
        options: ExecuteOptions
      ) => Promise<Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>>
    >
  >,
  get: ReturnType<typeof vi.fn<(id: string) => Promise<Asset | null>>>;
const asset = (id: string) =>
  ({
    id,
    type: "audio",
    path: `audio/2026/${id}.wav`,
    name: `${id}.wav`,
    mimeType: "audio/wav",
    metadata: {},
  }) as Asset;
function options(
  ids: string[],
  extra: Partial<ChatTranscriptionPreparationOptions> = {}
): ChatTranscriptionPreparationOptions {
  return {
    operationId: crypto.randomUUID(),
    assets: ids.map((id) => asset(id)),
    modelId: "chat",
    profileId: "profile",
    settings: structuredClone(DEFAULT_SETTINGS),
    profiles: [
      { id: "profile", models: [{ id: "chat", capabilities: {} }] },
    ] as ChatTranscriptionPreparationOptions["profiles"],
    ...extra,
  };
}
async function complete(input: ExecuteOptions) {
  const reference = {
    assetId: input.assetId,
    path: `derived/audio/2026/${input.assetId}/transcription.md`,
    updatedAt: new Date().toISOString(),
    provider: input.overrideConfig?.modelIdentifier || "fixture",
  };
  await input.beforePublish?.(reference);
  const saved = records.get(input.assetId)!;
  saved.metadata = { derived: { transcription: reference } };
  return {
    asset: saved,
    result: { text: "recognized" },
    task: {
      id: input.execution!.id,
      status: "completed",
      resultPath: reference.path,
    },
  } as Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>;
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-transcription-prepare-"));
  records = new Map(
    ["one", "two", "three", "four"].map((id) => [id, asset(id)])
  );
  await fs.mkdir(path.join(root, "transcription"));
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({ maxRetries: 0, executionDelay: 0 })
  );
  execute = vi.fn(complete);
  get = vi.fn(async (id) => structuredClone(records.get(id) ?? null));
  const host = {
    getAssetById: get,
    publishTranscriptionResult: async (reference: TranscriptionPublication) => {
      const saved = records.get(reference.assetId)!;
      saved.metadata = { derived: { transcription: reference } };
      return saved;
    },
  };
  tasks = new ChatTranscriptionTasks(root, { execute }, host);
  preparation = new ChatTranscriptionPreparation(tasks, host);
});
afterEach(async () => {
  await tasks.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-transcription-prepare-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("respects the total off switch without looking up assets or accepting work", async () => {
  const input = options(["one"]);
  input.settings.transcription.enabled = false;
  expect(await preparation.ensure(input)).toEqual(
    new Map([["one", input.assets[0]]])
  );
  expect(get).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});
it("joins an existing task even for a native-capable model and shares concurrent preparation", async () => {
  const entered = gate(),
    release = gate();
  execute.mockImplementation(async (input) => {
    entered.resolve();
    await release.promise;
    return complete(input);
  });
  const initial = await tasks.admit({ operationId: "manual", assetId: "one" });
  await entered.promise;
  const input = options(["one"]);
  input.profiles[0].models[0].capabilities = { audio: true };
  let resolved = false;
  const first = preparation.ensure(input).then((result) => {
      resolved = true;
      return result;
    }),
    second = preparation.ensure({ ...input, operationId: "second" });
  await new Promise((done) => setTimeout(done, 20));
  expect(resolved).toBe(false);
  release.resolve();
  const results = await Promise.all([first, second]);
  expect(
    results[0].get("one")?.metadata?.derived?.transcription?.path
  ).toBeTruthy();
  expect(execute).toHaveBeenCalledTimes(1);
  expect((await tasks.get(initial.id))?.status).toBe("completed");
});
it("coalesces simultaneous new requests and preserves the accepted model/configuration", async () => {
  const input = options(["one"]);
  input.settings.transcription.audio.modelIdentifier = "audio:chosen";
  input.settings.transcription.customPrompt = "accepted prompt";
  await Promise.all([
    preparation.ensure(input),
    preparation.ensure({ ...input, operationId: "second" }),
  ]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0].overrideConfig).toMatchObject({
    modelIdentifier: "audio:chosen",
    customPrompt: "accepted prompt",
    audio: { modelIdentifier: "audio:chosen" },
  });
});
it("uses type, transcription, chat-default and bound-model fallbacks in order", async () => {
  for (const [id, level] of [
    ["one", 0],
    ["two", 1],
    ["three", 2],
    ["four", 3],
  ] as const) {
    const input = options([id]);
    input.settings.transcription.audio.modelIdentifier =
      level === 0 ? "audio:model" : "";
    input.settings.transcription.modelIdentifier =
      level <= 1 ? "transcription:model" : "";
    input.settings.modelPreferences.defaultModel =
      level <= 2 ? "default:model" : "";
    await preparation.ensure(input);
  }
  expect(
    execute.mock.calls.map(
      ([input]) => input.overrideConfig?.audio?.modelIdentifier
    )
  ).toEqual([
    "audio:model",
    "transcription:model",
    "default:model",
    "profile:chat",
  ]);
});
it("refreshes metadata and preserves manual retry policy for successful, failed and warning results", async () => {
  for (const [id, result] of [
    ["one", { error: "failed" }],
    ["two", { warning: "partial", path: "partial.md" }],
    ["three", { path: "saved.md" }],
  ] as const) {
    records.get(id)!.metadata = {
      derived: {
        transcription: { ...result, updatedAt: new Date().toISOString() },
      },
    };
  }
  const input = options(["one", "two", "three"], {
    forceAssetIds: new Set(["one", "two", "three"]),
  });
  const result = await preparation.ensure(input);
  expect(execute).not.toHaveBeenCalled();
  expect(result.get("one")?.metadata?.derived?.transcription?.error).toBe(
    "failed"
  );
  expect(result.get("two")?.metadata?.derived?.transcription?.warning).toBe(
    "partial"
  );
});
it("only forces supported media and leaves native-capable unforced attachments alone", async () => {
  const input = options(["one", "two"]);
  input.profiles[0].models[0].capabilities = { audio: true };
  input.forceAssetIds = new Set(["two", "three"]);
  const text = {
    ...asset("three"),
    type: "document",
    name: "notes.txt",
    mimeType: "text/plain",
  } as Asset;
  input.assets.push(text);
  records.set("three", text);
  await preparation.ensure(input);
  expect(execute.mock.calls.map(([input]) => input.assetId)).toEqual(["two"]);
});
it("cancels or times out observation while accepted work continues and remains joinable", async () => {
  const entered = gate(),
    release = gate();
  execute.mockImplementation(async (input) => {
    entered.resolve();
    await release.promise;
    input.signal!.throwIfAborted();
    return complete(input);
  });
  const controller = new AbortController(),
    input = options(["one"], { signal: controller.signal });
  const observing = preparation.ensure(input);
  const rejected = expect(observing).rejects.toMatchObject({
    name: "AbortError",
  });
  await entered.promise;
  controller.abort();
  await rejected;
  const timed = options(["one"]);
  timed.settings.transcription.timeout = 0.0301;
  await expect(preparation.ensure(timed)).rejects.toThrow("等待附件转写超时");
  const receipt = (await tasks.list())[0];
  expect(receipt).toMatchObject({ status: "processing", attempts: 1 });
  release.resolve();
  expect((await tasks.wait(receipt.id)).status).toBe("completed");
  expect(execute).toHaveBeenCalledTimes(1);
});
it("returns the published failure and avoids new recognition when history is prepared again", async () => {
  execute.mockImplementation(async () => {
    throw Error("recognition unavailable");
  });
  const input = options(["one"]);
  input.settings.transcription.maxRetries = 0;
  const first = await preparation.ensure(input);
  expect(first.get("one")?.metadata?.derived?.transcription?.error).toBe(
    "recognition unavailable"
  );
  await preparation.ensure(options(["one"]));
  expect(execute).toHaveBeenCalledTimes(1);
});
it("reports unavailable metadata instead of reconstructing context from stale attachments", async () => {
  get.mockRejectedValue(Error("catalog unavailable"));
  await expect(preparation.ensure(options(["one"]))).rejects.toThrow(
    "附件转写准备失败"
  );
  expect(execute).not.toHaveBeenCalled();
});
