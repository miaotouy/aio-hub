// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VcpSettingsRepository } from "./settings";
import { readVcpDistributedConfig, VCP_SETTINGS_FILES } from "./config";
import { BackendServices } from "../services";
import type {
  VcpSettingsScope,
  VcpSettingsSnapshot,
} from "../../shared/vcp/settings";
let root: string, repository: VcpSettingsRepository;
const changed = vi.fn();
const file = (scope: VcpSettingsScope) =>
  path.join(root, VCP_SETTINGS_FILES[scope]);
function save<S extends VcpSettingsScope>(
  scope: S,
  before: VcpSettingsSnapshot<S>
) {
  return {
    scope,
    operationId: crypto.randomUUID(),
    expectedRevision: before.revision,
    config: before.config,
  };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-vcp-settings-"));
  changed.mockReset();
  repository = new VcpSettingsRepository(root, changed);
});
afterEach(async () => {
  await repository.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
it("loads legacy documents without writing and preserves private/unknown fields with an exact first-write backup", async () => {
  await fs.mkdir(path.dirname(file("connection")));
  const raw = JSON.stringify({
    wsUrl: "ws://fixture.invalid",
    vcpKey: "fixture-key",
    autoConnect: true,
    future: { kept: true },
  });
  await fs.writeFile(file("connection"), raw);
  const initial = await repository.read("connection");
  expect(initial.config).toMatchObject({
    wsUrl: "ws://fixture.invalid",
    vcpKey: "fixture-key",
    mode: "both",
  });
  expect(initial.config).not.toHaveProperty("autoConnect");
  expect(await fs.readFile(file("connection"), "utf8")).toBe(raw);
  const command = save("connection", initial);
  command.config = { ...command.config, vcpKey: "fixture-next" };
  await repository.save(command);
  const stored = JSON.parse(await fs.readFile(file("connection"), "utf8"));
  if (process.platform !== "win32")
    expect((await fs.stat(file("connection"))).mode & 0o777).toBe(0o600);
  expect(stored).toMatchObject({
    autoConnect: true,
    future: { kept: true },
    vcpKey: "fixture-next",
  });
  const backups = path.join(root, "vcp-connector/backups");
  const names = await fs.readdir(backups);
  expect(names).toHaveLength(1);
  expect(await fs.readFile(path.join(backups, names[0]), "utf8")).toBe(raw);
  await repository.save(
    save("connection", await repository.read("connection"))
  );
  expect(await fs.readdir(backups)).toEqual(names);
  // Credential values stay in domain files/replies, never in generic receipts or invalidation payloads.
  expect(JSON.stringify(stored.__vcpSettingsBackend)).not.toContain("fixture-");
  expect(changed.mock.calls).toEqual([[], []]);
});
it.each(["connection", "distributed"] as const)(
  "serializes competing %s editors and replays the original receipt after newer commits and restart",
  async (scope) => {
    const initial = await repository.read(scope),
      command = save(scope, initial);
    const other = new VcpSettingsRepository(root);
    try {
      const outcomes = await Promise.allSettled([
        repository.save(command),
        other.save({ ...command, operationId: crypto.randomUUID() }),
      ]);
      expect(outcomes.filter((v) => v.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.find((v) => v.status === "rejected")).toMatchObject({
        reason: { code: "VCP_SETTINGS_CONFLICT" },
      });
      const next = save(scope, await repository.read(scope));
      const receipt = await repository.save(next);
      await repository.save(save(scope, await repository.read(scope)));
      await repository.shutdown();
      repository = new VcpSettingsRepository(root, changed);
      expect(await repository.save(next)).toEqual(receipt);
      await expect(
        repository.save({ ...next, expectedRevision: initial.revision })
      ).rejects.toMatchObject({ code: "VCP_SETTINGS_OPERATION_CONFLICT" });
      expect((await repository.read(scope)).revision).not.toBe(
        receipt.revision
      );
    } finally {
      await other.shutdown();
    }
  }
);
it("keeps document revisions independent and makes accepted distributed permissions immediately authoritative for execution", async () => {
  const connection = await repository.read("connection"),
    distributed = await repository.read("distributed");
  await repository.save({
    ...save("distributed", distributed),
    config: {
      ...distributed.config,
      externalFileTransferEnabled: false,
      autoRegisterTools: false,
      exposedToolIds: ["fixture:run"],
    },
  });
  expect(await repository.read("connection")).toEqual(connection);
  expect(await readVcpDistributedConfig(root)).toMatchObject({
    externalFileTransferEnabled: false,
    autoRegisterTools: false,
    exposedToolIds: ["fixture:run"],
  });
  await repository.save({
    ...save("connection", connection),
    config: { ...connection.config, vcpKey: "fixture-key" },
  });
  expect(
    (await repository.read("distributed")).config.externalFileTransferEnabled
  ).toBe(false);
});
it("retains corrupt bytes and rejects incomplete projections, invalid encodings and redirected config directories", async () => {
  const initial = await repository.read("connection");
  for (const config of [
    { wsUrl: "ws://fixture.invalid" },
    { ...initial.config, maxHistory: 0 },
    { ...initial.config, notificationModes: { unknown: "center" } },
  ])
    await expect(
      repository.save({ ...save("connection", initial), config })
    ).rejects.toMatchObject({ code: "VCP_CONFIG_INVALID" });
  await fs.mkdir(path.dirname(file("connection")));
  for (const bytes of [
    Buffer.from("{broken fixture"),
    Buffer.from([0xff, 0xfe]),
  ]) {
    await fs.writeFile(file("connection"), bytes);
    await expect(repository.read("connection")).rejects.toMatchObject({
      code: "VCP_CONFIG_INVALID",
    });
    await expect(
      repository.save(save("connection", initial))
    ).rejects.toMatchObject({ code: "VCP_CONFIG_INVALID" });
    expect(await fs.readFile(file("connection"))).toEqual(bytes);
  }
  await fs.rm(file("connection"));
  await fs.rmdir(path.dirname(file("connection")));
  const redirected = path.join(root, "redirected");
  await fs.mkdir(redirected);
  await fs.symlink(
    redirected,
    path.dirname(file("connection")),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(repository.save(save("connection", initial))).rejects.toThrow(
    "重定向"
  );
  expect(await fs.readdir(redirected)).toEqual([]);
  await fs.unlink(path.dirname(file("connection")));
});
it("exposes direct settings RPC, drains accepted saves on shutdown and keeps credentials out of durable tool history", async () => {
  const service = new BackendServices(
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    changed
  );
  await service.call("tools.list", {});
  const initial = (await service.call("vcpSettings.read", {
    scope: "connection",
  })) as VcpSettingsSnapshot<"connection">;
  const command = {
    ...save("connection", initial),
    config: { ...initial.config, vcpKey: "fixture-private-key" },
  };
  const accepted = service.call("vcpSettings.save", command);
  await service.shutdown();
  await accepted;
  expect((await repository.read("connection")).config.vcpKey).toBe(
    "fixture-private-key"
  );
  expect(await service.tools.list()).toEqual([]);
  await expect(
    service.call("vcpSettings.read", { scope: "connection" })
  ).rejects.toMatchObject({ code: "VCP_SETTINGS_STOPPED" });
});
