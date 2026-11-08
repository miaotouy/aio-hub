// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SkillSettingsRepository } from "./settings";
import type { SkillSettingsSnapshot } from "../../shared/runtime/skill-settings";
let root: string, repository: SkillSettingsRepository;
const changed = vi.fn();
const file = () => path.join(root, "skill-manager/config.json");
const save = (
  snapshot: SkillSettingsSnapshot,
  enabled = !snapshot.config.enabled
) => ({
  operationId: crypto.randomUUID(),
  expectedRevision: snapshot.revision,
  config: { ...snapshot.config, enabled },
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-skill-settings-"));
  changed.mockReset();
  repository = new SkillSettingsRepository(root, changed);
});
afterEach(async () => {
  await repository.shutdown();
  vi.restoreAllMocks();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { force: true, recursive: true });
});
it("reads legacy defaults without rewriting, backs up once on save, and preserves environment and unavailable domain fields", async () => {
  await fs.mkdir(path.dirname(file()));
  const raw = JSON.stringify({
    enabled: false,
    runtimeSettings: { python: { command: "fixture-python" } },
    ejectedBuiltins: { demo: { version: "1", installedAt: "fixture-date" } },
    skillEnvVars: { demo: { FIXTURE_TOKEN: "fixture-only" } },
    externalScanPaths: [
      { id: "old" },
      { id: "allowed", path: "/fixture", enabled: true },
    ],
    future: { kept: true },
  });
  await fs.writeFile(file(), raw);
  const first = await repository.read();
  expect(first.config).toMatchObject({
    enabled: false,
    disabledBundleIds: [],
    runtimeSettings: {
      python: { command: "fixture-python" },
      javascript: { command: "" },
    },
    builtinInstallRecords: { demo: { version: "1" } },
    externalScanPaths: [{ id: "allowed" }],
  });
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  const accepted = await repository.save(save(first));
  expect(await repository.read()).toMatchObject({
    revision: accepted.revision,
    config: {
      enabled: true,
      skillEnvVars: { demo: { FIXTURE_TOKEN: "fixture-only" } },
    },
  });
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toMatchObject({
    future: { kept: true },
  });
  const backups = path.join(root, "skill-manager/backups");
  const entries = await fs.readdir(backups);
  expect(entries).toHaveLength(1);
  expect(await fs.readFile(path.join(backups, entries[0]), "utf8")).toBe(raw);
  await repository.save(save(await repository.read()));
  expect(await fs.readdir(backups)).toEqual(entries);
});
it("rejects stale edits across owners and replays only the same accepted operation after newer edits and restart", async () => {
  const initial = await repository.read(),
    command = save(initial);
  const other = new SkillSettingsRepository(root);
  try {
    const outcomes = await Promise.allSettled([
      repository.save(command),
      other.save({
        ...save(initial),
        config: { ...initial.config, autoActivate: true },
      }),
    ]);
    expect(outcomes.filter((v) => v.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((v) => v.status === "rejected")).toMatchObject({
      reason: { code: "SKILL_SETTINGS_CONFLICT" },
    });
    // Whichever owner won, a new explicit edit can be accepted and independently replayed.
    const before = await repository.read();
    const next = save(before),
      receipt = await repository.save(next);
    const restored = await repository.save({
      ...save(await repository.read()),
      config: before.config,
    });
    expect(restored.revision).not.toBe(before.revision);
    await repository.shutdown();
    repository = new SkillSettingsRepository(root);
    expect(await repository.save(next)).toEqual(receipt);
    await expect(
      repository.save({
        ...next,
        config: { ...next.config, autoActivate: !next.config.autoActivate },
      })
    ).rejects.toMatchObject({ code: "SKILL_SETTINGS_OPERATION_CONFLICT" });
    expect(await repository.read()).not.toMatchObject({
      revision: receipt.revision,
    });
  } finally {
    await other.shutdown();
  }
});
it("preserves corrupt source bytes, rejects invalid full projections, and never follows a redirected configuration directory", async () => {
  await fs.mkdir(path.dirname(file()));
  await fs.writeFile(file(), "{invalid fixture");
  await expect(repository.read()).rejects.toMatchObject({
    code: "SKILL_SETTINGS_INVALID",
  });
  expect(await fs.readFile(file(), "utf8")).toBe("{invalid fixture");
  await fs.rm(file());
  const initial = await repository.read();
  await expect(
    repository.save({
      ...save(initial),
      config: { ...initial.config, skillEnvVars: { demo: { FIXTURE: 123 } } },
    })
  ).rejects.toMatchObject({ code: "SKILL_SETTINGS_INVALID" });
  await expect(
    repository.save({ ...save(initial), config: { enabled: false } })
  ).rejects.toMatchObject({ code: "SKILL_SETTINGS_INVALID" });
  await fs.rmdir(path.dirname(file()));
  const sibling = root + "-redirect";
  await fs.mkdir(sibling);
  try {
    await fs.symlink(
      sibling,
      path.dirname(file()),
      process.platform === "win32" ? "junction" : "dir"
    );
    await expect(repository.save(save(initial))).rejects.toThrow("重定向");
    expect(await fs.readdir(sibling)).toEqual([]);
  } finally {
    await fs.unlink(path.dirname(file())).catch(() => {});
    await fs.rmdir(sibling);
  }
});
it("holds accepted physical writes through shutdown and refuses new saves while draining", async () => {
  const original = fs.rename.bind(fs);
  let release!: () => void;
  const entered = vi.fn();
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === file()) {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return original(from, to);
  });
  const pending = repository.save(save(await repository.read()));
  await vi.waitFor(() => expect(entered).toHaveBeenCalled());
  let drained = false;
  const stopping = repository.shutdown().then(() => {
    drained = true;
  });
  try {
    await expect(repository.save({})).rejects.toMatchObject({
      code: "SKILL_SETTINGS_STOPPED",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drained).toBe(false);
  } finally {
    release();
    await pending;
    await stopping;
  }
  repository = new SkillSettingsRepository(root);
  expect((await repository.read()).config.enabled).toBe(false);
});
