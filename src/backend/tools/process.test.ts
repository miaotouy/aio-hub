// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../shared/agents/types";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "../../services/decision-arbiter/types";
import { defaultSkillConfig } from "../../shared/runtime/skill-settings";
import {
  closeSessionShellMethod,
  migrateScriptEngines,
  sessionShellMethod,
} from "../../shared/runtime/process-settings";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { ProcessPermissions } from "../../shared/runtime/process-permissions";
import type { ToolTaskSnapshot } from "../../shared/runtime/tools";
import {
  ProcessExecutionService,
  defaultShell,
} from "../../background-runtime/host/process-execution";
import { createToolFixtureWithPolicy } from "./__tests__/fixture";
import { createProcessTool } from "./process";

let root: string;
let fixture: ReturnType<typeof createToolFixtureWithPolicy>;
const output = {
  stdout: Buffer.from("done"),
  stderr: Buffer.alloc(0),
  exitCode: 0,
};
const run = vi.fn<ProcessExecutionService["runBytes"]>();
const review = vi.fn(async () => ({
  action: "approve" as const,
  reason: "fixture",
  audit: null,
}));
beforeEach(async () => {
  run.mockReset().mockResolvedValue(output);
  review.mockClear();
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-process-"))
  );
  const execution = new ProcessExecutionService();
  execution.runBytes = run;
  fixture = createToolFixtureWithPolicy(
    { review },
    createProcessTool(root, undefined, execution)
  );
  await fixture.ready;
});
afterEach(async () => {
  await fixture.runtime.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});

const waiting = (task: ToolTaskSnapshot) =>
  vi.waitFor(
    async () => {
      const { snapshot } = await fixture.runtime.read(task.id);
      expect(
        snapshot.status,
        snapshot.error?.message ??
          String(task.requestSummary?.script ?? task.method)
      ).toBe("waitingApproval");
      return snapshot;
    },
    { timeout: 5000 }
  );
const savePolicy = async (
  agentId: string,
  permissions: ProcessPermissions,
  confirmFullAccess = false
) => {
  const { revision } = await fixture.runtime.getProcessPermissions(agentId);
  return fixture.runtime.saveProcessPermissions({
    agentId,
    expectedRevision: revision,
    permissions,
    confirmFullAccess,
  });
};
const command = (executable: string, args: string[], cwd = root) => ({
  operationId: crypto.randomUUID(),
  toolId: "process",
  method: "run",
  args: { executable, args, cwd },
});

it("uses the saved shell executable and cwd, lets explicit inputs win, and resolves program names through the configured PATH", async () => {
  const ownExecutable = await fs.realpath(process.execPath);
  const extra = path.join(root, "toolchain");
  const directory = path.join(root, "project space");
  await fs.mkdir(directory);
  await fs.mkdir(extra);
  const binary = path.join(
    extra,
    "aio-fixture" + (process.platform === "win32" ? ".exe" : "")
  );
  await fs.writeFile(binary, "fixture", { mode: 0o700 });
  const { revision, schemaRevision } =
    await fixture.runtime.getToolSettings("process");
  await fixture.runtime.saveToolSettings({
    toolId: "process",
    expectedRevision: revision,
    schemaRevision,
    settings: {
      defaultShell: defaultShell({}),
      shellPath: ownExecutable,
      defaultCwd: directory,
      extraPath: [extra],
    },
  });
  const shellCommand = {
    operationId: crypto.randomUUID(),
    toolId: "process",
    method: "shell",
    args: { script: "echo fixture" },
  };
  const shell = await waiting(await fixture.runtime.submitUser(shellCommand));
  expect(shell.approval?.details).toMatchObject({
    executable: ownExecutable,
    cwd: directory,
    script: "echo fixture",
  });
  const explicit = await waiting(
    await fixture.runtime.submitUser({
      ...shellCommand,
      operationId: crypto.randomUUID(),
      args: { ...shellCommand.args, shell: defaultShell({}), cwd: root },
    })
  );
  expect(explicit.approval?.details.executable).not.toBe(ownExecutable);
  expect(explicit.approval?.details.cwd).toBe(root);
  const fromPath = await waiting(
    await fixture.runtime.submitUser(
      command("aio-fixture", ["literal space", "|"], root)
    )
  );
  expect(fromPath.approval?.details).toMatchObject({
    executable: binary,
    args: ["literal space", "|"],
    cwd: root,
  });
  await fixture.runtime.resolveApproval({
    taskId: fromPath.id,
    approvalId: fromPath.approval!.id,
    decision: "approve",
  });
  expect((await fixture.client.waitForTask(fromPath.id)).result).toMatchObject({
    stdout: "done",
  });
  expect(
    run.mock.calls[0][2].env?.[
      Object.keys(run.mock.calls[0][2].env!).find(
        (key) => key.toLowerCase() === "path"
      )!
    ]?.split(path.delimiter)
  ).toContain(extra);
});

