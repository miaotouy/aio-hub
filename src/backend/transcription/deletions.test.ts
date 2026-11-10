// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AssetRuntime } from "../../background-runtime/assets/runtime";
import { ChatTranscriptionTasks } from "../chat/transcription-tasks";
import { TranscriptionRuntime } from "./runtime";
import { transcriptionResultPath } from "../../background-runtime/host/transcription-result";
import type {
  ChatTranscriptionRuntime,
  ExecuteOptions,
} from "../chat/transcription-runtime";
import type { Asset } from "../../types/asset-management";
let root: string,
  assets: AssetRuntime,
  owner: ChatTranscriptionTasks | undefined,
  asset: Asset;
const releases: (() => void)[] = [];
const ports = () => ({
  emit: vi.fn(),
  trashItem: vi.fn(),
  inspectMedia: async () => ({ metadata: {} }),
});
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  releases.push(resolve);
  return { promise, resolve };
}
const remove = (revision: string) => ({
  operationId: crypto.randomUUID(),
  assetId: asset.id,
  expectedRevision: revision,
});
const write = async (text: string) => {
  const results = assets.transcriptionResults();
  return results.save({
    ...remove((await results.read(asset.id)).revision),
    text,
  });
};
function runtime(
  execute: ChatTranscriptionRuntime["execute"] = async () => {
    throw Error("unused");
  }
) {
  const host = assets.contextCapabilities();
  owner = new ChatTranscriptionTasks(root, { execute }, host);
  return new TranscriptionRuntime(owner, host, assets.transcriptionResults());
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-result-delete-"));
  assets = new AssetRuntime(root, ports());
  asset = (await assets.run("import_asset_from_bytes", {
    bytes: [9, 8, 7],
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
  for (const release of releases.splice(0)) release();
  vi.restoreAllMocks();
  await owner?.shutdown();
  owner = undefined;
  await assets.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-result-delete-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("commits deletion before removing owned versions, preserves unrelated files, and replays across newer edits and restart", async () => {
  const first = await write("first"),
    second = await write("second"),
    directory = path.dirname(path.join(root, "assets", second.info!.path!));
  const related = (await assets.run("import_asset_from_bytes", {
    bytes: [1, 2, 3],
    originalName: "related.wav",
    options: { generateThumbnail: false },
  })) as Asset;
  await assets.run("update_asset_derived_data", {
    assetId: related.id,
    key: "generation",
    data: { path: first.info!.path!, updatedAt: new Date().toISOString() },
  });
  await fs.writeFile(path.join(directory, "notes.md"), "keep");
  await fs.writeFile(path.join(directory, "transcription.md"), "old generated");
  const api = runtime(),
    command = remove(second.revision),
    receipt = await api.call("transcription.result.delete", command);
  expect(receipt.text).toBeNull();
  expect(await assets.transcriptionResults().read(asset.id)).toEqual(receipt);
  expect((await fs.readdir(directory)).sort()).toEqual(
    ["notes.md", path.basename(first.info!.path!)].sort()
  );
  expect(
    await fs.readFile(path.join(root, "assets", first.info!.path!), "utf8")
  ).toBe("first");
  await expect(
    api.call("transcription.result.delete", remove(first.revision))
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_RESULT_CONFLICT" });
  const newer = await write("newer");
  expect(await api.call("transcription.result.delete", command)).toEqual(
    receipt
  );
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "newer"
  );
  await owner!.shutdown();
  owner = undefined;
  const reopened = runtime();
  expect(await reopened.call("transcription.result.delete", command)).toEqual(
    receipt
  );
  expect((await assets.transcriptionResults().read(asset.id)).revision).toBe(
    newer.revision
  );
  await expect(
    assets.run("remove_asset_derived_data", {
      assetId: asset.id,
      key: "transcription",
    })
  ).rejects.toThrow("转写结果入口");
  await expect(
    assets.run("update_asset_derived_data", {
      assetId: asset.id,
      key: "transcription",
      data: {},
    })
  ).rejects.toThrow("转写结果入口");
});
it("keeps the published body when the catalog commit fails and retries the accepted command", async () => {
  const original = await write("original"),
    api = runtime(),
    command = remove(original.revision),
    rename = fs.rename.bind(fs);
  const failure = vi
    .spyOn(fs, "rename")
    .mockImplementation(async (from, to) => {
      if (String(to).endsWith("assets.jsonl")) throw Error("disk full");
      return rename(from, to);
    });
  await expect(
    api.call("transcription.result.delete", command)
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_FAILED" });
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "original"
  );
  expect(
    await fs.readFile(path.join(root, "assets", original.info!.path!), "utf8")
  ).toBe("original");
  failure.mockRestore();
  await api.call("transcription.result.delete", command);
  expect((await assets.transcriptionResults().read(asset.id)).text).toBeNull();
});
it("blocks admission and editing until cancellation has drained, then preserves a later task during old receipt replay", async () => {
  const original = await write("original"),
    started = gate(),
    drain = gate();
  const api = runtime(async (input: ExecuteOptions) => {
    started.resolve();
    await drain.promise;
    if (input.signal!.aborted) throw Error("aborted");
    throw Error("fixture");
  });
  const task = await api.call("transcription.submit", {
    operationId: "before-delete",
    assetId: asset.id,
  });
  await started.promise;
  const command = remove(original.revision),
    deleting = api.call("transcription.result.delete", command);
  await vi.waitFor(async () =>
    expect(await owner!.journal.deletion(command.operationId)).toMatchObject({
      status: "pending",
    })
  );
  await expect(
    api.call("transcription.submit", {
      operationId: "during-delete",
      assetId: asset.id,
    })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_RESULT_DELETE_PENDING" });
  await expect(
    api.call("transcription.result.save", {
      ...remove(original.revision),
      text: "stale edit",
    })
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_RESULT_DELETE_PENDING" });
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "original"
  );
  drain.resolve();
  const receipt = await deleting;
  expect((await api.call("transcription.list", {})).tasks).toEqual([]);
  expect((await owner!.journal.get(task.id))?.status).toBe("cancelled");
  const next = await api.call("transcription.submit", {
    operationId: "after-delete",
    assetId: asset.id,
  });
  expect(await api.call("transcription.result.delete", command)).toEqual(
    receipt
  );
  expect((await owner!.journal.get(next.id))?.cancelRequested).toBeUndefined();
  await owner!.cancel(next.id);
});
it("waits for an admitted publication before clearing both its body and metadata", async () => {
  const original = await write("previous"),
    publishing = gate(),
    release = gate();
  const api = runtime(async (input) => {
    const relative = transcriptionResultPath(asset),
      reference = {
        assetId: asset.id,
        path: relative,
        updatedAt: new Date().toISOString(),
        provider: "fixture",
      };
    await fs.writeFile(path.join(root, "assets", relative), "late publication");
    await input.beforePublish!(reference);
    publishing.resolve();
    await release.promise;
    const published =
      await assets.contextCapabilities().publishTranscriptionResult!(reference);
    return {
      asset: published,
      result: { text: "late publication" },
      task: { resultPath: relative },
    } as Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>;
  });
  await api.call("transcription.submit", {
    operationId: "publishing",
    assetId: asset.id,
  });
  await publishing.promise;
  const command = remove(original.revision),
    deleting = api.call("transcription.result.delete", command);
  await vi.waitFor(async () =>
    expect(await owner!.journal.deletion(command.operationId)).toMatchObject({
      status: "pending",
    })
  );
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "previous"
  );
  release.resolve();
  await deleting;
  expect((await assets.transcriptionResults().read(asset.id)).text).toBeNull();
  await expect(
    fs.stat(path.join(root, "assets", transcriptionResultPath(asset)))
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect((await api.call("transcription.list", {})).tasks).toEqual([]);
});
it("recovers accepted cleanup after restart without deleting a newer result on reply-loss replay", async () => {
  const original = await write("original"),
    api = runtime(),
    command = remove(original.revision),
    rm = fs.rm.bind(fs);
  const failure = vi
    .spyOn(fs, "rm")
    .mockImplementation(async (filename, options) => {
      if (String(filename).endsWith(".md")) throw Error("locked");
      return rm(filename, options);
    });
  await expect(
    api.call("transcription.result.delete", command)
  ).rejects.toMatchObject({ code: "TRANSCRIPTION_FAILED" });
  expect((await assets.transcriptionResults().read(asset.id)).text).toBeNull();
  expect(
    await fs.readFile(path.join(root, "assets", original.info!.path!), "utf8")
  ).toBe("original");
  await owner!.shutdown();
  owner = undefined;
  failure.mockRestore();
  const restarted = runtime();
  await owner!.ready();
  await vi.waitFor(async () =>
    expect(await owner!.journal.deletion(command.operationId)).toMatchObject({
      status: "completed",
    })
  );
  await expect(
    fs.stat(path.join(root, "assets", original.info!.path!))
  ).rejects.toMatchObject({ code: "ENOENT" });
  const receipt = await restarted.call("transcription.result.delete", command);
  await write("newer");
  expect(await restarted.call("transcription.result.delete", command)).toEqual(
    receipt
  );
  expect((await assets.transcriptionResults().read(asset.id)).text).toBe(
    "newer"
  );
});

it("keeps an accepted deletion bound to its original asset root", async () => {
  const original = await write("original"),
    started = gate(),
    drain = gate(),
    api = runtime(async () => {
      started.resolve();
      await drain.promise;
      throw Error("stopped");
    });
  await api.call("transcription.submit", {
    operationId: "root-switch",
    assetId: asset.id,
  });
  await started.promise;
  const command = remove(original.revision),
    deleting = api.call("transcription.result.delete", command);
  const observed = deleting.then(
    (value) => ({ value }),
    (error) => ({ error })
  );
  await vi.waitFor(async () =>
    expect(await owner!.journal.deletion(command.operationId)).toMatchObject({
      status: "pending",
    })
  );
  const other = path.join(root, "other-assets");
  await fs.cp(path.join(root, "assets"), other, { recursive: true });
  await fs.mkdir(path.join(root, "app-settings"), { recursive: true });
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ customAssetPath: other })
  );
  drain.resolve();
  expect(await observed).toMatchObject({
    error: { code: "TRANSCRIPTION_RESULT_DELETE_SCOPE" },
  });
  expect(
    await fs.readFile(path.join(other, original.info!.path!), "utf8")
  ).toBe("original");
  await fs.writeFile(path.join(root, "app-settings/settings.json"), "{}");
  await api.call("transcription.result.delete", command);
  expect((await assets.transcriptionResults().read(asset.id)).text).toBeNull();
  expect(
    await fs.readFile(path.join(other, original.info!.path!), "utf8")
  ).toBe("original");
});
