// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { DistillerySettingsRepository } from "./settings";
import { BackendServices } from "../services";
import type { DistillerySettingsSnapshot } from "../../shared/web-distillery/settings";
let root: string, repository: DistillerySettingsRepository;
const changed = vi.fn();
const command = (snapshot: DistillerySettingsSnapshot) => ({
  operationId: crypto.randomUUID(),
  expectedRevision: snapshot.revision,
  config: snapshot.config,
});
const file = () => path.join(root, "web-distillery/settings.json");
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-distillery-settings-"));
  changed.mockReset();
  repository = new DistillerySettingsRepository(root, changed);
});
afterEach(async () => {
  await repository.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});
it("loads legacy preferences without writing, backs up exact bytes and retains future fields on a private save", async () => {
  await fs.mkdir(path.dirname(file()));
  const raw =
    "\uFEFF" +
    JSON.stringify({
      defaultCleanMode: true,
      jina: { apiKey: "fixture-key", future: "retain" },
      future: { value: 1 },
    });
  await fs.writeFile(file(), raw);
  const before = await repository.read();
  expect(before.config).toMatchObject({
    defaultMode: "fast",
    defaultCleanMode: true,
    jina: { apiKey: "fixture-key", engine: "default" },
    network: { timeout: 15000 },
  });
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  const save = command(before);
  save.config.jina.apiKey = "fixture-next";
  const receipt = await repository.save(save);
  const stored = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(stored).toMatchObject({
    future: { value: 1 },
    jina: { apiKey: "fixture-next", future: "retain" },
  });
  const backups = path.join(root, "web-distillery/backups");
  const names = await fs.readdir(backups);
  expect(names).toHaveLength(1);
  expect(await fs.readFile(path.join(backups, names[0]), "utf8")).toBe(raw);
  expect(changed.mock.calls).toEqual([[]]);
  expect(JSON.stringify(receipt)).not.toContain("fixture");
  expect(JSON.stringify(stored.__distillerySettingsBackend)).not.toContain(
    "fixture"
  );
  if (process.platform !== "win32")
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
});
it("serializes competing editors and replays an accepted operation after newer commits and restart", async () => {
  const initial = await repository.read();
  const first = command(initial),
    second = { ...first, operationId: crypto.randomUUID() };
  const other = new DistillerySettingsRepository(root);
  try {
    const results = await Promise.allSettled([
      repository.save(first),
      other.save(second),
    ]);
    expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    expect(results.find((row) => row.status === "rejected")).toMatchObject({
      reason: { code: "DISTILLERY_SETTINGS_CONFLICT" },
    });
    const accepted = results[0].status === "fulfilled" ? first : second;
    const original = results.find(
      (row) => row.status === "fulfilled"
    )! as PromiseFulfilledResult<{ revision: string }>;
    const update = command(await repository.read());
    update.config.defaultCleanMode = true;
    await repository.save(update);
    await repository.shutdown();
    repository = new DistillerySettingsRepository(root, changed);
    expect(await repository.save(accepted)).toEqual(original.value);
    expect((await repository.read()).config.defaultCleanMode).toBe(true);
    await expect(
      repository.save({
        ...accepted,
        config: { ...accepted.config, lastUrl: "https://example.test" },
      })
    ).rejects.toMatchObject({ code: "DISTILLERY_SETTINGS_OPERATION_CONFLICT" });
    await expect(
      repository.save({ ...first, operationId: crypto.randomUUID() })
    ).rejects.toMatchObject({ code: "DISTILLERY_SETTINGS_CONFLICT" });
  } finally {
    await other.shutdown();
  }
});
it("rejects malformed and oversized documents without replacing the original or accepting invalid saves", async () => {
  await fs.mkdir(path.dirname(file()));
  for (const raw of [
    '{"jina":{"apiKey":123}}',
    '{"defaultMode":"missing"}',
    '{"__distillerySettingsBackend":{"version":2}}',
    '{"defaultFormat":"csv"}',
    "{broken",
    '"' + "x".repeat(1024 * 1024) + '"',
  ]) {
    await fs.writeFile(file(), raw);
    await expect(repository.read()).rejects.toMatchObject({
      code: "DISTILLERY_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe(raw);
  }
  await fs.rm(file());
  const save = command(await repository.read());
  await expect(
    repository.save({
      ...save,
      config: {
        ...save.config,
        network: { ...save.config.network, timeout: 0 },
      },
    })
  ).rejects.toMatchObject({ code: "DISTILLERY_SETTINGS_INVALID" });
  await expect(fs.stat(file())).rejects.toMatchObject({ code: "ENOENT" });
});
it("keeps the settings owner inside its application directory and closes admission after shutdown", async () => {
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(root, "web-distillery"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(repository.read()).rejects.toThrow("重定向链接");
  await expect(
    repository.save(
      command({
        config: (
          await import("../../shared/web-distillery/settings")
        ).createDefaultWebDistilleryConfig(),
        revision: "0".repeat(64),
      })
    )
  ).rejects.toThrow("重定向链接");
  expect(await fs.readdir(outside)).toEqual([]);
  await repository.shutdown();
  await expect(repository.read()).rejects.toMatchObject({
    code: "DISTILLERY_SETTINGS_STOPPED",
  });
});
it("exposes saved snapshots through private settings RPC without creating tool tasks or accepting query payloads", async () => {
  const backend = new BackendServices({ root });
  try {
    const initial = (await backend.call(
      "distillerySettings.read",
      null
    )) as DistillerySettingsSnapshot;
    const save = command(initial);
    save.config.deepseek.profileId = "fixture-profile";
    expect(await backend.call("distillerySettings.save", save)).toMatchObject({
      revision: expect.any(String),
    });
    expect((await repository.read()).config.deepseek.profileId).toBe(
      "fixture-profile"
    );
    await expect(
      backend.call("distillerySettings.read", { apiKey: "fixture-private" })
    ).rejects.toMatchObject({ code: "DISTILLERY_SETTINGS_INVALID" });
    expect(await backend.call("tools.listTasks", null)).toEqual([]);
  } finally {
    await backend.shutdown();
  }
});

it("drains an accepted save before capture and queues competing-owner reads until the archive releases", async () => {
  const input = command(await repository.read());
  input.config.defaultCleanMode = true;
  const rename = fs.rename.bind(fs);
  let written!: () => void,
    continueWrite!: () => void,
    captured!: () => void,
    release!: () => void;
  const writing = new Promise<void>((done) => {
    written = done;
  });
  const writeGate = new Promise<void>((done) => {
    continueWrite = done;
  });
  const ready = new Promise<void>((done) => {
    captured = done;
  });
  const archiveGate = new Promise<void>((done) => {
    release = done;
  });
  vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    written();
    await writeGate;
    return rename(from, to);
  });
  const save = repository.save(input);
  await writing;
  let entered = false;
  const capture = repository.archiveScope(async () => {
    entered = true;
    captured();
    expect(JSON.parse(await fs.readFile(file(), "utf8")).defaultCleanMode).toBe(
      true
    );
    await archiveGate;
  }, false);
  const other = new DistillerySettingsRepository(root);
  try {
    await new Promise((done) => setTimeout(done, 30));
    expect(entered).toBe(false);
    continueWrite();
    await save;
    await ready;
    let read = false;
    const pendingRead = other.read().then((value) => {
      read = true;
      return value;
    });
    await new Promise((done) => setTimeout(done, 30));
    expect(read).toBe(false);
    release();
    await capture;
    expect((await pendingRead).config.defaultCleanMode).toBe(true);
  } finally {
    continueWrite();
    release();
    await capture;
    await other.shutdown();
  }
});
