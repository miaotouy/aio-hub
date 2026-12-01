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
      methodToggles: { [id + "_skill_run_script"]: true },
      skillAccess: { bindings: { demo: { enabled: true, autoApprove: true } } },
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
it("lists only bound, available skills while retaining one assembly snapshot", async () => {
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
  const agent = savedAgent({
    skillAccess: {
      bindings: {
        demo: { enabled: true },
        bundled: { enabled: true },
        ext: { enabled: true },
      },
    },
  });
  const scope = await owner.discovery.createScope({ id: agent.id });
  const original = scope.generatePrompt();
  expect(original).toContain("skill_get");
  expect(scope.getSkillList()).toContain("demo：Brief demo");
  expect(scope.getSkillList()).not.toContain("ext：Brief ext");
  expect(original).not.toContain("PRIVATE INSTRUCTION");
  expect(
    (
      await owner.client.describeAgent({
        agent: { id: agent.id },
        kind: "definitions",
        includeToolIds: [id],
      })
    ).text
  ).toContain("skill_get");
  await configure({
    disabledSkillIds: ["demo"],
    disabledBundleIds: ["pack"],
    externalScanEnabled: true,
    externalScanPaths: [{ id: "external", path: external, enabled: true }],
  });
  const latest = () => owner.discovery.createScope({ id: agent.id });
  const restricted = (await latest()).getSkillList();
  expect(restricted).toContain("ext：Brief ext");
  expect(restricted).not.toContain("demo：Brief demo");
  expect(restricted).not.toContain("bundled：Brief bundled");
  expect(scope.generatePrompt()).toBe(original);
  expect(scope.getSkillList()).toContain("demo：Brief demo");
  await configure({ disabledSkillIds: [], disabledBundleIds: [] });
  expect((await latest()).getSkillList()).toContain("bundled：Brief bundled");
  await configure({
    disabledSkillIds: [],
    disabledBundleIds: [],
    externalScanEnabled: false,
  });
  await owner.client.execute("skill-manager", "rename_skill", {
    skillId: "demo",
    newName: "renamed",
  });
  expect((await latest()).getSkillList()).not.toContain("renamed");
  expect((await latest()).getSkillList()).not.toContain("demo");
  await configure({ enabled: false });
  expect(await methods()).toEqual([]);
});
it("carries forward explicit standalone skill selections without granting script execution", async () => {
  await setup();
  const agent = owner.saveAgent({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { [id]: true, "skill:demo": true },
      autoApproveTools: { "skill:demo": true },
    },
  });
  const scope = await owner.discovery.createScope({ id: agent.id });
  expect(scope.getSkillList()).toContain("demo：Brief demo");
  expect(scope.generatePrompt()).toContain("skill_get");
  expect(await execute(agent, "skill_get", { skill_id: "demo" })).toContain(
    "PRIVATE INSTRUCTION demo"
  );
  await expect(
    execute(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
    })
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
});
it("enforces the same skill bindings for instructions, files, and scripts", async () => {
  await setup();
  let agent = savedAgent({ toolToggles: {} });
  await expect(
    execute(agent, "skill_get", { skill_id: "demo" })
  ).rejects.toMatchObject({
    code: "AGENT_TOOL_DISABLED",
  });
  agent = savedAgent({ methodToggles: { [id + "_skill_read_file"]: false } });
  await expect(
    execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/guide.md",
    })
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
  agent = savedAgent({ methodToggles: {} });
  await expect(
    execute(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
    })
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
  const legacy = savedAgent();
  const legacyConfig = {
    ...legacy.toolCallConfig!,
    methodToggles: { [id + "_activate_demo"]: false },
  };
  delete legacyConfig.skillAccess;
  agent = owner.saveAgent({ toolCallConfig: legacyConfig });
  await expect(
    execute(agent, "skill_read_file", {
      skill_id: "demo",
      path: "references/guide.md",
    })
  ).rejects.toMatchObject({ code: "SKILL_ACCESS_DENIED" });
  await expect(
    execute(agent, "skill_get", { skill_id: "demo" })
  ).rejects.toMatchObject({ code: "SKILL_ACCESS_DENIED" });
  const prompt = (
    await owner.client.describeAgent({
      agent: { id: agent.id },
      kind: "definitions",
    })
  ).text;
  expect(prompt).not.toContain("skill_read_file");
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
    instruction = await execute(agent, "skill_get", { skill_id: "demo" });
  expect(instruction).toContain("PRIVATE INSTRUCTION demo");
  expect(instruction).toContain("nested/run.js");
  const disclosedDirectory = JSON.parse(
    instruction.match(/^技能目录（绝对路径）: (.+)$/m)![1]
  );
  expect(disclosedDirectory).toBe(
    await fs.realpath(path.join(root, "skills/demo"))
  );
  expect(
    await fs.readFile(
      path.join(disclosedDirectory, "references/guide.md"),
      "utf8"
    )
  ).toBe("Resource body");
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
    expect(
      (await owner.discovery.createScope({ id: agent.id })).getSkillList()
    ).toContain("demo：Brief demo");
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

it("requires separate approval for shared maintenance and leaves a new skill unbound", async () => {
  await setup();
  const agent = savedAgent({
    skillAccess: { bindings: { demo: { enabled: true } }, allowCreate: true },
  });
  const file =
    "---\nname: draft\ndescription: Maintained reference\n---\nText for new skill";
  const created = await owner.client.submitAgent(
    command(agent, "skill_create", { skill_id: "draft", content: file })
  );
  const approval = await waiting(created);
  expect(approval.approval?.title).toBe("创建共享技能");
  await expect(fs.stat(path.join(root, "skills/draft"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await owner.client.resolveApproval({
    taskId: created.id,
    approvalId: approval.approval!.id,
    decision: "approve",
  });
  expect((await owner.client.waitForTask(created.id)).result).toMatchObject({
    skillId: "draft",
    source: "user",
    bound: false,
  });
  await expect(
    execute(agent, "skill_get", { skill_id: "draft" })
  ).rejects.toMatchObject({ code: "SKILL_ACCESS_DENIED" });
  await expect(
    execute(agent, "skill_update", {
      skill_id: "demo",
      path: "references/guide.md",
      content: "updated",
    })
  ).rejects.toMatchObject({ code: "SKILL_ACCESS_DENIED" });
  const editor = savedAgent({
    skillAccess: { bindings: { demo: { enabled: true } }, allowUpdate: true },
  });
  const updated = await owner.client.submitAgent(
    command(editor, "skill_update", {
      skill_id: "demo",
      path: "references/guide.md",
      content: "updated",
    })
  );
  const updateApproval = await waiting(updated);
  await owner.client.resolveApproval({
    taskId: updated.id,
    approvalId: updateApproval.approval!.id,
    decision: "approve",
  });
  expect((await owner.client.waitForTask(updated.id)).status).toBe("completed");
  expect(
    await fs.readFile(
      path.join(root, "skills/demo/references/guide.md"),
      "utf8"
    )
  ).toBe("updated");
});

it("passes a JSON document intact to the script and records its nonzero exit as a failed tool task", async () => {
  const run = vi.fn(async () => ({
    stdout: '{"success":false,"error":"query is required"}',
    stderr: "",
    exitCode: 1,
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
  const agent = savedAgent();
  const args = '{"query":"咕咕 ext:png","maxResults":60}';
  const receipt = await owner.client.submitAgent(
    command(agent, "skill_run_script", {
      skill_id: "demo",
      script_name: "nested/run.js",
      args,
    })
  );
  const task = await owner.client.waitForTask(receipt.id);
  expect(run).toHaveBeenCalledWith(
    expect.any(String),
    [expect.stringContaining("run.js"), args],
    expect.any(Object)
  );
  expect(task).toMatchObject({
    status: "failed",
    error: {
      code: "SKILL_SCRIPT_FAILED",
      message: expect.stringContaining("query is required"),
    },
    result: { exitCode: 1 },
  });
});
