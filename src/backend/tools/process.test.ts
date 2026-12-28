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
  executionEnvironment,
} from "../../background-runtime/host/process-execution";
import { createToolFixtureWithPolicy } from "./__tests__/fixture";
import { createProcessTool } from "./process";
import { createNativeToolPlan } from "../chat/execution/native-tools";
import { createToolRequestExecutor } from "../tool-calling/request-executor";
import { PowerShellSession } from "../../background-runtime/host/powershell-session";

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
  vi.restoreAllMocks();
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

it("keeps both ends of failed command output in chat and the entire capture in history", async () => {
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    approveAll: true,
    toolToggles: { process: true },
  };
  const agent = fixture.saveAgent({ toolCallConfig: config });
  const stderr = "first error\n" + "detail ".repeat(3000) + "\nfinal cause";
  run.mockResolvedValueOnce({
    exitCode: 2,
    stdout: Buffer.from("working"),
    stderr: Buffer.from(stderr),
  });
  const [reply] = await createToolRequestExecutor(fixture.client)(
    [
      {
        toolId: "process",
        toolName: "process",
        methodName: "run",
        requestId: crypto.randomUUID(),
        rawBlock: "",
        args: { executable: await fs.realpath(process.execPath), cwd: root },
      },
    ],
    { agent: { id: agent.id }, config, signal: AbortSignal.timeout(5000) }
  );
  const output = JSON.parse(reply.result);
  expect(output).toMatchObject({
    exitCode: 2,
    commandSucceeded: false,
    stdout: "working",
  });
  expect(output.stderr).toMatch(/^first error[\s\S]*final cause$/);
  expect(output.stderr.length).toBeLessThan(stderr.length);
  const { snapshot } = await fixture.client.read(
    String(reply.metadata?.taskId)
  );
  expect(snapshot.result).toMatchObject({ exitCode: 2, stderr });
});

it.each([
  { mode: "confirm", rule: "allow", underRules: "manual" },
  { mode: "rules", rule: "allow", underRules: "allow" },
  { mode: "rules", rule: "ask", underRules: "review" },
  { mode: "rules", rule: undefined, underRules: "review" },
  { mode: "full", rule: "ask", underRules: "allow" },
] as const)(
  "applies all three approval modes over process permissions $mode with $rule",
  async ({ mode, rule, underRules }) => {
    const config = {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { process: true },
      decisionArbitration: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
      },
    };
    const agent = fixture.saveAgent({ toolCallConfig: config });
    const executable = await fs.realpath(process.execPath);
    const target = { method: "run" as const, executable, cwd: root };
    const permissions: ProcessPermissions = {
      mode,
      rules: [
        { ...target, action: "allow", args: ["blocked"] },
        { ...target, action: "deny", args: ["blocked"] },
        ...(rule ? [{ ...target, action: rule, args: ["allowed"] }] : []),
      ],
    };
    await savePolicy(agent.id, permissions, mode === "full");
    const submit = (arg: string) =>
      fixture.runtime.submitOwnedAgent(
        { ...command(executable, [arg]), agent: { id: agent.id } },
        {
          kind: "chatGeneration",
          sessionId: "session",
          generationId: crypto.randomUUID(),
        }
      );
    for (const approval of [
      { mode: "manual", approveAll: false, outcome: "manual" },
      { mode: "manual", approveAll: true, outcome: "allow" },
      { mode: "auto", approveAll: false, outcome: underRules },
    ] as const) {
      run.mockClear();
      review.mockClear();
      fixture.saveAgent({
        ...agent,
        toolCallConfig: {
          ...config,
          mode: approval.mode,
          approveAll: approval.approveAll,
        },
      });
      expect(
        await fixture.client.waitForTask((await submit("blocked")).id, {
          signal: AbortSignal.timeout(3000),
        })
      ).toMatchObject({
        status: "failed",
        error: { code: "PROCESS_RULE_DENIED" },
      });
      expect(run).not.toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();

      const receipt = await submit("allowed");
      if (approval.outcome === "manual") {
        const pending = await waiting(receipt);
        expect(pending.approval).toMatchObject({ phase: "manual" });
        expect(run).not.toHaveBeenCalled();
        expect(review).not.toHaveBeenCalled();
        await fixture.runtime.resolveApproval({
          taskId: pending.id,
          approvalId: pending.approval!.id,
          decision: "approve",
        });
      }
      const completed = await fixture.client.waitForTask(receipt.id, {
        signal: AbortSignal.timeout(3000),
      });
      expect(completed.status).toBe("completed");
      if (approval.outcome === "allow") {
        expect(completed.approval).toBeUndefined();
        expect(completed.approvalOrigin).toBe("rule");
      }
      expect(run).toHaveBeenCalledOnce();
      expect(review).toHaveBeenCalledTimes(
        approval.outcome === "review" ? 1 : 0
      );
    }
    expect(
      (await fixture.runtime.getProcessPermissions(agent.id)).permissions
    ).toEqual(permissions);
  }
);

