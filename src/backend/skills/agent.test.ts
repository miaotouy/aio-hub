// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createSkillTools, type SkillManagementPorts } from "./management";
import { createToolFixture, deferred, until } from "../tools/__tests__/fixture";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import type {
  SkillManagerConfig,
  SkillSettingsSnapshot,
} from "../../shared/runtime/skill-settings";
import type {
  ToolArguments,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
let directory: string,
  root: string,
  owner: ReturnType<typeof createToolFixture>;
const id = "skill:system";
async function skill(base: string, name: string) {
  await fs.mkdir(path.join(base, "references"), { recursive: true });
  await fs.mkdir(path.join(base, "scripts", "nested"), { recursive: true });
  await fs.writeFile(
    path.join(base, "SKILL.md"),
    `---\nname: ${name}\ndescription: Brief ${name}\n---\nPRIVATE INSTRUCTION ${name}\n`
  );
  await fs.writeFile(path.join(base, "references/guide.md"), "Resource body");
  await fs.writeFile(path.join(base, "references/empty.md"), "");
  await fs.writeFile(
    path.join(base, "references/binary.bin"),
    Buffer.from([0, 255])
  );
  await fs.writeFile(
    path.join(base, "scripts/nested/run.js"),
    "console.log('fixture')"
  );
  await fs.writeFile(
    path.join(base, ".env"),
    "FIXTURE_PRIVATE=saved-fixture\n"
  );
}
async function setup(extra: Partial<SkillManagementPorts> = {}) {
  owner = createToolFixture(
    ...createSkillTools(root, {
      builtinRoot: path.join(directory, "builtin"),
      ...extra,
    })
  );
  await owner.ready;
  return owner;
}
const savedAgent = (
  extra: Partial<NonNullable<ChatAgent["toolCallConfig"]>> = {}
) =>
  owner.saveAgent({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { [id]: true },
      defaultAutoApprove: true,
      timeout: 10000,
      ...extra,
    },
  });
const command = (
  agent: ChatAgent,
  method: string,
  args: ToolArguments = {}
) => ({
  operationId: crypto.randomUUID(),
  toolId: id,
  method,
  args,
  agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
});
const execute = (agent: ChatAgent, method: string, args: ToolArguments = {}) =>
  owner.client.executeAgent<string>(command(agent, method, args));
async function configure(patch: Partial<SkillManagerConfig>) {
  const current = await owner.client.query<SkillSettingsSnapshot>(
    "skill-manager",
    "get_skill_settings",
    {}
  );
  await owner.client.execute("skill-manager", "save_skill_settings", {
    operationId: crypto.randomUUID(),
    expectedRevision: current.revision,
    config: { ...current.config, ...patch },
  } as unknown as ToolArguments);
}
const methods = async () =>
  (await owner.client.list())
    .find((tool) => tool.id === id)!
    .methods.map((method) => method.name);
