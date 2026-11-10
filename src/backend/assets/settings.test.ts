// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import {
  AssetManagerSettingsRepository,
  readDocumentConversionSettings,
} from "./settings";
import type { AssetSettingsSnapshot } from "../../shared/runtime/asset-manager-settings";
let root: string, repository: AssetManagerSettingsRepository;
const owners: AssetManagerSettingsRepository[] = [];
const changed = vi.fn();
const file = () => path.join(root, "asset-manager/config.json");
const owner = () => {
  const r = new AssetManagerSettingsRepository(root, changed);
  owners.push(r);
  return r;
};
const command = <T>(
  base: AssetSettingsSnapshot<T>,
  patch: Partial<T> = {}
) => ({
  operationId: randomUUID(),
  expectedRevision: base.revision,
  config: { ...base.config, ...patch },
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-asset-settings-"));
  changed.mockReset();
  repository = owner();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(owners.splice(0).map((r) => r.shutdown()));
  await fs.rm(root, { recursive: true, force: true });
});
it("preserves exact legacy bytes and unknown fields while view and conversion saves merge independently", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  const bytes = Buffer.from(
    "\ufeff" +
      JSON.stringify({
        viewMode: "list",
        unknownRoot: { future: true },
        documentConversion: {
          preferredProvider: "libreoffice",
          timeoutSeconds: 30,
          unknownProvider: { future: true },
        },
      })
  );
  await fs.writeFile(file(), bytes);
  const view = await repository.read("view"),
    conversion = await repository.read("conversion");
  expect(view.config.viewMode).toBe("list");
  expect(conversion.config.preferredProvider).toBe("libreOffice");
  const viewCommand = command(view, { searchQuery: "saved query" }),
    conversionCommand = command(conversion, { timeoutSeconds: 240 });
  await repository.save("view", viewCommand);
  await repository.save("conversion", conversionCommand);
  expect((await repository.read("view")).config.searchQuery).toBe(
    "saved query"
  );
  expect((await readDocumentConversionSettings(root))?.timeoutSeconds).toBe(
    240
  );
  const persisted = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(persisted.unknownRoot).toEqual({ future: true });
  expect(persisted.documentConversion.unknownProvider).toEqual({
    future: true,
  });
  const backup = path.join(
    root,
    "asset-manager/backups/config-" +
      createHash("sha256").update(bytes).digest("hex") +
      ".json"
  );
  expect(await fs.readFile(backup)).toEqual(bytes);
  expect((await repository.read("conversion")).config).not.toHaveProperty(
    "unknownProvider"
  );
});
it("keeps conversion opt-in independent from automatically saved view preferences", async () => {
  expect(await readDocumentConversionSettings(root)).toBeUndefined();
  await repository.save(
    "view",
    command(await repository.read("view"), { viewMode: "list" })
  );
  expect(await readDocumentConversionSettings(root)).toBeUndefined();
  await repository.save(
    "conversion",
    command(await repository.read("conversion"))
  );
  expect(
    (await readDocumentConversionSettings(root))?.autoConvertLegacyDoc
  ).toBe(true);
});
it("rejects stale same-domain edits, retains original retry receipts after restart and advances generations on an ABA change", async () => {
  const other = owner(),
    base = await repository.read("conversion"),
    first = command(base, { timeoutSeconds: 300 });
  const outcomes = await Promise.allSettled([
    repository.save("conversion", first),
    other.save("conversion", command(base, { timeoutSeconds: 400 })),
  ]);
  expect(outcomes[0].status).toBe("fulfilled");
  expect((outcomes[1] as PromiseRejectedResult).reason).toMatchObject({
    code: "ASSET_SETTINGS_CONFLICT",
  });
  await other.save(
    "conversion",
    command(await other.read("conversion"), base.config)
  );
  await repository.shutdown();
  repository = owner();
  expect(await repository.save("conversion", first)).toEqual(
    (outcomes[0] as PromiseFulfilledResult<unknown>).value
  );
  await expect(
    repository.save("conversion", command(base))
  ).rejects.toMatchObject({ code: "ASSET_SETTINGS_CONFLICT" });
  await expect(
    repository.save("conversion", {
      ...first,
      config: { ...first.config, timeoutSeconds: 500 },
    })
  ).rejects.toMatchObject({ code: "ASSET_SETTINGS_OPERATION_CONFLICT" });
  const view = command(await repository.read("view"));
  view.operationId = first.operationId;
  await expect(repository.save("view", view)).rejects.toMatchObject({
    code: "ASSET_SETTINGS_OPERATION_CONFLICT",
  });
  expect((await repository.read("conversion")).config.timeoutSeconds).toBe(
    base.config.timeoutSeconds
  );
});
it("leaves accepted data intact on publish failure and retries an uncertain commit without changing identity", async () => {
  const base = await repository.read("conversion"),
    input = command(base, { timeoutSeconds: 200 }),
    rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === file()) throw Error("disk full");
    return rename(from, to);
  });
  await expect(repository.save("conversion", input)).rejects.toThrow(
    "disk full"
  );
  expect(await repository.read("conversion")).toEqual(base);
  expect(changed).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  changed.mockImplementation(() => {
    throw Error("notification lost");
  });
  const receipt = await repository.save("conversion", input);
  expect(await repository.save("conversion", input)).toEqual(receipt);
  expect((await repository.read("conversion")).config.timeoutSeconds).toBe(200);
});
it("preserves corrupt input and rejects undeclared or invalid saved settings before writing", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  for (const bytes of [
    Buffer.from("{bad"),
    Buffer.from([255]),
    Buffer.from('{"documentConversion":null}'),
    Buffer.from('{"viewMode":"invalid"}'),
    Buffer.from('{"documentConversion":{"autoConvertLegacyDoc":"yes"}}'),
    Buffer.from('{"__assetManagerSettingsBackend":{"version":2}}'),
  ]) {
    await fs.writeFile(file(), bytes);
    await expect(repository.validateArchive()).rejects.toMatchObject({
      code: "ASSET_SETTINGS_INVALID",
    });
    expect(await fs.readFile(file())).toEqual(bytes);
  }
  await fs.writeFile(file(), "{}");
  const base = await repository.read("conversion");
  for (const patch of [
    { timeoutSeconds: 0 },
    { libreOfficePath: "bad\0path" },
    { preferredProvider: "other" },
    { future: true },
  ]) {
    await expect(
      repository.save("conversion", {
        ...command(base),
        config: { ...base.config, ...patch },
      })
    ).rejects.toMatchObject({ code: "ASSET_SETTINGS_INVALID" });
    expect(await fs.readFile(file(), "utf8")).toBe("{}");
  }
});
it("blocks domain and execution reads during restoration and validates both restored sections", async () => {
  await repository.save(
    "conversion",
    command(await repository.read("conversion"))
  );
  changed.mockClear();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (entered = r));
  const restoring = repository.archiveScope(async () => {
    await fs.writeFile(
      file(),
      JSON.stringify({
        viewMode: "list",
        documentConversion: { timeoutSeconds: 500 },
      })
    );
    entered();
    await gate;
    await repository.validateArchive(["asset-manager/config.json"]);
  }, true);
  await ready;
  let completed = false;
  const reading = readDocumentConversionSettings(root).then((v) => {
    completed = true;
    return v;
  });
  await new Promise((r) => setTimeout(r, 20));
  const premature = completed;
  release();
  await restoring;
  expect(premature).toBe(false);
  expect((await reading)?.timeoutSeconds).toBe(500);
  expect((await repository.read("view")).config.viewMode).toBe("list");
  expect(changed).toHaveBeenCalledTimes(1);
  await repository.shutdown();
  await expect(repository.read("view")).rejects.toMatchObject({
    code: "ASSET_SETTINGS_STOPPED",
  });
});