it.each(["run", "shell"])(
  "uses explicit and default per-call timeouts for %s above the Agent fallback",
  async (method) => {
    const agent = fixture.saveAgent({
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        timeout: 1000,
        toolToggles: { process: true },
      },
    });
    await savePolicy(agent.id, { mode: "full", rules: [] }, true);
    const executable = await fs.realpath(process.execPath);
    const base: ToolArguments =
      method === "run" ? { executable, args: [] } : { script: "echo fixture" };
    for (const requested of [120000, undefined]) {
      const receipt = await fixture.runtime.submitAgent({
        operationId: crypto.randomUUID(),
        toolId: "process",
        method,
        args: {
          ...base,
          cwd: root,
          ...(requested === undefined ? {} : { timeoutMs: requested }),
        },
        agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
      });
      expect(await fixture.client.waitForTask(receipt.id)).toMatchObject({
        status: "completed",
      });
      expect(run.mock.calls[run.mock.calls.length - 1]?.[2].timeoutMs).toBe(
        requested ?? 60000
      );
    }
  }
);

it("lets two independently approved commands create their shared workspace once", async () => {
  const executable = await fs.realpath(process.execPath);
  const submit = async () =>
    waiting(
      await fixture.runtime.submitUser({
        ...command(executable, []),
        args: { executable, args: [] },
      })
    );
  const tasks = await Promise.all([submit(), submit()]);
  expect(run).not.toHaveBeenCalled();
  await Promise.all(
    tasks.map((task) =>
      fixture.runtime.resolveApproval({
        taskId: task.id,
        approvalId: task.approval!.id,
        decision: "approve",
      })
    )
  );
  const results = await Promise.all(
    tasks.map((task) => fixture.client.waitForTask(task.id))
  );
  expect(results.map((task) => task.status)).toEqual([
    "completed",
    "completed",
  ]);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[0][2].cwd).toBe(run.mock.calls[1][2].cwd);
});

it("uses the selected tool workspace when cwd is omitted and rechecks it after approval", async () => {
  const executable = await fs.realpath(process.execPath);
  const workspace = path.join(root, "tool workspace");
  const next = path.join(root, "another workspace");
  const file = path.join(root, "app-settings/settings.json");
  await fs.mkdir(workspace);
  await fs.mkdir(next);
  await fs.mkdir(path.dirname(file));
  await fs.writeFile(file, JSON.stringify({ customToolWorkDir: workspace }));
  const submit = () =>
    fixture.runtime.submitUser({
      ...command(executable, []),
      args: { executable, args: [] },
    });
  const approve = (task: ToolTaskSnapshot) =>
    fixture.runtime.resolveApproval({
      taskId: task.id,
      approvalId: task.approval!.id,
      decision: "approve",
    });
  const stale = await waiting(await submit());
  expect(stale.approval?.details.cwd).toBe(workspace);
  await fs.writeFile(file, JSON.stringify({ customToolWorkDir: next }));
  await approve(stale);
  await expect(fixture.client.waitForTask(stale.id)).resolves.toMatchObject({
    error: { code: "PROCESS_TARGET_CHANGED" },
  });
  expect(run).not.toHaveBeenCalled();

  const current = await waiting(await submit());
  await approve(current);
  await fixture.client.waitForTask(current.id);
  expect(run.mock.calls[0][2].cwd).toBe(next);
});

it.skipIf(process.platform !== "win32")(
  "discovers Git Bash next to git on PATH and skips WSL launchers for commands and Skill files",
  async () => {
    const system = path.join(root, "System32");
    const portable = path.join(root, "Portable Git");
    const cmd = path.join(portable, "cmd");
    const bash = path.join(portable, "bin", "bash.exe");
    for (const file of [
      path.join(system, "bash.exe"),
      path.join(cmd, "git.exe"),
      bash,
    ]) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, "fixture");
    }
    const env = { Path: [system, cmd].join(path.delimiter) };
    const service = new ProcessExecutionService();
    expect(await service.shell("bash", {}, env)).toEqual({
      shell: "bash",
      executable: bash,
    });
    expect(await service.script("demo.sh", {}, env)).toMatchObject({
      executable: bash,
    });
  }
);

