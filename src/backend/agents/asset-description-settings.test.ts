// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { AssetDescriptionSettingsRepository } from "./asset-description-settings";
let root: string, repository: AssetDescriptionSettingsRepository;
const changed = vi.fn();
const file = () => path.join(root, "agent-manager/asset-description.json");
const command = async (prompt: string) => ({
  ...(await repository.read()),
  operationId: crypto.randomUUID(),
  config: { prompt },
});
const save = async (prompt: string) => {
  const input = await command(prompt);
  return repository.save({
    operationId: input.operationId,
    expectedRevision: input.revision,
    config: input.config,
  });
};
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-description-settings-"));
  changed.mockReset();
  repository = new AssetDescriptionSettingsRepository(root, changed);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.shutdown();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-description-settings-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
it("retains unknown fields and exact legacy bytes while versioning only accepted saves", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  const raw = '\uFEFF{ "prompt":"旧提示", "future":{"keep":true} }\r\n';
  await fs.writeFile(file(), raw);
  const base = await repository.read();
  await save("新提示");
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toMatchObject({
    prompt: "新提示",
    future: { keep: true },
  });
  const backups = await fs.readdir(path.join(root, "agent-manager/backups"));
  expect(backups).toHaveLength(1);
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/backups", backups[0]),
      "utf8"
    )
  ).toBe(raw);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(base.config.prompt).toBe("旧提示");
});
it("rejects stale drafts and replays original saves after restart without overwriting newer settings", async () => {
  const base = await repository.read(),
    first = {
      operationId: crypto.randomUUID(),
      expectedRevision: base.revision,
      config: { prompt: "first" },
    };
  const receipt = await repository.save(first);
  await expect(
    repository.save({
      ...first,
      operationId: crypto.randomUUID(),
      config: { prompt: "stale" },
    })
  ).rejects.toMatchObject({ code: "ASSET_DESCRIPTION_SETTINGS_CONFLICT" });
  await save("newer");
  await repository.shutdown();
  repository = new AssetDescriptionSettingsRepository(root);
  expect(await repository.save(first)).toEqual(receipt);
  expect((await repository.read()).config.prompt).toBe("newer");
  await expect(
    repository.save({ ...first, config: { prompt: "collision" } })
  ).rejects.toMatchObject({
    code: "ASSET_DESCRIPTION_SETTINGS_OPERATION_CONFLICT",
  });
});
it("preserves corrupt source and rejects incomplete or invalid prompt saves", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  for (const raw of [
    "{bad",
    '{"prompt":false}',
    '{"__assetDescriptionSettingsBackend":{"version":2}}',
  ]) {
    await fs.writeFile(file(), raw);
    await expect(repository.read()).rejects.toMatchObject({
      code: "ASSET_DESCRIPTION_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe(raw);
  }
  await fs.writeFile(file(), "{}");
  const base = await repository.read();
  for (const config of [
    { prompt: "" },
    { prompt: "x".repeat(4001) },
    { prompt: "good", future: true },
    {},
  ])
    await expect(
      repository.save({
        operationId: crypto.randomUUID(),
        expectedRevision: base.revision,
        config,
      })
    ).rejects.toMatchObject({ code: "ASSET_DESCRIPTION_SETTINGS_INVALID" });
  expect(await fs.readFile(file(), "utf8")).toBe("{}");
});
it("keeps the original save retryable on disk failure or lost invalidation delivery", async () => {
  const base = await repository.read(),
    input = {
      operationId: crypto.randomUUID(),
      expectedRevision: base.revision,
      config: { prompt: "保存" },
    };
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === file()) throw Error("disk full");
    return rename(from, to);
  });
  await expect(repository.save(input)).rejects.toThrow("disk full");
  expect(await repository.read()).toEqual(base);
  vi.restoreAllMocks();
  changed.mockImplementation(() => {
    throw Error("lost notification");
  });
  const receipt = await repository.save(input);
  expect(await repository.save(input)).toEqual(receipt);
});