it("remembers only the exact approved scope for the saved Agent and keeps explicit denies in full access", async () => {
  const agent = fixture.saveAgent({
    toolCallConfig: {
      ...DEFAULT_TOOL_CALL_CONFIG,
      enabled: true,
      toolToggles: { process: true },
      decisionArbitration: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
      },
    },
  });
  const executable = await fs.realpath(process.execPath);
  const owner = {
    kind: "chatGeneration" as const,
    sessionId: "session",
    generationId: "generation",
  };
  const forAgent = (args: string[]) => ({
    ...command(executable, args),
    agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
  });
  await savePolicy(agent.id, { mode: "confirm", rules: [] });
  const manual = await waiting(
    await fixture.runtime.submitOwnedAgent(forAgent(["manual"]), owner)
  );
  expect(manual.approval).toMatchObject({ phase: "manual" });
  expect(review).not.toHaveBeenCalled();
  await fixture.runtime.resolveApproval({
    taskId: manual.id,
    approvalId: manual.approval!.id,
    decision: "deny",
  });
  await savePolicy(agent.id, { mode: "rules", rules: [] });
  const pending = await waiting(
    await fixture.runtime.submitAgent(forAgent(["status"]))
  );
  expect(pending.approval?.processRuleAgentId).toBe(agent.id);
  expect(run).not.toHaveBeenCalled();
  await fixture.runtime.resolveApproval({
    taskId: pending.id,
    approvalId: pending.approval!.id,
    decision: "approve",
    rememberProcessRule: true,
  });
  await fixture.client.waitForTask(pending.id);
  const repeated = await fixture.runtime.submitOwnedAgent(
    forAgent(["status"]),
    owner
  );
  expect(await fixture.client.waitForTask(repeated.id)).toMatchObject({
    status: "completed",
  });
  const different = await waiting(
    await fixture.runtime.submitAgent(forAgent(["status", "extra"]))
  );
  expect(different.approval?.details.args).toEqual(["status", "extra"]);
  const deny = {
    action: "deny" as const,
    method: "run" as const,
    executable,
    args: ["status"],
  };
  const allow = (await fixture.runtime.getProcessPermissions(agent.id))
    .permissions!.rules[0];
  const full = { mode: "full" as const, rules: [allow, deny] };
  await expect(savePolicy(agent.id, full)).rejects.toMatchObject({
    code: "PROCESS_FULL_ACCESS_CONFIRMATION",
  });
  await savePolicy(agent.id, full, true);
  const blocked = await fixture.runtime.submitAgent(forAgent(["status"]));
  expect(await fixture.client.waitForTask(blocked.id)).toMatchObject({
    error: { code: "PROCESS_RULE_DENIED" },
  });
  const direct = await waiting(
    await fixture.runtime.submitUser(
      command(executable, ["outside Agent scope"])
    )
  );
  expect(direct.approval?.processRuleAgentId).toBeUndefined();
  agent.toolCallConfig!.methodToggles = { process_run: false };
  const disabled = fixture.saveAgent(agent);
  await expect(
    fixture.runtime.submitAgent({
      ...forAgent(["disabled"]),
      agent: { id: agent.id, expectedRevision: disabled.repositoryRevision },
    })
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
  expect(run).toHaveBeenCalledTimes(2);
});

it("migrates older script engine paths without replacing an explicit shared setting", () => {
  const legacy = defaultSkillConfig().runtimeSettings;
  legacy.javascript.command = "/legacy/aio-bun";
  legacy.python.command = "/legacy/python";
  expect(
    migrateScriptEngines({ javascriptEngine: "", defaultShell: "pwsh" }, legacy)
  ).toEqual({
    javascriptEngine: "",
    pythonEngine: "/legacy/python",
    defaultShell: "pwsh",
  });
});

it("requires explicit session opt-in and trusted chat provenance even with a saved Agent", async () => {
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    toolToggles: { process: true },
  };
  const old = fixture.saveAgent({ toolCallConfig: config });
  const command = {
    operationId: crypto.randomUUID(),
    toolId: "process",
    method: sessionShellMethod,
    args: { action: "status" },
    agent: { id: old.id },
  };
  const owner = {
    kind: "chatGeneration" as const,
    sessionId: "session",
    generationId: "generation",
  };
  await expect(
    fixture.runtime.submitOwnedAgent(command, owner)
  ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
  const optedIn = fixture.saveAgent({
    toolCallConfig: {
      ...config,
      methodToggles: { process_shell_session: true },
    },
  });
  const direct = await fixture.runtime.submitAgent({
    ...command,
    operationId: crypto.randomUUID(),
    agent: { id: optedIn.id },
    args: { action: "status", sessionId: "session" },
  });
  expect(await fixture.client.waitForTask(direct.id)).toMatchObject({
    error: { code: "SHELL_CHAT_REQUIRED" },
  });
});