it.skipIf(process.platform !== "win32")(
  "prefers PowerShell 7 off PATH and falls back only for automatic selection",
  async () => {
    const legacy = path.join(root, "powershell.exe");
    const modern = path.join(root, "PowerShell", "7", "pwsh.exe");
    await fs.mkdir(path.dirname(modern), { recursive: true });
    await fs.writeFile(modern, "fixture");
    await fs.writeFile(legacy, "fixture");
    vi.stubEnv("ProgramFiles", root);
    try {
      const env = { Path: root };
      const service = new ProcessExecutionService();
      expect(await service.shell(undefined, {}, env)).toEqual({
        shell: "pwsh",
        executable: modern,
      });
      expect(await service.script("demo.ps1", {}, env)).toMatchObject({
        executable: modern,
      });
      expect(await service.shell("powershell", {}, env)).toEqual({
        shell: "powershell",
        executable: legacy,
      });
      await fs.unlink(modern);
      expect(await service.shell(undefined, {}, env)).toEqual({
        shell: "powershell",
        executable: legacy,
      });
      await expect(service.shell("pwsh", {}, env)).rejects.toMatchObject({
        code: "PROGRAM_NOT_FOUND",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  }
);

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
      defaultShell: process.platform === "win32" ? "powershell" : "sh",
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
      args: {
        ...shellCommand.args,
        shell: process.platform === "win32" ? "powershell" : "sh",
        cwd: root,
      },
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
  await expect(
    fixture.runtime.submitAgent({
      ...command,
      method: "run_js",
      args: { script: "console.log(1)" },
    })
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
  "honors session denials without approval and remembers shell rules after switching modes",
  async () => {
    const config = {
      ...DEFAULT_TOOL_CALL_CONFIG,
      enabled: true,
      toolToggles: { process: true },
      methodToggles: { process_shell_session: true },
    };
    const agent = fixture.saveAgent({
      toolCallConfig: { ...config, approveAll: true },
    });
    const submit = (script: string, action = "run") =>
      fixture.runtime.submitOwnedAgent(
        {
          operationId: crypto.randomUUID(),
          toolId: "process",
          method: sessionShellMethod,
          args: { shell: "powershell", script, action },
          agent: { id: agent.id },
        },
        {
          kind: "chatGeneration",
          sessionId: "session",
          generationId: crypto.randomUUID(),
        }
      );
    const work = path.join(root, "session workspace");
    await fs.mkdir(work);
    const executable = (
      await new ProcessExecutionService().shell(
        "powershell",
        {},
        executionEnvironment({})
      )
    ).executable;
    const deniedScript =
      "$FixtureLabel = 'blocked'; Write-Output $FixtureLabel";
    await savePolicy(agent.id, {
      mode: "confirm",
      rules: [
        {
          method: "shell",
          action: "deny",
          executable,
          shell: "powershell",
          cwd: work,
          script: deniedScript,
        },
      ],
    });
    const first = await submit(
      `Set-Location -LiteralPath '${work.replace(/'/g, "''")}'; $FixtureLabel = 'ready'`
    );
    expect(await fixture.client.waitForTask(first.id)).toMatchObject({
      status: "completed",
      result: { cwd: work },
    });
    const blocked = await submit(deniedScript);
    expect(await fixture.client.waitForTask(blocked.id)).toMatchObject({
      error: { code: "PROCESS_RULE_DENIED" },
    });
    const reused = await submit("Write-Output $FixtureLabel");
    expect(await fixture.client.waitForTask(reused.id)).toMatchObject({
      status: "completed",
      result: {
        stdout: expect.stringMatching(/^ready\r?\n$/),
        sessionState: "reused",
      },
    });
    expect(await fixture.client.listApprovals()).toHaveLength(0);

    fixture.saveAgent({ ...agent, toolCallConfig: config });
    await savePolicy(agent.id, { mode: "rules", rules: [] });
    const script = "Write-Output $FixtureLabel";
    const pending = await waiting(await submit(script));
    expect(pending.approval).toMatchObject({
      processRuleAgentId: agent.id,
      details: { cwd: work, script },
    });
    await fixture.runtime.resolveApproval({
      taskId: pending.id,
      approvalId: pending.approval!.id,
      decision: "approve",
      rememberProcessRule: true,
    });
    await fixture.client.waitForTask(pending.id);
    expect(
      (await fixture.runtime.getProcessPermissions(agent.id)).permissions?.rules
    ).toEqual([
      {
        method: "shell",
        action: "allow",
        executable,
        shell: "powershell",
        cwd: work,
        script,
      },
    ]);
    const remembered = await submit(script);
    expect(await fixture.client.waitForTask(remembered.id)).toMatchObject({
      status: "completed",
    });
    expect(await fixture.client.listApprovals()).toHaveLength(0);
  }
);

it.skipIf(process.platform !== "win32").each(["shell", sessionShellMethod])(
  "routes %s permission requests to AI review in rules mode",
  async (method) => {
    const agent = fixture.saveAgent({
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        toolToggles: { process: true },
        methodToggles: { process_shell_session: true },
        decisionArbitration: {
          ...DEFAULT_DECISION_ARBITRATION_CONFIG,
          enabled: true,
          mode: "aggressive",
        },
      },
    });
    await savePolicy(agent.id, { mode: "rules", rules: [] });
    const script = "Write-Output 'reviewed'";
    const receipt = await fixture.runtime.submitOwnedAgent(
      {
        operationId: crypto.randomUUID(),
        toolId: "process",
        method,
        args: { shell: "powershell", cwd: root, script },
        agent: { id: agent.id },
      },
      {
        kind: "chatGeneration",
        sessionId: "session",
        generationId: crypto.randomUUID(),
      }
    );
    expect(await fixture.client.waitForTask(receipt.id)).toMatchObject({
      status: "completed",
      approval: { status: "approved" },
    });
    expect(review).toHaveBeenCalledTimes(1);
    expect(review.mock.calls[0]).toMatchObject([
      {
        prompt: {
          kind: "permission",
          details: { script, cwd: root, shell: "powershell" },
        },
      },
      expect.any(AbortSignal),
    ]);
  }
);

it.skipIf(process.platform !== "win32")(
  "serializes approved commands within one chat, keeps directory and functions, and drops the environment on timeout or close",
  async () => {
    const sessionRun = vi.spyOn(PowerShellSession.prototype, "run");
    const agent = fixture.saveAgent({
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        timeout: 50,
        toolToggles: { process: true },
        methodToggles: { process_shell_session: true },
        decisionArbitration: {
          ...DEFAULT_DECISION_ARBITRATION_CONFIG,
          enabled: true,
        },
      },
    });
    await savePolicy(agent.id, { mode: "confirm", rules: [] });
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
      timeoutMs: 120000,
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
    expect(sessionRun.mock.calls[0][1]).toBe(120000);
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
    expect(sessionRun.mock.calls[1][1]).toBe(60000);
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

it("uses the owning chat workspace as the default process directory", async () => {
  const agent = fixture.saveAgent({
    toolCallConfig: {
      ...DEFAULT_TOOL_CALL_CONFIG,
      enabled: true,
      approveAll: true,
      toolToggles: { process: true },
    },
  });
  await savePolicy(agent.id, { mode: "full", rules: [] }, true);
  for (const sessionId of ["chat-1", "chat-2", "chat-1"]) {
    const receipt = await fixture.runtime.submitOwnedAgent(
      {
        operationId: crypto.randomUUID(),
        agent: { id: agent.id },
        toolId: "process",
        method: "run",
        args: { executable: await fs.realpath(process.execPath), args: [] },
      },
      { kind: "chatGeneration", sessionId, generationId: crypto.randomUUID() }
    );
    expect(await fixture.client.waitForTask(receipt.id)).toMatchObject({
      status: "completed",
    });
  }
  const [a, b, c] = run.mock.calls.map(([, , options]) => options.cwd);
  expect(a).toEqual(c);
  expect(a).not.toEqual(b);
  expect((await fs.stat(a!)).isDirectory()).toBe(true);
});

it("keeps the shell interpreter specific to shell invocations in a combined native script", async () => {
  const config = {
    ...DEFAULT_TOOL_CALL_CONFIG,
    enabled: true,
    toolToggles: { process: true },
    methodToggles: { process_run_js: true, process_shell: true },
  };
  const agent = fixture.saveAgent({ toolCallConfig: config });
  const scope = await fixture.discovery.createScope({ id: agent.id });
  const plan = createNativeToolPlan(
    "openai-responses",
    scope.getToolDefinitions(),
    config
  );
  const script = 'echo "春风 & A B"';
  const shell = await plan.bindChild!("script", {
    language: "shell",
    script,
    shell: "pwsh",
  });
  expect(shell.methodName).toBe("shell");
  expect(shell.nativeArgs).toEqual({ script, shell: "pwsh" });
  expect(
    (
      await plan.bindChild!("script", {
        language: "js",
        script: "console.log(42)",
      })
    ).methodName
  ).toBe("run_js");
  await expect(
    plan.bindChild!("script", { language: "js", script, shell: "pwsh" })
  ).rejects.toThrow();
});
