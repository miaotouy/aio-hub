// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ApprovalSettingsRepository } from "./approval-settings";
import { BackendServices } from "../services";
import type {
  ApprovalSettingsSnapshot,
  ApprovalSettingsSave,
} from "../../shared/runtime/approval-settings";
let root: string, repository: ApprovalSettingsRepository;
const changed = vi.fn();
const file = () => path.join(root, "decision-arbiter/channel.json");
const command = (
  snapshot: ApprovalSettingsSnapshot,
  patch = {}
): ApprovalSettingsSave => ({
  operationId: crypto.randomUUID(),
  expectedRevision: snapshot.revision,
  config: { ...snapshot.config, ...patch },
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-approval-settings-"));
  changed.mockReset();
  repository = new ApprovalSettingsRepository(root, changed);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-approval-settings-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
// Protect accepted snapshots, conflict handling and exact legacy preservation across implementations.
it("preserves unknown legacy fields while returning detached public snapshots", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  const raw =
    '\uFEFF{ "engine":"llm", "model":"old", "future": {"keep":true} }\r\n';
  await fs.writeFile(file(), raw);
  const initial = await repository.read(),
    input = command(initial, {
      model: "saved",
      maxConcurrency: 12,
      llmInstructions: "先检查工作目录",
    });
  await repository.save(input);
  expect(initial.config.maxConcurrency).toBe(3);
  initial.config.model = "local";
  input.config.model = "local";
  expect((await repository.read()).config.model).toBe("saved");
  expect((await repository.read()).config).not.toHaveProperty("future");
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toMatchObject({
    future: { keep: true },
    llmInstructions: "先检查工作目录",
    maxConcurrency: 12,
  });
  expect(changed).toHaveBeenCalledTimes(1);
  await repository.shutdown();
  repository = new ApprovalSettingsRepository(root);
  expect((await repository.read()).config.maxConcurrency).toBe(12);
});
it("serializes competing owners, deduplicates live retries and restores a content revision when values return", async () => {
  const base = await repository.read(),
    first = command(base, { model: "first" }),
    second = command(base, { model: "second" }),
    other = new ApprovalSettingsRepository(root);
  try {
    const results = await Promise.allSettled([
      repository.save(first),
      other.save(second),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({
      code: "APPROVAL_SETTINGS_CONFLICT",
    });
    const next = command(await other.read(), { model: "newer" });
    await other.save(next);
    expect(await repository.save(first)).toEqual(
      (results[0] as PromiseFulfilledResult<unknown>).value
    );
    expect((await repository.read()).config.model).toBe("newer");
    await expect(
      repository.save({
        ...first,
        config: { ...first.config, model: "collision" },
      })
    ).rejects.toMatchObject({ code: "APPROVAL_SETTINGS_OPERATION_CONFLICT" });
    await repository.shutdown();
    repository = new ApprovalSettingsRepository(root);
    await expect(repository.save(first)).rejects.toMatchObject({
      code: "APPROVAL_SETTINGS_CONFLICT",
    });
    await repository.save(command(await repository.read(), base.config));
    expect((await repository.read()).revision).toBe(base.revision);
    expect(await repository.save(command(base))).toEqual({
      revision: base.revision,
    });
  } finally {
    await other.shutdown();
  }
});
it("keeps the accepted file unchanged on write failure and accepts an original retry despite notification loss", async () => {
  const initial = await repository.read(),
    input = command(initial, { model: "saved" }),
    rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === file()) throw Error("disk full");
    return rename(from, to);
  });
  await expect(repository.save(input)).rejects.toThrow("disk full");
  expect(await repository.read()).toEqual(initial);
  expect(changed).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  changed.mockImplementation(() => {
    throw Error("notification lost");
  });
  const receipt = await repository.save(input);
  expect(await repository.save(input)).toEqual(receipt);
  expect((await repository.read()).config.model).toBe("saved");
});
it("preserves corrupt source and invalid commands without silently replacing their contents", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  for (const source of [
    Buffer.from("{bad"),
    Buffer.from([0xff]),
    Buffer.from('{"timeoutMs":false}'),
  ]) {
    await fs.writeFile(file(), source);
    await expect(repository.read()).rejects.toMatchObject({
      code: "APPROVAL_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file())).toEqual(source);
  }
  await fs.writeFile(file(), "{}");
  const base = await repository.read();
  for (const patch of [
    { engine: "other" },
    { timeoutMs: 0 },
    { maxRetries: 11 },
    { maxConcurrency: 0 },
    { maxConcurrency: 1.5 },
    { maxConcurrency: Number.MAX_SAFE_INTEGER + 1 },
    { profileId: "" },
    { llmInstructions: null },
    { future: true },
  ]) {
    await expect(repository.save(command(base, patch))).rejects.toMatchObject({
      code: "APPROVAL_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe("{}");
  }
});
it("blocks reads during archive restore, validates restored settings and announces the final snapshot", async () => {
  await repository.save(command(await repository.read()));
  changed.mockClear();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((done) => (release = done)),
    ready = new Promise<void>((done) => (entered = done));
  const restoring = repository.archiveScope(async () => {
    await fs.writeFile(
      file(),
      JSON.stringify({ engine: "llm", model: "restored" })
    );
    entered();
    await gate;
    await repository.validateArchive(["decision-arbiter/channel.json"]);
  }, true);
  await ready;
  let read = false;
  const reading = repository.read().then((value) => {
    read = true;
    return value;
  });
  await new Promise((done) => setTimeout(done, 20));
  const premature = read;
  release();
  await restoring;
  expect(premature).toBe(false);
  expect((await reading).config.model).toBe("restored");
  expect(changed).toHaveBeenCalledTimes(1);
  // A corrupt source can be repaired while the archive owner holds admission.
  await fs.writeFile(file(), "broken");
  await repository.archiveScope(async () => {
    await fs.writeFile(file(), "{}");
    await repository.validateArchive();
  }, true);
  expect((await repository.read()).config.engine).toBe("jev");
});
it("serves validated settings through backend RPC and drains its owner on shutdown", async () => {
  const backend = new BackendServices({ root });
  try {
    const base = (await backend.call(
      "approvalSettings.read",
      null
    )) as ApprovalSettingsSnapshot;
    const input = command(base, {
      engine: "llm",
      model: "review-model",
      profileId: "review-channel",
    });
    await backend.call("approvalSettings.save", input);
    input.config.model = "draft";
    expect(await backend.call("approvalSettings.read", null)).toMatchObject({
      config: { model: "review-model" },
    });
    await expect(
      backend.call("approvalSettings.read", {})
    ).rejects.toMatchObject({ code: "APPROVAL_SETTINGS_INVALID" });
  } finally {
    await backend.shutdown();
  }
  await expect(backend.approvalSettings.read()).rejects.toMatchObject({
    code: "APPROVAL_SETTINGS_STOPPED",
  });
});
