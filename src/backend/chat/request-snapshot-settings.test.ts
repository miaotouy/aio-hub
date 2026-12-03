// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { RequestSnapshotSettingsRepository } from "./request-snapshot-settings";
let root: string, repository: RequestSnapshotSettingsRepository;
const changed = vi.fn();
const file = () => path.join(root, "llm-chat/request-snapshot-settings.json");
const config = (enabled = true, saveTextPreview = false) => ({
  enabled,
  saveTextPreview,
});
const command = async (value = config()) => ({
  operationId: crypto.randomUUID(),
  expectedRevision: (await repository.read()).revision,
  config: value,
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-snapshot-settings-"));
  changed.mockReset();
  repository = new RequestSnapshotSettingsRepository(root, changed);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-snapshot-settings-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("reads defaults without a settings write and preserves exact legacy bytes and unknown fields on first accepted edit", async () => {
  expect((await repository.read()).config).toEqual(config(true, true));
  await expect(fs.stat(file())).rejects.toMatchObject({ code: "ENOENT" });
  const raw =
    '\uFEFF{ "enabled":false, "saveTextPreview":false, "future":{"keep":true} }\r\n';
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(file(), raw);
  expect((await repository.read()).config).toEqual(config(true, true));
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  await repository.save(await command(config(true, true)));
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toMatchObject({
    ...config(true, true),
    future: { keep: true },
    version: "2.0.0",
  });
  expect(changed).toHaveBeenCalledOnce();
});
it.each([
  { enabled: false },
  { enabled: true, saveTextPreview: false, version: "1.0.0" },
  { enabled: false, saveTextPreview: false, version: "1.0.0" },
])(
  "enables capture for legacy opt-in settings %j and retains later choices across restarts",
  async (legacy) => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), JSON.stringify(legacy));
    expect((await repository.read()).config).toEqual(config(true, true));
    await repository.save(await command(config(false, false)));
    await repository.shutdown();
    repository = new RequestSnapshotSettingsRepository(root, changed);
    expect((await repository.read()).config).toEqual(config(false, false));
    await repository.save(await command(config(true, false)));
    expect((await repository.read()).config).toEqual(config(true, false));
  }
);
it("serializes concurrent editors and deduplicates live retries before reopening from saved content", async () => {
  const input = await command(config(false));
  const other = new RequestSnapshotSettingsRepository(root);
  try {
    const edits = await Promise.allSettled([
      repository.save(input),
      other.save({
        ...input,
        operationId: crypto.randomUUID(),
        config: config(true, false),
      }),
    ]);
    expect(edits[0].status).toBe("fulfilled");
    expect(edits[1]).toMatchObject({
      status: "rejected",
      reason: { code: "REQUEST_SNAPSHOT_SETTINGS_CONFLICT" },
    });
    const receipt = await repository.save(input);
    await repository.save(await command(config(true, false)));
    expect(await repository.save(input)).toEqual(receipt);
    await expect(
      repository.save({ ...input, config: config() })
    ).rejects.toMatchObject({
      code: "REQUEST_SNAPSHOT_SETTINGS_OPERATION_CONFLICT",
    });
    await repository.shutdown();
    repository = new RequestSnapshotSettingsRepository(root);
    await expect(repository.save(input)).rejects.toMatchObject({
      code: "REQUEST_SNAPSHOT_SETTINGS_CONFLICT",
    });
    expect((await repository.read()).config).toEqual(config(true, false));
  } finally {
    await other.shutdown();
  }
});
it("rejects incomplete or malformed writes and leaves damaged originals untouched", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  for (const raw of ["{bad", '{"enabled":"yes"}', '{"saveTextPreview":null}']) {
    await fs.writeFile(file(), raw);
    await expect(repository.read()).rejects.toMatchObject({
      code: "REQUEST_SNAPSHOT_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe(raw);
  }
  await fs.writeFile(file(), "{}");
  const input = await command();
  for (const value of [
    {},
    { enabled: true },
    { ...config(), extra: true },
    config(1 as unknown as boolean),
    { enabled: true, saveTextPreview: "yes" },
  ]) {
    await expect(
      repository.save({ ...input, config: value })
    ).rejects.toMatchObject({ code: "REQUEST_SNAPSHOT_SETTINGS_INVALID" });
  }
  expect(await fs.readFile(file(), "utf8")).toBe("{}");
});
it("keeps a failed disk write retryable and accepts a committed edit despite observer failure", async () => {
  const base = await repository.read(),
    input = await command(config(false));
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === file()) throw Error("disk full");
    return rename(from, to);
  });
  await expect(repository.save(input)).rejects.toThrow("disk full");
  expect(await repository.read()).toEqual(base);
  vi.restoreAllMocks();
  changed.mockImplementation(() => {
    throw Error("detached observer");
  });
  const receipt = await repository.save(input);
  expect(await repository.save(input)).toEqual(receipt);
  expect((await repository.read()).config).toEqual(config(false));
});
it("orders archive restore against edits, validates included files and invalidates stale editor revisions", async () => {
  await repository.save(await command());
  const old = await command(config(false));
  await repository.archiveScope(async () => {
    await fs.writeFile(file(), JSON.stringify(config(true, true)));
    await repository.validateArchive(["other.json"]);
    await repository.validateArchive([
      "llm-chat/request-snapshot-settings.json",
    ]);
  }, true);
  await expect(repository.save(old)).rejects.toMatchObject({
    code: "REQUEST_SNAPSHOT_SETTINGS_CONFLICT",
  });
  expect(changed).toHaveBeenCalledTimes(2);
  await repository.archiveScope(async () => {
    await fs.writeFile(file(), '{"enabled":0}');
    await expect(
      repository.validateArchive(["llm-chat/request-snapshot-settings.json"])
    ).rejects.toMatchObject({ code: "REQUEST_SNAPSHOT_SETTINGS_INVALID" });
  }, false);
});
it("honors canceled reads and refuses writes after shutdown", async () => {
  await expect(
    repository.read(AbortSignal.abort(Error("canceled")))
  ).rejects.toThrow("canceled");
  const input = await command();
  await repository.shutdown();
  await expect(repository.save(input)).rejects.toMatchObject({
    code: "REQUEST_SNAPSHOT_SETTINGS_STOPPED",
  });
});