it.skipIf(process.platform !== "win32")(
  "serializes approved commands within one chat, keeps directory and functions, and drops the environment on timeout or close",
  async () => {
    const agent = fixture.saveAgent({
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        toolToggles: { process: true },
        methodToggles: { process_shell_session: true },
        decisionArbitration: {
          ...DEFAULT_DECISION_ARBITRATION_CONFIG,
          enabled: true,
        },
      },
    });
    await savePolicy(agent.id, { mode: "full", rules: [] }, true);
    const submit = (args: ToolArguments, sessionId = "session") =>
      fixture.runtime.submitOwnedAgent(
        {
          operationId: crypto.randomUUID(),
          toolId: "process",
          method: sessionShellMethod,
          args,
          agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
        },
        { kind: "chatGeneration", sessionId, generationId: crypto.randomUUID() }
      );
    const approve = (snapshot: ToolTaskSnapshot) =>
      fixture.runtime.resolveApproval({
        taskId: snapshot.id,
        approvalId: snapshot.approval!.id,
        decision: "approve",
      });
    const work = path.join(root, "project with spaces");
    await fs.mkdir(work);
    const init = await submit({
      shell: "powershell",
      cwd: root,
      script: `Set-Location -LiteralPath '${work.replace(/'/g, "''")}'; $FixtureLabel='ready'; function Get-FixtureLabel { "build:$FixtureLabel" }`,
    });
    const firstApproval = await waiting(init);
    expect(firstApproval.approval).toMatchObject({
      phase: "manual",
      details: { cwd: root },
    });
    const cancelled = await submit({
      script: "throw 'cancelled while queued'",
    });
    await fixture.runtime.cancelAndDrain(cancelled.id);
    expect(await fixture.client.waitForTask(cancelled.id)).toMatchObject({
      status: "cancelled",
    });
    const next = await submit({
      script: 'Get-FixtureLabel; [Console]::Error.WriteLine("diagnostic")',
    });
    expect(
      (await fixture.runtime.read(next.id)).snapshot.approval
    ).toBeUndefined();
    await approve(firstApproval);
    const nextApproval = await waiting(next);
    expect(nextApproval.approval).toMatchObject({
      phase: "manual",
      details: { cwd: work },
    });
    expect(review).not.toHaveBeenCalled();
    await approve(nextApproval);
    expect(await fixture.client.waitForTask(next.id)).toMatchObject({
      result: {
        stdout: expect.stringContaining("build:ready"),
        stderr: expect.stringContaining("diagnostic"),
        cwd: work,
        sessionState: "reused",
      },
    });
    const isolated = await submit({ action: "status" }, "other-chat");
    expect(await fixture.client.waitForTask(isolated.id)).toMatchObject({
      result: { state: "closed" },
    });
    const timed = await submit({
      timeoutMs: 250,
      script: "Start-Sleep -Seconds 5",
    });
    await approve(await waiting(timed));
    expect(await fixture.client.waitForTask(timed.id)).toMatchObject({
      error: { code: "PROCESS_TIMEOUT" },
      result: { sessionState: "ended" },
    });
    const pending = await submit({
      script: "$FixtureLabel",
      cwd: root,
      shell: "powershell",
    });
    const stale = await waiting(pending);
    expect(stale.approval?.details.cwd).toBe(root);
    await fixture.client.execute("process", closeSessionShellMethod, {
      agentId: agent.id,
      sessionId: "session",
    });
    expect(await fixture.client.waitForTask(pending.id)).toMatchObject({
      error: { code: "SHELL_SESSION_CLOSED" },
    });
    const clean = await submit({
      shell: "powershell",
      cwd: root,
      script:
        'Write-Output ("new:" + $FixtureLabel); $FixtureLabel="recreated"',
    });
    await approve(await waiting(clean));
    expect(await fixture.client.waitForTask(clean.id)).toMatchObject({
      result: {
        stdout: expect.stringMatching(/^new:\r?\n$/),
        sessionState: "started",
      },
    });
    const reset = await submit({
      action: "reset",
      shell: "powershell",
      cwd: work,
      script: 'Write-Output ("reset:" + $FixtureLabel)',
    });
    await approve(await waiting(reset));
    expect(await fixture.client.waitForTask(reset.id)).toMatchObject({
      result: {
        stdout: expect.stringMatching(/^reset:\r?\n$/),
        cwd: work,
        sessionState: "started",
      },
    });
  },
  15000
);