const waiting = (task: ToolTaskSnapshot) =>
  until(
    async () => (await owner.client.read(task.id)).snapshot,
    (value) => value.status === "waitingApproval"
  );
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "aio-skill-agent-"));
  root = path.join(directory, "app");
  await fs.mkdir(path.join(directory, "builtin"));
  await skill(path.join(root, "skills/demo"), "demo");
});
afterEach(async () => {
  await owner?.runtime.shutdown();
  const relative = path.relative(os.tmpdir(), directory);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(directory, { recursive: true, force: true });
});
it("discovers namespaced methods from saved skill, bundle and external policy while retaining one assembly snapshot", async () => {
  await skill(path.join(root, "skills/bundled"), "bundled");
  await fs.mkdir(path.join(root, "skills/_bundles"));
  await fs.writeFile(
    path.join(root, "skills/_bundles/pack.json"),
    JSON.stringify({
      name: "pack",
      version: "1.0.0",
      skillIds: ["bundled"],
      installedAt: "2026-11-08",
    })
  );
  const external = path.join(directory, "external");
  await skill(path.join(external, "ext"), "ext");
  await skill(path.join(external, "demo"), "demo");
  await skill(path.join(external, "bundled"), "bundled");
  await setup();
  const agent = savedAgent();
  const scope = await owner.discovery.createScope({ id: agent.id });
  const original = scope.generatePrompt();
  expect(original).toContain("activate_demo");
  expect(original).not.toContain("PRIVATE INSTRUCTION");
  expect(
    (
      await owner.client.describeAgent({
        agent: { id: agent.id },
        kind: "definitions",
        includeToolIds: [id],
      })
    ).text
  ).toContain("activate_demo");
  await configure({
    disabledSkillIds: ["demo"],
    disabledBundleIds: ["pack"],
    externalScanEnabled: true,
    externalScanPaths: [{ id: "external", path: external, enabled: true }],
  });
  expect(
    (await methods()).filter((name) => name.startsWith("activate_"))
  ).toEqual(["activate_ext"]);
  expect(scope.generatePrompt()).toBe(original);
  await configure({ disabledSkillIds: [], disabledBundleIds: [] });
  expect(
    (await methods()).filter((name) => name.startsWith("activate_")).sort()
  ).toEqual(["activate_bundled", "activate_demo", "activate_ext"]);
  await configure({
    disabledSkillIds: [],
    disabledBundleIds: [],
    externalScanEnabled: false,
  });
  await owner.client.execute("skill-manager", "rename_skill", {
    skillId: "demo",
    newName: "renamed",
  });
  expect(await methods()).toContain("activate_renamed");
  expect(await methods()).not.toContain("activate_demo");
  await configure({ enabled: false });
  expect(await methods()).toEqual([]);
});
it("enforces saved Agent binding, method restrictions and activation authority on generic resource access", async () => {
  await setup();
  let agent = savedAgent({ toolToggles: {} });
  await expect(execute(agent, "activate_demo")).rejects.toMatchObject({
    code: "AGENT_TOOL_DISABLED",
  });
  agent = savedAgent({ methodToggles: { [id + "_skill_read_file"]: false } });
  await expect(
    execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/guide.md",
    })
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
  agent = savedAgent({ methodToggles: { [id + "_activate_demo"]: false } });
  await expect(
    execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/guide.md",
    })
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
  const prompt = (
    await owner.client.describeAgent({
      agent: { id: agent.id },
      kind: "definitions",
    })
  ).text;
  expect(prompt).toContain("skill_read_file");
  expect(prompt).not.toContain("activate_demo");
  await expect(
    owner.client.submitAgent({
      ...command(agent, "run_skill_script"),
      toolId: "skill-manager",
      args: { skillId: "demo", scriptName: "nested/run.js" },
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
});
it("discloses indexed resources and saved runtime state, preserving empty text and rejecting hidden, escaping and unindexed resources", async () => {
  const run = vi.fn(async () => ({
    stdout: "saved runtime output",
    stderr: "",
    exitCode: 0,
  }));
  await setup({ run });
  await configure({
    runtimeSettings: {
      javascript: { command: process.execPath },
      python: { command: "" },
      shell: { command: "" },
      powershell: { command: "" },
    },
  });
  const agent = savedAgent(),
    instruction = await execute(agent, "activate_demo");
  expect(instruction).toContain("PRIVATE INSTRUCTION demo");
  expect(instruction).toContain("nested/run.js");
  expect(instruction).not.toContain(root);
  expect(instruction).not.toContain("saved-fixture");
  expect(
    await execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/guide.md",
    })
  ).toBe("Resource body");
  expect(
    await execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/empty.md",
    })
  ).toBe("");
  expect(await execute(agent, "skill_list_dir", { skill_id: "demo" })).toBe(
    "- SKILL.md\n- references\n- scripts"
  );
  await expect(
    execute(agent, "skill_read_file", { skill_id: "demo", path: ".env" })
  ).rejects.toMatchObject({ code: "SKILL_RESOURCE_UNAVAILABLE" });
  await expect(
    execute(agent, "skill_read_file", { skill_id: "demo", path: "../outside" })
  ).rejects.toThrow();
  await expect(
    execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/binary.bin",
    })
  ).rejects.toThrow();
  await expect(
    execute(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: ".hidden.js",
    })
  ).rejects.toMatchObject({ code: "SKILL_RESOURCE_UNAVAILABLE" });
  expect(
    await execute(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
      args: "--fixture",
      envVars: { FIXTURE_PRIVATE: "forged-fixture" },
    })
  ).toBe("saved runtime output");
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0]).toMatchObject([
    await fs.realpath(process.execPath),
    [expect.stringContaining("run.js"), "--fixture"],
    { env: expect.objectContaining({ FIXTURE_PRIVATE: "saved-fixture" }) },
  ]);
  expect(JSON.stringify(owner.storage.value)).not.toContain("saved-fixture");
  expect(JSON.stringify(owner.storage.value)).not.toContain("forged-fixture");
});
it("keeps approvals before scripts and rechecks domain enablement after the approval wait", async () => {
  const run = vi.fn(async () => ({ stdout: "done", stderr: "", exitCode: 0 }));
  await setup({ run });
  const agent = savedAgent({ defaultAutoApprove: false });
  const denied = await owner.client.submitAgent(
    command(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
    })
  );
  const approval = await waiting(denied);
  expect(run).not.toHaveBeenCalled();
  await owner.client.resolveApproval({
    taskId: denied.id,
    approvalId: approval.approval!.id,
    decision: "deny",
  });
  expect((await owner.client.waitForTask(denied.id)).error?.code).toBe(
    "APPROVAL_DENIED"
  );
  const pending = await owner.client.submitAgent(
    command(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
    })
  );
  const next = await waiting(pending);
  await configure({ disabledSkillIds: ["demo"] });
  await owner.client.resolveApproval({
    taskId: pending.id,
    approvalId: next.approval!.id,
    decision: "approve",
  });
  expect((await owner.client.waitForTask(pending.id)).error?.code).toBe(
    "SKILL_DISABLED"
  );
  expect(run).not.toHaveBeenCalled();
});
it("keeps discovery and task admission responsive during scripts and retains cancelled process ownership until physical completion", async () => {
  const entered = deferred(),
    release = deferred();
  let aborted = false;
  await setup({
    run: async (_exe, _args, options) => {
      entered.resolve();
      options.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      await release.promise;
      return { stdout: "late", stderr: "", exitCode: 0 };
    },
  });
  await configure({
    runtimeSettings: {
      javascript: { command: process.execPath },
      python: { command: "" },
      shell: { command: "" },
      powershell: { command: "" },
    },
  });
  const agent = savedAgent(),
    task = await owner.client.submitAgent(
      command(agent, "skill_run_script", {
        skill_id: "demo",
        script_name: "nested/run.js",
      })
    );
  try {
    await entered.promise;
    expect(await methods()).toContain("activate_demo");
    const queued = await owner.client.submitAgent(
      command(agent, "skill_read_file", {
        skill_id: "demo",
        path: "references/guide.md",
      })
    );
    expect(queued.status).toBe("accepted");
    await owner.client.cancel(task.id);
    await until(() => aborted, Boolean);
    expect((await owner.client.waitForTask(task.id)).status).toBe("cancelled");
    let drained = false;
    const drain = owner.runtime.cancelAndDrain(task.id).then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(drained).toBe(false);
    release.resolve();
    await drain;
    expect((await owner.client.waitForTask(queued.id)).result).toBe(
      "Resource body"
    );
  } finally {
    release.resolve();
  }
});
it("replays accepted operations before rediscovery and preserves results after observers detach", async () => {
  const entered = deferred(),
    release = deferred();
  await setup({
    run: async () => {
      entered.resolve();
      await release.promise;
      return { stdout: "survived observer", stderr: "", exitCode: 0 };
    },
  });
  await configure({
    runtimeSettings: {
      javascript: { command: process.execPath },
      python: { command: "" },
      shell: { command: "" },
      powershell: { command: "" },
    },
  });
  const agent = savedAgent(),
    input = command(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
    });
  const task = await owner.client.submitAgent(input);
  try {
    await entered.promise;
    const observer = new AbortController();
    const detached = owner.client.waitForTask(task.id, {
      signal: observer.signal,
    });
    observer.abort();
    await expect(detached).rejects.toThrow();
    expect((await owner.client.read(task.id)).snapshot.status).toBe("running");
    release.resolve();
    expect((await owner.client.waitForTask(task.id)).result).toBe(
      "survived observer"
    );
    await configure({ enabled: false });
    expect((await owner.client.submitAgent(input)).id).toBe(task.id);
  } finally {
    release.resolve();
  }
});
