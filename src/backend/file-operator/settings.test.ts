// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { FileOperatorSettingsRepository } from "./settings";
import { ContextFilePolicyReader } from "../../background-runtime/host/context-file-policy";
import { BackendServices } from "../services";
import type { FileOperatorSettingsSave } from "../../shared/file-operator/settings";
let root: string;
let repository: FileOperatorSettingsRepository;
const filename = () => path.join(root, "aio-file-operator/config.json");
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-file-settings-"));
  repository = new FileOperatorSettingsRepository(root, async () => [
    path.join(root, "documents"),
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.close();
  await fs.rm(root, { recursive: true, force: true });
});
async function command(
  update: Record<string, unknown> = {}
): Promise<FileOperatorSettingsSave> {
  const state = await repository.read();
  return {
    operationId: crypto.randomUUID(),
    expectedRevision: state.revision,
    config: { ...state.config, ...update },
  };
}
it("backs up legacy bytes once, preserves unknown fields and atomically publishes settings, receipt and security audit for native readers", async () => {
  const original =
    '{"sandboxMode":"whitelist","allowedDirectories":[],"blackListRules":[],"customData":{"retained":true}}';
  await fs.mkdir(path.dirname(filename()), { recursive: true });
  await fs.writeFile(filename(), original);
  const state = await repository.read();
  expect(state.config.allowedDirectories).toEqual([
    path.join(root, "workspace"),
  ]);
  expect(await fs.readFile(filename(), "utf8")).toBe(original);
  const save = await command({
    blackListRules: [
      { id: "private", path: path.join(root, "private"), type: "block" },
    ],
    maxFileSize: 1234,
  });
  const receipt = await repository.save(save);
  const restored = new FileOperatorSettingsRepository(root);
  try {
    expect((await restored.read()).revision).toBe(receipt.revision);
    expect((await restored.read()).securityAudit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "新增安全规则",
          params: {
            path: path.join(root, "private"),
            before: "无规则",
            after: "禁止",
          },
        }),
      ])
    );
    expect(await restored.save(save)).toEqual(receipt);
  } finally {
    await restored.close();
  }
  const reader = new ContextFilePolicyReader(root, async () => []);
  expect(await reader.load()).toMatchObject({
    maxFileSize: 1234,
    blackListRules: [{ path: path.join(root, "private"), type: "block" }],
  });
  expect(JSON.parse(await fs.readFile(filename(), "utf8")).customData).toEqual({
    retained: true,
  });
  const backups = await fs.readdir(
    path.join(root, "aio-file-operator/backups")
  );
  expect(backups).toHaveLength(1);
  expect(
    await fs.readFile(
      path.join(root, "aio-file-operator/backups", backups[0]),
      "utf8"
    )
  ).toBe(original);
});
it("serializes competing windows, rejects stale revisions and rejects reusing an operation identity with different contents", async () => {
  const first = await command({ maxFileSize: 1000 });
  const second = {
    ...first,
    operationId: crypto.randomUUID(),
    config: { ...first.config, maxFileSize: 2000 },
  };
  const other = new FileOperatorSettingsRepository(root);
  try {
    const results = await Promise.allSettled([
      repository.save(first),
      other.save(second),
    ]);
    expect(
      results.filter((entry) => entry.status === "fulfilled")
    ).toHaveLength(1);
    expect(
      results.filter((entry) => entry.status === "rejected")
    ).toMatchObject([{ reason: { code: "FILE_SETTINGS_CONFLICT" } }]);
    const winner = results[0].status === "fulfilled" ? first : second;
    expect((await repository.read()).config.maxFileSize).toBe(
      winner.config.maxFileSize
    );
    await expect(
      repository.save({
        ...winner,
        config: { ...winner.config, maxFileSize: 9999 },
      })
    ).rejects.toMatchObject({ code: "FILE_SETTINGS_OPERATION_CONFLICT" });
  } finally {
    await other.close();
  }
});
it("preserves accepted settings on write failure and accepts an exact retry once, without duplicate successful audit rows", async () => {
  await repository.save(await command());
  const before = await fs.readFile(filename(), "utf8");
  const save = await command({ sandboxMode: "blacklist" });
  const rename = vi
    .spyOn(fs, "rename")
    .mockRejectedValueOnce(Error("disk full"));
  await expect(repository.save(save)).rejects.toThrow("disk full");
  expect(await fs.readFile(filename(), "utf8")).toBe(before);
  rename.mockRestore();
  await repository.save(save);
  await repository.save(save);
  expect(
    (await repository.read()).securityAudit.filter(
      (entry) => entry.method === "切换沙箱模式"
    )
  ).toHaveLength(1);
});
it("rejects malformed or redirected storage and invalid/incomplete save commands while preserving original files", async () => {
  await repository.save(await command());
  const before = await fs.readFile(filename(), "utf8");
  for (const update of [
    { sandboxMode: "invalid" },
    { allowedDirectories: ["relative"] },
    { enableAuditLog: "true" },
    { maxFileSize: -1 },
  ])
    await expect(repository.save(await command(update))).rejects.toThrow();
  const incomplete = await command();
  delete (incomplete.config as any).allowedDirectories;
  await expect(repository.save(incomplete)).rejects.toMatchObject({
    code: "FILE_SETTINGS_INVALID",
  });
  expect(await fs.readFile(filename(), "utf8")).toBe(before);
  await fs.writeFile(filename(), "{broken");
  await expect(repository.read()).rejects.toThrow();
  expect(await fs.readFile(filename(), "utf8")).toBe("{broken");
  await fs.rename(
    path.dirname(filename()),
    path.join(root, "original-settings")
  );
  const outside = path.join(root, "external-settings");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "config.json"), before);
  await fs.symlink(
    outside,
    path.dirname(filename()),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(repository.read()).rejects.toThrow("重定向");
  expect(await fs.readFile(path.join(outside, "config.json"), "utf8")).toBe(
    before
  );
});
it("guards security audit clearing against new events and preserves task-independent configuration", async () => {
  await repository.save(await command({ sandboxMode: "blacklist" }));
  const old = await repository.read();
  await repository.save(await command({ maxFileSize: 4000 }));
  await expect(
    repository.clearSecurityAudit({
      operationId: crypto.randomUUID(),
      expectedAuditRevision: old.auditRevision,
    })
  ).rejects.toMatchObject({ code: "FILE_AUDIT_CONFLICT" });
  const current = await repository.read();
  const clear = {
    operationId: crypto.randomUUID(),
    expectedAuditRevision: current.auditRevision,
  };
  await repository.clearSecurityAudit(clear);
  await repository.clearSecurityAudit(clear);
  const after = await repository.read();
  expect(after.securityAudit).toEqual([]);
  expect(after.config).toEqual(current.config);
  expect(after.revision).toBe(current.revision);
});
it("routes saved settings and system defaults through the production backend without exposing them as Agent methods", async () => {
  const services = new BackendServices(
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => [path.join(root, "system-documents")]
  );
  try {
    const snapshot = await services.fileSettings.read();
    expect(
      await services.call("fileOperator.defaultDirectories", null)
    ).toEqual([
      path.join(root, "system-documents"),
      path.join(root, "workspace"),
    ]);
    await services.call("fileOperator.saveSettings", {
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.revision,
      config: { ...snapshot.config, maxFileSize: 7000 },
    });
    expect(
      await services.call("fileOperator.readSettings", null)
    ).toMatchObject({ config: { maxFileSize: 7000 } });
    await services.initialize();
    await expect(
      services.tools.query("aio-file-operator", "saveSettings", {})
    ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  } finally {
    await services.shutdown();
  }
});
