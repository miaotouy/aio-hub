// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SkillManager } from "../../background-runtime/skills/skill-manager";
import type { SkillManagerConfig } from "../../shared/runtime/skill-settings";
import type { SkillEnvironmentSnapshot } from "../../shared/runtime/skill-environment";
import type { CapturedProcess } from "../../background-runtime/host/process-runner";
let temporary: string, root: string, builtinRoot: string, manager: SkillManager;
const configFile = () => path.join(root, "skill-manager/config.json");
const installed = (name: string, file = "SKILL.md") =>
  path.join(root, "skills", name, file);
async function source(name: string, builtin = false) {
  const base = path.join(builtin ? builtinRoot : temporary, name);
  await fs.mkdir(base, { recursive: true });
  await fs.writeFile(
    path.join(base, "SKILL.md"),
    `---\nname: ${name}\ndescription: Fixture\nmetadata:\n  version: 3.2.1\n---\nFixture instructions\n`
  );
  await fs.mkdir(path.join(base, "scripts"));
  await fs.writeFile(
    path.join(base, "scripts/run.js"),
    "console.log('fixture')"
  );
  return base;
}
async function configure(patch: Partial<SkillManagerConfig>) {
  const snapshot = await manager.settings.read();
  await manager.settings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: snapshot.revision,
    config: { ...snapshot.config, ...patch },
  });
}
const env = (name = "demo") =>
  manager.run("read_skill_environment", {
    skillId: name,
  }) as Promise<SkillEnvironmentSnapshot>;
beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "aio-skill-domain-"));
  root = path.join(temporary, "app");
  builtinRoot = path.join(temporary, "builtin");
  await fs.mkdir(builtinRoot);
  manager = new SkillManager({ root, builtinRoot });
});
afterEach(async () => {
  await manager.shutdown();
  vi.restoreAllMocks();
  const relative = path.relative(os.tmpdir(), temporary);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(temporary, { recursive: true, force: true });
});
it("owns builtin installation, modification/reset records and rename/uninstall configuration without window follow-up", async () => {
  await source("demo", true);
  await manager.run("install_builtin_skill", { skillId: "demo" });
  expect(
    (await manager.settings.read()).config.builtinInstallRecords.demo
  ).toMatchObject({ version: "3.2.1", userModified: false });
  await manager.run("write_skill_resource", {
    skillId: "demo",
    relativePath: "notes.txt",
    content: "modified",
  });
  expect(
    (await manager.settings.read()).config.builtinInstallRecords.demo
      .userModified
  ).toBe(true);
  await manager.run("reset_skill_to_builtin", { skillId: "demo" });
  expect(
    (await manager.settings.read()).config.builtinInstallRecords.demo
      .userModified
  ).toBe(false);
  await expect(fs.stat(installed("demo", "notes.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await configure({
    disabledSkillIds: ["demo"],
    skillEnvVars: { demo: { FIXTURE: "retained" } },
  });
  await manager.run("rename_skill", { skillId: "demo", newName: "renamed" });
  expect((await manager.settings.read()).config).toMatchObject({
    disabledSkillIds: ["renamed"],
    skillEnvVars: { renamed: { FIXTURE: "retained" } },
    builtinInstallRecords: {},
  });
  await manager.run("uninstall_skill", { skillId: "renamed" });
  expect((await manager.settings.read()).config).toMatchObject({
    disabledSkillIds: [],
    skillEnvVars: {},
    builtinInstallRecords: {},
  });
});
it("rolls back the file tree and saved configuration together when their final config replacement fails", async () => {
  await manager.run("install_skill_from_dir", {
    sourceDir: await source("demo"),
  });
  await configure({
    disabledSkillIds: ["demo"],
    skillEnvVars: { demo: { FIXTURE: "retained" } },
  });
  const raw = await fs.readFile(configFile(), "utf8"),
    before = await manager.settings.read();
  const rename = fs.rename.bind(fs);
  let failed = false;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === configFile() && !failed) {
      failed = true;
      expect(await fs.readFile(configFile(), "utf8")).toBe(raw);
      throw new Error("fixture config disk failure");
    }
    return rename(from, to);
  });
  await expect(
    manager.run("rename_skill", { skillId: "demo", newName: "renamed" })
  ).rejects.toThrow("fixture config disk failure");
  expect(await fs.readFile(configFile(), "utf8")).toBe(raw);
  expect(await manager.settings.read()).toEqual(before);
  expect(await fs.readFile(installed("demo"), "utf8")).toContain("name: demo");
  await expect(fs.stat(installed("renamed"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
it.each(["# user comment\r\nFIXTURE=custom\r\n", ""])(
  "preserves the exact saved environment on builtin reset (%j)",
  async (content) => {
    const template = await source("demo", true);
    await fs.writeFile(path.join(template, ".env.example"), "FIXTURE=old\n");
    await manager.run("install_builtin_skill", { skillId: "demo" });
    await fs.writeFile(installed("demo", ".env"), content);
    await fs.writeFile(installed("demo", "obsolete.md"), "old reference");
    await fs.writeFile(
      path.join(template, ".env.example"),
      "FIXTURE=new\nNEW=added\n"
    );
    await manager.run("reset_skill_to_builtin", { skillId: "demo" });
    expect(await fs.readFile(installed("demo", ".env"), "utf8")).toBe(content);
    expect(await fs.readFile(installed("demo", ".env.example"), "utf8")).toBe(
      "FIXTURE=new\nNEW=added\n"
    );
    await expect(
      fs.stat(installed("demo", "obsolete.md"))
    ).rejects.toMatchObject({ code: "ENOENT" });
  }
);
it("rolls back a failed builtin refresh with legacy environment, then retries with the new template and saved variables", async () => {
  const template = await source("demo", true);
  await manager.run("install_builtin_skill", { skillId: "demo" });
  const values = { FIXTURE: "user # value", CUSTOM: "retained" };
  await configure({
    skillEnvVars: { demo: values },
    disabledSkillIds: ["demo"],
  });
  await fs.writeFile(installed("demo", "obsolete.md"), "old reference");
  await fs.writeFile(
    path.join(template, "SKILL.md"),
    "---\nname: demo\ndescription: Updated\nmetadata:\n  version: 4.0.0\n---\nNew instructions\n"
  );
  await fs.writeFile(
    path.join(template, ".env.example"),
    "FIXTURE=default\nNEW=added\n"
  );
  const before = await manager.settings.read();
  const rename = fs.rename.bind(fs);
  let failed = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === configFile() && !failed) {
      failed = true;
      throw new Error("fixture config publication failure");
    }
    return rename(from, to);
  });
  await manager.updateInstalledBuiltins();
  expect(failed).toBe(true);
  expect(await manager.settings.read()).toEqual(before);
  expect(await fs.readFile(installed("demo"), "utf8")).toContain(
    "Fixture instructions"
  );
  expect(await fs.readFile(installed("demo", "obsolete.md"), "utf8")).toBe(
    "old reference"
  );
  expect((await env()).exists).toBe(false);
  await manager.updateInstalledBuiltins();
  expect(await fs.readFile(installed("demo"), "utf8")).toContain(
    "New instructions"
  );
  expect((await env()).variables).toEqual({ ...values, NEW: "added" });
  expect((await manager.settings.read()).config).toMatchObject({
    disabledSkillIds: ["demo"],
    skillEnvVars: {},
    builtinInstallRecords: { demo: { version: "4.0.0", userModified: false } },
  });
  await expect(fs.stat(installed("demo", "obsolete.md"))).rejects.toMatchObject(
    { code: "ENOENT" }
  );
});
it("migrates legacy environment only after the .env and config commit succeeds, retaining exact values and leaving existing empty files authoritative", async () => {
  await manager.run("install_skill_from_dir", {
    sourceDir: await source("demo"),
  });
  const values = {
    FIXTURE_PRIVATE: "space # hash",
    WINDOWS: "C:\\new\\folder",
    MULTILINE: "first\nsecond",
    QUOTES: "both \"double\" and 'single'",
  };
  await configure({ skillEnvVars: { demo: values } });
  const raw = await fs.readFile(configFile(), "utf8");
  const rename = fs.rename.bind(fs);
  let fail = true;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === configFile() && fail) {
      fail = false;
      throw new Error("fixture unavailable");
    }
    return rename(from, to);
  });
  await expect(
    manager.run("migrate_skill_environment", { skillId: "demo" })
  ).rejects.toThrow("fixture unavailable");
  expect(await fs.readFile(configFile(), "utf8")).toBe(raw);
  expect((await env()).exists).toBe(false);
  expect(
    await manager.run("migrate_skill_environment", { skillId: "demo" })
  ).toBe(true);
  expect((await env()).variables).toEqual(values);
  expect((await manager.settings.read()).config.skillEnvVars).toEqual({});
  await fs.writeFile(installed("demo", ".env"), "");
  await configure({ skillEnvVars: { demo: values } });
  expect(
    await manager.run("migrate_skill_environment", { skillId: "demo" })
  ).toBe(false);
  expect(await env()).toMatchObject({ exists: true, variables: {} });
  expect((await manager.settings.read()).config.skillEnvVars.demo).toEqual(
    values
  );
});
it("protects a concurrently created .env with exclusive publication and keeps the legacy source available for reconciliation", async () => {
  await manager.run("install_skill_from_dir", {
    sourceDir: await source("demo"),
  });
  await configure({ skillEnvVars: { demo: { FIXTURE: "legacy" } } });
  const target = installed("demo", ".env"),
    link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    if (to === target) await fs.writeFile(target, "FIXTURE=external\n");
    return link(from, to);
  });
  await expect(
    manager.run("migrate_skill_environment", { skillId: "demo" })
  ).rejects.toMatchObject({ code: "EEXIST" });
  expect((await env()).variables).toEqual({ FIXTURE: "external" });
  expect((await manager.settings.read()).config.skillEnvVars.demo).toEqual({
    FIXTURE: "legacy",
  });
});
it("serializes environment edits, rejects stale editors and preserves custom values when syncing or resetting example defaults", async () => {
  await manager.run("install_skill_from_dir", {
    sourceDir: await source("demo"),
  });
  await fs.writeFile(
    installed("demo", ".env.example"),
    '# --- Group ---\n# Description\nFIRST="default # value"\n'
  );
  const initial = await env();
  await manager.run("save_skill_environment", {
    skillId: "demo",
    expectedRevision: initial.revision,
    variables: { FIRST: "custom", EXTRA: "private fixture" },
  });
  await expect(
    manager.run("save_skill_environment", {
      skillId: "demo",
      expectedRevision: initial.revision,
      variables: {},
    })
  ).rejects.toMatchObject({ code: "SKILL_ENV_CONFLICT" });
  await fs.appendFile(installed("demo", ".env.example"), "SECOND=two\n");
  const current = await env();
  expect(
    await manager.run("sync_skill_environment", {
      skillId: "demo",
      expectedRevision: current.revision,
    })
  ).toEqual({ addedKeys: ["SECOND"] });
  expect((await env()).variables).toEqual({
    FIRST: "custom",
    SECOND: "two",
    EXTRA: "private fixture",
  });
  await manager.run("reset_skill_environment", {
    skillId: "demo",
    expectedRevision: (await env()).revision,
  });
  expect((await env()).variables).toEqual({
    FIRST: "default # value",
    SECOND: "two",
    EXTRA: "private fixture",
  });
  await expect(
    manager.run("save_skill_environment", {
      skillId: "demo",
      expectedRevision: (await env()).revision,
      variables: { "BAD-KEY": "fixture" },
    })
  ).rejects.toMatchObject({ code: "SKILL_ENV_INVALID" });
});
it("takes script runtime and variables from saved backend state and rejects caller-supplied executable/environment overrides", async () => {
  const run = vi.fn<CapturedProcess>(async () => ({
    stdout: "fixture complete",
    stderr: "",
    exitCode: 0,
  }));
  await manager.shutdown();
  manager = new SkillManager({ root, builtinRoot, run });
  await manager.run("install_skill_from_dir", {
    sourceDir: await source("demo"),
  });
  const saved = await manager.settings.read();
  await configure({
    runtimeSettings: {
      ...saved.config.runtimeSettings,
      javascript: { command: process.execPath },
    },
    skillEnvVars: { demo: { FIXTURE_PRIVATE: "saved only" } },
  });
  expect(
    await manager.run("run_skill_script", {
      skillId: "demo",
      scriptName: "run.js",
      args: '"literal argument"',
    })
  ).toMatchObject({ success: true, stdout: "fixture complete" });
  expect(run).toHaveBeenLastCalledWith(
    await fs.realpath(process.execPath),
    [installed("demo", "scripts/run.js"), "literal argument"],
    expect.objectContaining({
      cwd: installed("demo", ""),
      env: expect.objectContaining({ FIXTURE_PRIVATE: "saved only" }),
    })
  );
  await expect(
    manager.run("run_skill_script", {
      skillId: "demo",
      scriptName: "run.js",
      runtimeSettings: { javascript: { command: "caller-engine" } },
    })
  ).rejects.toMatchObject({ code: "SKILL_ARGUMENTS_INVALID" });
  await expect(
    manager.run("run_skill_script", {
      skillId: "demo",
      scriptName: "run.js",
      envVars: { FIXTURE_PRIVATE: "caller" },
    })
  ).rejects.toMatchObject({ code: "SKILL_ARGUMENTS_INVALID" });
  await fs.writeFile(installed("demo", ".env"), "");
  await configure({
    skillEnvVars: { demo: { FIXTURE_PRIVATE: "legacy must stay idle" } },
  });
  await manager.run("run_skill_script", {
    skillId: "demo",
    scriptName: "run.js",
  });
  expect(run).toHaveBeenLastCalledWith(
    await fs.realpath(process.execPath),
    expect.any(Array),
    expect.objectContaining({
      env: expect.not.objectContaining({ FIXTURE_PRIVATE: expect.anything() }),
    })
  );
});
