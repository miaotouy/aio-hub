// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ChatTranscriptionTasks } from "./transcription-tasks";
import type {
  ChatTranscriptionRuntime,
  ExecuteOptions,
} from "./transcription-runtime";
import type { TranscriptionPublication } from "../../background-runtime/host/transcription-result";
import type { Asset } from "../../types/asset-management";
import { formatLlmErrorMessage } from "../../llm-apis/error-diagnostics";
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let root: string, owner: ChatTranscriptionTasks | undefined;
const config = {
  maxConcurrentTasks: 1,
  executionDelay: 0,
  maxRetries: 0,
  timeout: 120,
  customPrompt: "saved prompt",
};
const asset = (id: string): Asset =>
  ({
    id,
    type: "image",
    path: `images/2026/${id}.png`,
    name: `${id}.png`,
    mimeType: "image/png",
  }) as Asset;
const success = (input: ExecuteOptions) =>
  ({
    asset: asset(input.assetId),
    result: { text: "recognized" },
    task: {
      id: input.execution!.id,
      resultPath: `derived/images/2026/${input.assetId}/transcription.md`,
    },
  }) as Awaited<ReturnType<ChatTranscriptionRuntime["execute"]>>;
const host = () => ({
  getAssetById: vi.fn(async (id: string) => asset(id)),
  publishTranscriptionResult: vi.fn(
    async (_reference: TranscriptionPublication) => asset("asset")
  ),
});
async function saveConfig(extra: Record<string, unknown> = {}) {
  await fs.mkdir(path.join(root, "transcription"), { recursive: true });
  await fs.writeFile(
    path.join(root, "transcription/config.json"),
    JSON.stringify({ ...config, ...extra })
  );
}
async function until(condition: () => Promise<boolean>) {
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    if (await condition()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw Error("Timed out waiting for task state");
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-transcription-tasks-"));
  await saveConfig();
});
afterEach(async () => {
  await owner?.shutdown();
  owner = undefined;
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-transcription-tasks-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("persists one accepted operation, rejects conflicting reuse and cancels only observation", async () => {
  const started = gate(),
    finish = gate(),
    ports = host();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    started.resolve();
    await finish.promise;
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const receipt = await owner.admit({
    operationId: "operation",
    assetId: "asset",
  });
  await started.promise;
  await saveConfig({ customPrompt: "changed prompt" });
  expect(
    (await owner.admit({ operationId: "operation", assetId: "asset" })).id
  ).toBe(receipt.id);
  await expect(
    owner.admit({ operationId: "operation", assetId: "other" })
  ).rejects.toThrow("标识");
  await expect(
    owner.admit({ operationId: "other", assetId: "asset" })
  ).rejects.toThrow("已有转写任务");
  const controller = new AbortController(),
    waiting = owner.wait(receipt.id, controller.signal),
    rejected = expect(waiting).rejects.toThrow();
  controller.abort();
  await rejected;
  expect(execute.mock.calls[0][0].signal?.aborted).toBe(false);
  finish.resolve();
  expect((await owner.wait(receipt.id)).status).toBe("completed");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][0].execution?.config.customPrompt).toBe(
    "saved prompt"
  );
  await owner.shutdown();
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  expect((await owner.wait(receipt.id)).resultPath).toContain(
    "transcription.md"
  );
  expect(execute).toHaveBeenCalledTimes(1);
});
it("uses persisted retry attempts and waits for the final asset failure acknowledgement", async () => {
  await saveConfig({ maxRetries: 2 });
  const publishing = gate(),
    release = gate(),
    ports = host();
  ports.publishTranscriptionResult.mockImplementation(async () => {
    publishing.resolve();
    await release.promise;
    return asset("asset");
  });
  const execute = vi.fn(async (_input: ExecuteOptions) => {
    throw Error("recognition failed");
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const receipt = await owner.admit({ operationId: "retry", assetId: "asset" });
  const waiting = owner.wait(receipt.id);
  await publishing.promise;
  expect((await owner.get(receipt.id))?.status).toBe("publishingFailure");
  expect(
    execute.mock.calls.map((call) => call[0].execution?.retryCount)
  ).toEqual([0, 1, 2]);
  expect(
    new Set(execute.mock.calls.map((call) => call[0].execution?.id))
  ).toEqual(new Set([receipt.id]));
  let stopped = false;
  const closing = owner.shutdown().then(() => {
    stopped = true;
  });
  // Waiting is an observer; shutdown ends that observation before closing the accepted write.
  void waiting.catch(() => {});
  await new Promise((done) => setTimeout(done, 10));
  expect(stopped).toBe(false);
  release.resolve();
  await closing;
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  expect(await owner.wait(receipt.id)).toMatchObject({
    status: "error",
    attempts: 3,
    error: "recognition failed",
  });
});
it.each(["LLM_RESULT_TRUNCATED", "ECONNREFUSED"])(
  "publishes an actionable model failure to the asset and task (%s)",
  async (code) => {
    const error = Object.assign(new Error("request failed"), { code });
    const ports = host();
    const execute = vi.fn(async () => {
      throw error;
    });
    owner = new ChatTranscriptionTasks(root, { execute }, ports);
    const receipt = await owner.admit({
      operationId: "diagnostic",
      assetId: "asset",
    });
    const message = formatLlmErrorMessage(error);
    expect(await owner.wait(receipt.id)).toMatchObject({
      status: "error",
      error: message,
    });
    expect(ports.publishTranscriptionResult).toHaveBeenCalledWith(
      expect.objectContaining({ assetId: "asset", error: message })
    );
    expect(execute).toHaveBeenCalledTimes(1);
  }
);
it("replays a durable failed-status publication after restart without repeating recognition", async () => {
  const ports = host();
  ports.publishTranscriptionResult.mockRejectedValueOnce(Error("host offline"));
  const execute = vi.fn(async (_input: ExecuteOptions) => {
    throw Error("failed content");
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const receipt = await owner.admit({
    operationId: "failure",
    assetId: "asset",
  });
  await until(async () => !!(await owner!.get(receipt.id))?.publicationError);
  const pending = (await owner.get(receipt.id))!;
  await owner.shutdown();
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  expect((await owner.wait(receipt.id)).status).toBe("error");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(ports.publishTranscriptionResult).toHaveBeenCalledTimes(2);
  expect(ports.publishTranscriptionResult.mock.calls[1][0]).toMatchObject({
    assetId: "asset",
    error: "failed content",
    updatedAt: pending.failureUpdatedAt,
  });
});
it("persists cancellation before aborting and keeps the asset lease through actual cleanup", async () => {
  const entered = gate(),
    cleanup = gate(),
    ports = host();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    entered.resolve();
    await new Promise<void>((_, reject) =>
      input.signal!.addEventListener(
        "abort",
        () => reject(input.signal!.reason),
        { once: true }
      )
    ).finally(() => cleanup.promise);
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const receipt = await owner.admit({
    operationId: "cancel",
    assetId: "asset",
  });
  await entered.promise;
  let cancelled = false;
  const cancelling = owner.cancel(receipt.id).then((value) => {
    cancelled = true;
    return value;
  });
  await until(async () => !!(await owner!.get(receipt.id))?.cancelRequested);
  expect(cancelled).toBe(false);
  await expect(
    owner.admit({ operationId: "duplicate", assetId: "asset" })
  ).rejects.toThrow("已有转写任务");
  cleanup.resolve();
  expect((await cancelling).status).toBe("cancelled");
  expect(ports.publishTranscriptionResult).not.toHaveBeenCalled();
});
it("limits concurrency and preserves queued snapshots across shutdown while interrupting active work", async () => {
  const entered = gate(),
    ports = host();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    entered.resolve();
    await new Promise<void>((_, reject) =>
      input.signal!.addEventListener(
        "abort",
        () => reject(input.signal!.reason),
        { once: true }
      )
    );
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const one = await owner.admit({ operationId: "one", assetId: "one" });
  await entered.promise;
  const two = await owner.admit({ operationId: "two", assetId: "two" });
  expect(execute).toHaveBeenCalledTimes(1);
  await owner.shutdown();
  await saveConfig({ customPrompt: "new configuration" });
  execute.mockImplementation(async (input) => success(input));
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  expect((await owner.wait(one.id)).status).toBe("interrupted");
  expect((await owner.wait(two.id)).status).toBe("completed");
  expect(execute.mock.calls[1][0].execution?.config.customPrompt).toBe(
    "saved prompt"
  );
});
it("marks a crash-left processing record interrupted and never automatically repeats it", async () => {
  const ports = host(),
    entered = gate();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    entered.resolve();
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const receipt = await owner.admit({ operationId: "crash", assetId: "asset" });
  await owner.wait(receipt.id);
  await entered.promise;
  const row = (await owner.journal.get(receipt.id))!;
  await owner.journal.save({
    ...row,
    status: "processing",
    completedAt: undefined,
  });
  await owner.shutdown();
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  expect((await owner.wait(receipt.id)).status).toBe("interrupted");
  expect(execute).toHaveBeenCalledTimes(1);
});
it("applies the task timeout and the original one-retry repetition policy", async () => {
  const ports = host();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    await new Promise<void>((_, reject) =>
      input.signal!.addEventListener(
        "abort",
        () => reject(input.signal!.reason),
        { once: true }
      )
    );
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const timeout = await owner.admit({
    operationId: "timeout",
    assetId: "timeout",
    overrideConfig: { timeout: 0.0301 },
  });
  expect(await owner.wait(timeout.id)).toMatchObject({
    status: "error",
    attempts: 1,
    error:
      "转写请求超时，请在转写设置中增加请求超时时间，或减少单次处理内容后重试",
  });
  await owner.shutdown();
  await saveConfig({ maxRetries: 5 });
  execute.mockImplementation(async () => {
    throw Error("检测到复读");
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const repetition = await owner.admit({
    operationId: "repetition",
    assetId: "asset",
  });
  expect(await owner.wait(repetition.id)).toMatchObject({
    status: "error",
    attempts: 2,
  });
});
it("stops on a completion journal failure instead of retrying a successfully published model result", async () => {
  const execute = vi.fn(async (input: ExecuteOptions) => success(input)),
    ports = host();
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const save = owner.journal.save.bind(owner.journal);
  vi.spyOn(owner.journal, "save").mockImplementation(async (job) => {
    if (job.status === "completed") throw Error("disk full");
    return save(job);
  });
  const receipt = await owner.admit({
    operationId: "storage",
    assetId: "asset",
  });
  await expect(owner.wait(receipt.id)).rejects.toThrow("记录无法保存");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(ports.publishTranscriptionResult).not.toHaveBeenCalled();
});

it("spaces request starts while allowing the configured parallel work", async () => {
  await saveConfig({ maxConcurrentTasks: 2, executionDelay: 60 });
  const release = gate(),
    starts: number[] = [],
    ports = host();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    starts.push(Date.now());
    await release.promise;
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const receipts = [];
  for (const id of ["one", "two", "three"])
    receipts.push(await owner.admit({ operationId: id, assetId: id }));
  await until(async () => starts.length === 2);
  expect((await owner.get(receipts[2].id))?.status).toBe("queued");
  release.resolve();
  await Promise.all(receipts.map((receipt) => owner!.wait(receipt.id)));
  expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(50);
  expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(50);
});
it("stops before host publication if the successful result receipt cannot be persisted", async () => {
  const ports = host();
  const execute = vi.fn(async (input: ExecuteOptions) => {
    const reference = {
      assetId: input.assetId,
      path: success(input).task.resultPath!,
      updatedAt: new Date().toISOString(),
      provider: "fixture",
    };
    await input.beforePublish!(reference);
    await ports.publishTranscriptionResult(reference);
    return success(input);
  });
  owner = new ChatTranscriptionTasks(root, { execute }, ports);
  const save = owner.journal.save.bind(owner.journal);
  vi.spyOn(owner.journal, "save").mockImplementation(async (job) => {
    if (job.status === "publishingSuccess") throw Error("disk full");
    return save(job);
  });
  const receipt = await owner.admit({
    operationId: "success-receipt-failure",
    assetId: "asset",
  });
  await expect(owner.wait(receipt.id)).rejects.toThrow("记录无法保存");
  expect(execute).toHaveBeenCalledTimes(1);
  expect(ports.publishTranscriptionResult).not.toHaveBeenCalled();
});
