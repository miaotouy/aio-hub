// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackendServices } from "../services";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import type { SkillManagementPorts } from "./management";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { SKILL_MANAGEMENT_TOOL_ID as id } from "../../shared/runtime/skills";
import type { ToolArguments, ToolRuntimeRpc } from "../../shared/runtime/tools";
import type { SkillManifest } from "../../shared/skills/types";
import type { SkillSettingsSnapshot } from "../../shared/runtime/skill-settings";
let directory: string, root: string, source: string, backend: BackendServices;
function start(extra: Partial<SkillManagementPorts> = {}) {
  return new BackendServices({
    root,
    skills: { builtinRoot: path.join(directory, "builtin"), ...extra },
  });
}
function connect() {
  return createBackendToolsClient({
    call: <M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) => backend.call(method, payload) as Promise<ToolRuntimeRpc[M]["result"]>,
  });
}
async function savedJournal() {
  const storage = new NodeToolRuntimeStorage(root);
  try {
    return JSON.stringify(await storage.read());
  } finally {
    await storage.close();
  }
}
const command = (
  method: string,
  args: ToolArguments,
  operationId = crypto.randomUUID()
) => ({ toolId: id, method, args, operationId });
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "aio-skill-service-"));
  root = path.join(directory, "app");
  source = path.join(directory, "source");
  await fs.mkdir(source);
  await fs.mkdir(path.join(directory, "builtin"));
  await fs.writeFile(
    path.join(source, "SKILL.md"),
    "---\nname: demo\ndescription: Fixture skill\n---\nFixture instructions\n"
  );
  await fs.mkdir(path.join(source, "scripts"));
  await fs.writeFile(
    path.join(source, "scripts", "run.js"),
    "console.log('fixture');"
  );
  backend = start();
  await backend.initialize();
});
afterEach(async () => {
  await backend.shutdown();
  vi.restoreAllMocks();
  const relative = path.relative(os.tmpdir(), directory);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(directory, { recursive: true, force: true });
});
it("refreshes installed builtins before serving after restart, keeps env and saved policy, and leaves same-version, removed and user skills alone", async () => {
  const template = path.join(directory, "builtin", "demo");
  await fs.cp(source, template, { recursive: true });
  await fs.writeFile(
    path.join(template, "SKILL.md"),
    "---\nname: demo\ndescription: Builtin\nmetadata:\n  version: 1.0.0\n---\nOriginal instructions\n"
  );
  const client = connect();
  await client.execute(id, "install_builtin_skill", { skillId: "demo" });
  const installedRoot = path.join(root, "skills", "demo");
  const savedEnv = "# user comment\r\nFIXTURE=preserved\r\n";
  await client.execute(id, "write_skill_resource", {
    skillId: "demo",
    relativePath: ".env",
    content: savedEnv,
  });
  await client.execute(id, "write_skill_resource", {
    skillId: "demo",
    relativePath: "obsolete.md",
    content: "old reference",
  });
  const settings = await client.query<SkillSettingsSnapshot>(
    id,
    "get_skill_settings",
    {}
  );
  await client.execute(id, "save_skill_settings", {
    operationId: crypto.randomUUID(),
    expectedRevision: settings.revision,
    config: { ...settings.config, enabled: false, disabledSkillIds: ["demo"] },
  } as unknown as ToolArguments);
  await fs.writeFile(
    path.join(template, "SKILL.md"),
    "---\nname: demo\ndescription: Builtin\nmetadata:\n  version: 2.0.0\n---\nNew instructions\n"
  );
  await fs.writeFile(
    path.join(template, "scripts", "run.js"),
    "console.log('updated');"
  );
  await fs.writeFile(
    path.join(template, ".env.example"),
    "FIXTURE=new-default\n"
  );
  await backend.shutdown();
  backend = start();
  await backend.initialize();
  expect(await fs.readFile(path.join(installedRoot, ".env"), "utf8")).toBe(
    savedEnv
  );
  expect(
    await fs.readFile(path.join(installedRoot, "scripts", "run.js"), "utf8")
  ).toBe("console.log('updated');");
  expect(
    await fs.readFile(path.join(installedRoot, ".env.example"), "utf8")
  ).toBe("FIXTURE=new-default\n");
  await expect(
    fs.stat(path.join(installedRoot, "obsolete.md"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  const updated = await client.query(id, "get_skill_settings", {});
  expect(updated).toMatchObject({
    config: {
      enabled: false,
      disabledSkillIds: ["demo"],
      builtinInstallRecords: {
        demo: { version: "2.0.0", userModified: false },
      },
    },
  });
  await fs.writeFile(
    path.join(installedRoot, "same-version.md"),
    "keep until version changes"
  );
  await backend.shutdown();
  backend = start();
  await backend.initialize();
  expect(await client.query(id, "get_skill_settings", {})).toEqual(updated);
  expect(
    await fs.readFile(path.join(installedRoot, "same-version.md"), "utf8")
  ).toBe("keep until version changes");
  await client.execute(id, "uninstall_skill", { skillId: "demo" });
  await backend.shutdown();
  backend = start();
  await backend.initialize();
  expect(await client.query(id, "get_all_skill_manifests", {})).toEqual([]);
  await client.execute(id, "install_skill_from_dir", { sourceDir: source });
  await backend.shutdown();
  backend = start();
  await backend.initialize();
  expect(
    await client.query(id, "read_skill_resource", {
      skillId: "demo",
      relativePath: "SKILL.md",
    })
  ).toContain("Fixture instructions");
});
it("keeps installation owned after observers detach, replays its receipt after reconnect/restart, and keeps resource contents out of task storage", async () => {
  const rename = fs.rename.bind(fs);
  let release!: () => void;
  const entered = vi.fn();
  const target = path.join(root, "skills", "demo");
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to.toString() === target) {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    await rename(from, to);
  });
  const install = command("install_skill_from_dir", { sourceDir: source });
  try {
    const receipt = await connect().submit(install);
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    const reconnected = connect();
    expect((await reconnected.submit(install)).id).toBe(receipt.id);
    expect((await reconnected.read(receipt.id)).snapshot.status).toBe(
      "running"
    );
    release();
    expect((await reconnected.waitForTask(receipt.id)).status).toBe(
      "completed"
    );
    expect(entered).toHaveBeenCalledOnce();
    const secret = "fixture-private-value";
    await reconnected.execute(id, "write_skill_resource", {
      skillId: "demo",
      relativePath: ".env",
      content: "FIXTURE=" + secret,
    });
    expect(
      await reconnected.query(id, "read_skill_resource", {
        skillId: "demo",
        relativePath: ".env",
      })
    ).toBe("FIXTURE=" + secret);
    expect(await savedJournal()).not.toContain(secret);
    await backend.shutdown();
    backend = start();
    expect((await connect().submit(install)).id).toBe(receipt.id);
    expect((await connect().read(receipt.id)).snapshot.status).toBe(
      "completed"
    );
    expect(
      (
        await connect().query<SkillManifest[]>(
          id,
          "get_all_skill_manifests",
          {}
        )
      ).map((m) => m.name)
    ).toEqual(["demo"]);
  } finally {
    release?.();
  }
});
it("separates human management from protocol calls and rejects writes through the read-only route", async () => {
  const client = connect();
  await expect(
    client.query(id, "install_skill_from_dir", { sourceDir: source })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  await expect(
    client.submitUser(command("install_skill_from_dir", { sourceDir: source }))
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  await client.execute(id, "install_skill_from_dir", { sourceDir: source });
  await expect(
    client.query(id, "read_skill_resource", {
      skillId: "demo",
      relativePath: "../private.txt",
    })
  ).rejects.toThrow();
  await expect(client.query(id, "missing_command", {})).rejects.toMatchObject({
    code: "METHOD_NOT_ALLOWED",
  });
});
it("cancels running scripts and queued writes while retaining physical process ownership until shutdown drains", async () => {
  await backend.shutdown();
  let release!: () => void;
  const aborted = vi.fn();
  const run = vi.fn(
    (_executable, _args, options) =>
      new Promise<{ stdout: string; stderr: string; exitCode: number }>(
        (resolve) => {
          options.signal.addEventListener("abort", aborted, { once: true });
          release = () => resolve({ stdout: "", stderr: "", exitCode: 1 });
        }
      )
  );
  backend = start({ run });
  const client = connect();
  await client.execute(id, "install_skill_from_dir", { sourceDir: source });
  const script = await client.submit(
    command("run_skill_script", {
      skillId: "demo",
      scriptName: "run.js",
    })
  );
  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const write = await client.submit(
      command("write_skill_resource", {
        skillId: "demo",
        relativePath: "cancelled.txt",
        content: "must stay queued",
      })
    );
    await client.cancel(script.id);
    await client.cancel(write.id);
    expect((await client.read(script.id)).snapshot.status).toBe("cancelled");
    expect((await client.read(write.id)).snapshot.status).toBe("cancelled");
    expect(aborted).toHaveBeenCalledOnce();
    let stopped = false;
    const stopping = backend.shutdown().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
    release();
    await stopping;
    await expect(
      fs.stat(path.join(root, "skills", "demo", "cancelled.txt"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(stopped).toBe(true);
  } finally {
    release?.();
  }
});
it("recreates its resource owner after a management-service disable/enable cycle while retaining installed files", async () => {
  const client = connect();
  await client.execute(id, "install_skill_from_dir", { sourceDir: source });
  const settings = await client.getSettings();
  const disabled = await client.saveSettings({
    ...settings,
    tools: {
      ...settings.tools,
      [id]: { enabled: false, settings: {} },
      "skill:system": { enabled: false, settings: {} },
    },
  });
  await expect(
    client.query(id, "get_all_skill_manifests", {})
  ).rejects.toMatchObject({ code: "TOOL_DISABLED" });
  await client.saveSettings({
    ...disabled,
    tools: {
      ...disabled.tools,
      [id]: { enabled: true, settings: {} },
      "skill:system": { enabled: true, settings: {} },
    },
  });
  expect(
    (
      await client.query<SkillManifest[]>(id, "get_all_skill_manifests", {})
    ).map((m) => m.name)
  ).toEqual(["demo"]);
  await client.execute(id, "write_skill_resource", {
    skillId: "demo",
    relativePath: "after-restart.txt",
    content: "available",
  });
  expect(
    await client.query(id, "read_skill_resource", {
      skillId: "demo",
      relativePath: "after-restart.txt",
    })
  ).toBe("available");
});

it("saves versioned settings without copying environment values into task storage and compares fresh state after restart", async () => {
  await fs.writeFile(
    path.join(source, ".env.example"),
    "FIXTURE_PRIVATE=placeholder\n"
  );
  const client = connect();
  await client.execute(id, "install_skill_from_dir", { sourceDir: source });
  const initial = await client.query<
    import("../../shared/runtime/skill-settings").SkillSettingsSnapshot
  >(id, "get_skill_settings", {});
  const args = {
    operationId: crypto.randomUUID(),
    expectedRevision: initial.revision,
    config: {
      ...initial.config,
      enabled: false,
      skillEnvVars: {
        demo: { FIXTURE_PRIVATE: "fixture-config-private-value" },
      },
    },
  };
  const payload = JSON.parse(JSON.stringify(args)) as ToolArguments;
  const accepted = await client.execute<{ revision: string }>(
    id,
    "save_skill_settings",
    payload
  );
  expect(await client.query(id, "get_skill_settings", {})).toMatchObject({
    revision: accepted.revision,
    config: { enabled: false, skillEnvVars: args.config.skillEnvVars },
  });
  expect(await client.execute(id, "save_skill_settings", payload)).toEqual(
    accepted
  );
  expect(await savedJournal()).not.toContain("fixture-config-private-value");
  expect(
    await client.execute(id, "migrate_skill_environment", { skillId: "demo" })
  ).toBe(true);
  expect(
    await client.query(id, "read_skill_environment", { skillId: "demo" })
  ).toMatchObject({
    variables: args.config.skillEnvVars.demo,
    example: {
      exists: true,
      definitions: [
        {
          key: "FIXTURE_PRIVATE",
          defaultValue: "placeholder",
          description: "",
        },
      ],
    },
  });
  expect(await savedJournal()).not.toContain("fixture-config-private-value");
  await backend.shutdown();
  backend = start();
  await expect(
    client.execute(id, "save_skill_settings", payload)
  ).rejects.toMatchObject({ code: "SKILL_SETTINGS_CONFLICT" });
  await expect(
    client.query(id, "save_skill_settings", payload)
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  await expect(
    client.submitUser(command("save_skill_settings", payload))
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
});
