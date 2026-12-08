// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LlmTransport, WireRequest } from "@aiohub/llm-core";
import type { ToolArguments, JsonValue } from "../../../shared/runtime/tools";
import { BackgroundRuntimeServices } from "../../../background-runtime/services";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "../../../shared/agents/types";
import {
  DEFAULT_DECISION_ARBITRATION_CONFIG,
  DEFAULT_DECISION_CHANNEL_SETTINGS,
} from "../../../services/decision-arbiter/types";
import { deferred, until } from "./fixture";
import { NodeToolRuntimeStorage } from "../node-storage";
import type { ToolRuntimeState } from "../storage";
import { createBackendToolsClient } from "../../../shared/runtime/tool-client";
import { BackendToolApprovalPolicy } from "../approval-policy";
import { admitAgentSnapshot } from "../agent-policy";
let root: string, runtime: BackgroundRuntimeServices;
let requests: WireRequest[],
  reply: (request: WireRequest, signal: AbortSignal) => Promise<unknown>;
let invoke: ReturnType<
  typeof vi.fn<(args: ToolArguments) => JsonValue | Promise<JsonValue>>
>;
const jev = (action = "approve") => ({
  model: "approval",
  answers: {
    ...Object.fromEntries(
      Object.entries({
        evidence: "sufficient",
        taskRelation: "direct",
        scope: "within_scope",
      }).map(([key, choice]) => [
        key,
        { type: "choice", choice, confidence: 0.99, probabilities: {} },
      ])
    ),
    risk: { type: "noul", noul: action === "deny" ? 0.95 : 0.01 },
    intent: { type: "noul", noul: 0.99 },
    verdict: {
      type: "choice",
      choice: action,
      confidence: 0.99,
      probabilities: {},
    },
  },
  usage: { input_tokens: 1, output_tokens: 1 },
});
const llm = (action = "approve", toolUse = false) => {
  const assessment = JSON.stringify({
    action,
    riskLevel: action === "deny" ? "high" : "low",
    matchesUserIntent: true,
    explicitlyAuthorized: true,
    reason: "Fixture assessment",
    assessment: {
      evidence: "sufficient",
      taskRelation: "direct",
      scope: "within_scope",
    },
  });
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: toolUse ? null : assessment,
          ...(toolUse
            ? {
                tool_calls: [
                  {
                    id: "assessment",
                    type: "function",
                    function: {
                      name: "submit_tool_approval",
                      arguments: assessment,
                    },
                  },
                ],
              }
            : {}),
        },
        finish_reason: toolUse ? "tool_calls" : "stop",
      },
    ],
  };
};
async function write(relative: string, value: unknown) {
  const filename = path.join(root, relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, JSON.stringify(value));
}
async function configure(engine: "jev" | "llm" = "jev", config = {}) {
  await write("decision-arbiter/channel.json", {
    ...DEFAULT_DECISION_CHANNEL_SETTINGS,
    profileId: "profile",
    model: "approval",
    engine,
    maxRetries: 0,
  });
  const saved = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "profile",
        name: "Fixture",
        type: "new-api",
        enabled: true,
        baseUrl: "https://fixture.invalid",
        apiKeys: ["fixture-key"],
        models: [
          {
            id: "approval",
            name: "Approval",
            capabilities: engine === "jev" ? { decision: true } : {},
            ...(engine === "jev"
              ? {
                  routing: {
                    bindings: {
                      decision: { adapterId: "typesafe-system-one" as const },
                    },
                  },
                }
              : {}),
          },
        ],
      },
    ],
    saved.revision
  );
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    agent: {
      id: "agent",
      name: "Saved Agent",
      profileId: "profile",
      modelId: "approval",
      createdAt: "2026-11-08",
      parameters: {},
      presetMessages: [],
      greetings: [],
      extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        enabled: true,
        defaultToolEnabled: true,
        defaultAutoApprove: false,
        decisionArbitration: {
          ...DEFAULT_DECISION_ARBITRATION_CONFIG,
          enabled: true,
          ...config,
        },
      },
    },
  });
}
const tools = () => runtime.backend!.tools;
const read = async (id: string) => (await tools().read(id)).snapshot;
async function submit(method = "echo", args = {}) {
  return tools().submitOwnedAgent(
    {
      operationId: crypto.randomUUID(),
      toolId: "approval-fixture",
      method,
      args,
      agent: { id: "agent" },
    },
    {
      kind: "chatGeneration",
      sessionId: "session",
      generationId: "generation",
    },
    "Read the requested note"
  );
}
const terminal = (id: string) =>
  createBackendToolsClient({
    call: (method, payload) => runtime.backend!.call(method, payload) as never,
  }).waitForTask(id, { signal: AbortSignal.timeout(8000) });
async function selectLlmEngine(toolUse = false) {
  const settings = await runtime.backend!.approvalSettings.read();
  await runtime.backend!.call("approvalSettings.save", {
    operationId: crypto.randomUUID(),
    expectedRevision: settings.revision,
    config: {
      ...settings.config,
      engine: "llm",
      profileId: "profile",
      model: "approval",
      maxRetries: 0,
    },
  });
  const saved = await runtime.configuration!.load();
  const profiles = structuredClone(saved.profiles);
  profiles[0].models[0].capabilities = { toolUse };
  await runtime.configuration!.save(profiles, saved.revision);
}
const manual = (id: string) =>
  until(
    () => read(id),
    (task) =>
      task.status === "waitingApproval" && task.approval?.phase === "manual"
  );
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-approval-policy-"));
  requests = [];
  reply = async () => jev();
  invoke = vi.fn((args) => args);
  const send: LlmTransport["send"] = async (request, options) => {
    requests.push(request);
    const value = await reply(request, options.signal!);
    return {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: (async function* () {
        yield new TextEncoder().encode(JSON.stringify(value));
      })(),
    };
  };
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: () => ({ send, dispose() {} }),
  });
  await tools().initialize();
  await runtime.backend!.registry.register({
    id: "approval-fixture",
    name: "Fixture",
    methods: [
      {
        metadata: {
          name: "echo",
          description: "Read one requested note",
          agentCallable: true,
          returnType: "object",
          parameters: [{ name: "count", type: "number", defaultValue: 3 }],
        },
        invoke,
      },
      {
        metadata: {
          name: "permission",
          description: "Protected operation",
          approval: "always",
          agentCallable: true,
          returnType: "object",
          parameters: [],
        },
        async invoke(_args, context) {
          await context.requestApproval(
            {
              kind: "permission",
              title: "Allow protected operation",
              details: { path: "note.txt" },
            },
            context.signal
          );
          return invoke({ permission: true });
        },
      },
    ],
  });
  await configure();
});
afterEach(async () => {
  await runtime.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
it("applies saved concurrency changes to queued reviews immediately and preserves in-flight work", async () => {
  const saveLimit = async (maxConcurrency: number) => {
    const snapshot = await runtime.backend!.approvalSettings.read();
    return runtime.backend!.call("approvalSettings.save", {
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.revision,
      config: { ...snapshot.config, maxConcurrency },
    });
  };
  await saveLimit(1);
  const gates: Array<ReturnType<typeof deferred<unknown>>> = [];
  reply = async () => {
    const gate = deferred<unknown>();
    gates.push(gate);
    return gate.promise;
  };
  const tasks = [];
  for (let count = 0; count < 4; count++)
    tasks.push(await submit("echo", { count }));
  for (const task of tasks) {
    await until(
      () => read(task.id),
      (value) => value.approval?.phase === "arbitrating"
    );
  }
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  await saveLimit(3);
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  await saveLimit(1);
  gates[0].resolve(jev());
  gates[1].resolve(jev());
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  expect(requests).toHaveLength(3);
  gates[2].resolve(jev());
  await vi.waitFor(() => expect(requests).toHaveLength(4));
  gates[3].resolve(jev());
  const results = await Promise.all(tasks.map((task) => terminal(task.id)));
  expect(results.every((task) => task.status === "completed")).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(4);
});

it.each(["jev", "llm"] as const)(
  "uses the saved %s engine and effective arguments, persists audit before invoking, and replays receipts without another review",
  async (engine) => {
    if (engine === "llm") {
      await selectLlmEngine();
      reply = async () => llm();
    }
    invoke.mockImplementation(async (args) => {
      const storage = new NodeToolRuntimeStorage(root);
      try {
        const records = (await storage.read()) as ToolRuntimeState;
        expect(records.tasks[0].snapshot.approval).toMatchObject({
          status: "approved",
          audit: { origin: engine },
        });
      } finally {
        await storage.close();
      }
      return args;
    });
    const receipt = await submit("echo", { count: "8" });
    const result = await terminal(receipt.id);
    expect(result).toMatchObject({
      status: "completed",
      result: { count: 8 },
      approvalOrigin: engine,
      approval: {
        status: "approved",
        policyOwner: "backend",
        audit: { origin: engine, arbiter: { engine, action: "approve" } },
      },
    });
    const body = requests[0].body;
    expect(JSON.stringify(body)).toContain("Read the requested note");
    expect(JSON.stringify(body)).toContain("8");
    const replay = await tools().submitOwnedAgent(
      {
        operationId: receipt.operationId,
        toolId: receipt.toolId,
        method: receipt.method,
        args: { count: "8" },
        agent: { id: "agent" },
      },
      receipt.owner!,
      "Changed message"
    );
    expect(replay.id).toBe(receipt.id);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
  }
);
it.each(["jev", "llm"] as const)(
  "passes branch-scoped multi-turn evidence through the saved %s policy",
  async (engine) => {
    if (engine === "llm") {
      await selectLlmEngine();
      reply = async () => llm();
    }
    const conversation = {
      userMessages: [
        {
          messageId: "goal",
          text: "Read the requested note, then verify it locally",
        },
        { messageId: "continue", text: "Continue" },
      ],
      recentActivity: [
        {
          messageId: "result",
          source: "tool" as const,
          text: "The requested note was found",
        },
      ],
      omittedUserMessages: 0,
    };
    const receipt = await tools().submitOwnedAgent(
      {
        operationId: crypto.randomUUID(),
        toolId: "approval-fixture",
        method: "echo",
        args: { count: "8" },
        agent: { id: "agent" },
      },
      {
        kind: "chatGeneration",
        sessionId: "session",
        generationId: "generation",
      },
      "Continue",
      undefined,
      conversation
    );
    conversation.userMessages[0].text = "Changed after submission";
    expect(await terminal(receipt.id)).toMatchObject({
      status: "completed",
      approvalOrigin: engine,
    });
    const body = requests[0].body as {
      kind: string;
      value: { state?: unknown; messages?: Array<{ content: string }> };
    };
    const state =
      engine === "jev"
        ? body.value.state
        : JSON.parse(body.value.messages![1].content);
    expect(state).toMatchObject({
      args: { count: 8 },
      conversation: {
        userMessages: [
          {
            messageId: "goal",
            text: "Read the requested note, then verify it locally",
          },
          { messageId: "continue", text: "Continue" },
        ],
        recentActivity: conversation.recentActivity,
      },
    });
  }
);

it("persists model denial and prevents the invocation", async () => {
  reply = async () => jev("deny");
  const task = await terminal((await submit()).id);
  expect(task).toMatchObject({
    status: "failed",
    error: {
      code: "APPROVAL_DENIED",
      message: expect.stringContaining(task.approval!.arbitrationReason!),
    },
    approval: {
      status: "denied",
      audit: { origin: "jev", arbiter: { action: "deny" } },
    },
  });
  expect(invoke).not.toHaveBeenCalled();
});
it.each(["jev", "llm"] as const)(
  "persists insufficient evidence from %s for manual review without executing",
  async (engine) => {
    if (engine === "llm") await selectLlmEngine();
    reply = async () => {
      if (engine === "jev") {
        const response = jev();
        response.answers = {
          ...response.answers,
          evidence: {
            type: "choice",
            choice: "missing_scope",
            confidence: 0.99,
            probabilities: {},
          },
        } as typeof response.answers;
        return response;
      }
      const response = llm();
      const content = JSON.parse(response.choices[0].message.content!);
      content.assessment.evidence = "missing_scope";
      content.reason = "Missing the target path authorized by the user";
      response.choices[0].message.content = JSON.stringify(content);
      return response;
    };
    const task = await manual((await submit()).id);
    expect(task.approval).toMatchObject({
      status: "pending",
      arbitrationReason: expect.stringContaining("判断依据不足"),
      audit: { arbiter: { assessment: { evidence: "missing_scope" } } },
    });
    expect(invoke).not.toHaveBeenCalled();
    await tools().resolveApproval({
      taskId: task.id,
      approvalId: task.approval!.id,
      decision: "approve",
    });
    expect(await terminal(task.id)).toMatchObject({
      status: "completed",
      approval: {
        audit: {
          origin: "manual",
          arbiter: { assessment: { evidence: "missing_scope" } },
        },
      },
    });
  }
);
it("collects a tool-only LLM approval through the production request path before executing", async () => {
  await selectLlmEngine(true);
  reply = async () => llm("approve", true);
  const task = await terminal((await submit()).id);
  expect(task).toMatchObject({
    status: "completed",
    approval: {
      audit: {
        origin: "llm",
        arbiter: { llm: { action: "approve", reason: "Fixture assessment" } },
      },
    },
  });
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toMatchObject({
    kind: "json",
    value: {
      tools: [
        {
          type: "function",
          function: {
            name: "submit_tool_approval",
            parameters: {
              additionalProperties: false,
              required: [
                "action",
                "riskLevel",
                "matchesUserIntent",
                "explicitlyAuthorized",
                "reason",
                "assessment",
              ],
            },
          },
        },
      ],
      tool_choice: {
        type: "function",
        function: { name: "submit_tool_approval" },
      },
      parallel_tool_calls: false,
    },
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    { count: 3 },
    expect.anything()
  );
});
it.each([{ matchesUserIntent: "true" }, { riskLevel: "high" }])(
  "escalates invalid or contradictory tool approvals without executing: %j",
  async (changes) => {
    await selectLlmEngine(true);
    reply = async () => {
      const response = llm("approve", true);
      const call = response.choices[0].message.tool_calls![0];
      call.function.arguments = JSON.stringify({
        ...JSON.parse(call.function.arguments),
        ...changes,
      });
      return response;
    };
    const task = await manual((await submit()).id);
    expect(task.approval?.audit?.arbiter?.action).toBe("escalate");
    expect(invoke).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  }
);
it.each(["approve", "deny"] as const)(
  "keeps LLM denial pending for a human %s decision with its reason and evidence",
  async (decision) => {
    await selectLlmEngine(true);
    reply = async () => llm("deny", true);
    const task = await manual((await submit()).id);
    expect(invoke).not.toHaveBeenCalled();
    expect(task.approval).toMatchObject({
      status: "pending",
      arbitrationReason: expect.stringContaining("Fixture assessment"),
      audit: {
        origin: "manual",
        arbiter: {
          engine: "llm",
          action: "escalate",
          llm: { action: "deny", reason: "Fixture assessment" },
        },
      },
    });
    expect((await tools().listApprovals()).map((item) => item.id)).toContain(
      task.id
    );
    await tools().resolveApproval({
      taskId: task.id,
      approvalId: task.approval!.id,
      decision,
    });
    expect(await terminal(task.id)).toMatchObject({
      status: decision === "approve" ? "completed" : "failed",
      approval: {
        status: decision === "approve" ? "approved" : "denied",
        audit: { origin: "manual", arbiter: { llm: { action: "deny" } } },
      },
    });
    expect(invoke).toHaveBeenCalledTimes(decision === "approve" ? 1 : 0);
    expect(requests).toHaveLength(1);
  }
);
it("keeps forced domain permission manual in gray-zone mode, with no model request", async () => {
  const receipt = await submit("permission"),
    task = await manual(receipt.id);
  expect(requests).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalled();
  await tools().resolveApproval({
    taskId: task.id,
    approvalId: task.approval!.id,
    decision: "approve",
  });
  expect(await terminal(task.id)).toMatchObject({
    status: "completed",
    approvalOrigin: "manual",
  });
});
it.each([
  {
    method: "shell",
    executable: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    argv: ["-NoProfile", "-Command", "git diff --stat"],
    script: "git diff --stat",
  },
  {
    method: "run",
    executable: "C:/Program Files/Bun/bunx.exe",
    argv: ["vitest", "run"],
  },
  {
    method: "shell_session",
    executable: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    argv: [],
    script: "Remove-Item -Recurse -Force ./.tmp/build",
  },
  {
    method: "run_js",
    executable: "/usr/bin/bun",
    argv: ["--eval", "await Bun.write('notes.txt', 'ok')"],
    script: "await Bun.write('notes.txt', 'ok')",
  },
])(
  "sends $method permission reviews to JEV with full execution context in aggressive mode",
  async ({ method, executable, argv, script }) => {
    const task = await manual((await submit("permission")).id);
    const agent = (await runtime.backend!.agents.get("agent"))!;
    agent.toolCallConfig!.decisionArbitration!.mode = "aggressive";
    const prompt = {
      kind: "permission" as const,
      title: "运行本机 Shell 脚本",
      details: {
        executable,
        args: argv,
        ...(script ? { shell: "pwsh", script } : {}),
        cwd: "E:/project",
      },
    };
    const policy = new BackendToolApprovalPolicy(root, () => runtime.models);
    const decision = await policy.review(
      {
        task: { ...task, toolId: "process", method },
        prompt,
        admission: {
          ...admitAgentSnapshot(agent),
          recentUserMessage: "Review the working changes",
        },
      },
      AbortSignal.timeout(8000)
    );
    expect(decision).toMatchObject({ action: "approve", engine: "jev" });
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toMatchObject({
      kind: "json",
      value: { state: { args: prompt.details } },
    });
  }
);
it("escalates malformed model output, exposes a durable manual request and preserves model evidence after human settlement and restart", async () => {
  reply = async () => ({ model: "approval", answers: {}, usage: {} });
  const receipt = await submit(),
    task = await manual(receipt.id);
  expect(await tools().listApprovals()).toHaveLength(1);
  expect(task.approval!.audit?.arbiter).toMatchObject({
    action: "escalate",
    model: "approval",
  });
  await tools().resolveApproval({
    taskId: task.id,
    approvalId: task.approval!.id,
    decision: "approve",
  });
  const result = await terminal(task.id);
  expect(result.approval?.audit).toMatchObject({
    origin: "manual",
    arbiter: { action: "escalate", model: "approval" },
  });
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  expect((await read(task.id)).approval?.audit).toEqual(result.approval?.audit);
});
it("keeps AI review out of manual observers and rejects premature decisions; cancellation drains late model results without invoking", async () => {
  const gate = deferred<unknown>();
  reply = () => gate.promise;
  const receipt = await submit();
  const task = await until(
    () => read(receipt.id),
    (task) => task.approval?.phase === "arbitrating" && requests.length > 0
  );
  const onApproval = vi.fn(async () => undefined);
  const client = createBackendToolsClient({
    call: (method, payload) => runtime.backend!.call(method, payload) as never,
  });
  const observation = client.waitForTask(task.id, { onApproval });
  expect(await tools().listApprovals()).toEqual([]);
  await expect(
    tools().resolveApproval({
      taskId: task.id,
      approvalId: task.approval!.id,
      decision: "approve",
    })
  ).rejects.toMatchObject({ code: "APPROVAL_ARBITRATING" });
  await tools().cancel(task.id);
  gate.resolve(jev());
  await tools().cancelAndDrain(task.id);
  expect(await observation).toMatchObject({
    status: "cancelled",
    approval: { status: "expired" },
  });
  expect(onApproval).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
it("starts the configured manual deadline after escalation, expires it in the backend and keeps the model evidence", async () => {
  await write("llm-chat/chat-settings.json", {
    uiPreferences: {
      toolApprovalTimeoutEnabled: true,
      toolApprovalTimeoutSeconds: 5,
    },
  });
  const gate = deferred<unknown>();
  reply = () => gate.promise;
  const receipt = await submit();
  await until(
    () => read(receipt.id),
    (task) => task.approval?.phase === "arbitrating" && requests.length > 0
  );
  await new Promise((done) => setTimeout(done, 60));
  expect((await read(receipt.id)).approval?.expiresAt).toBeUndefined();
  gate.resolve({ model: "approval", answers: {}, usage: {} });
  const task = await terminal(receipt.id);
  expect(task).toMatchObject({
    status: "failed",
    error: { code: "APPROVAL_TIMEOUT" },
    approval: {
      status: "denied",
      audit: { origin: "timeout", arbiter: { action: "escalate" } },
    },
  });
  expect(
    task.approval!.expiresAt! - task.approval!.requestedAt
  ).toBeGreaterThan(60);
  expect(invoke).not.toHaveBeenCalled();
});
it("shares escalation cooldown across model scopes and keeps each manual request independent", async () => {
  reply = async () => ({ model: "approval", answers: {}, usage: {} });
  const first = await manual((await submit()).id);
  const second = await manual((await submit()).id);
  expect(requests).toHaveLength(1);
  expect(second.approval?.arbitrationReason).toContain("同一请求");
  await tools().resolveApproval({
    taskId: first.id,
    approvalId: first.approval!.id,
    decision: "approve",
  });
  await tools().resolveApproval({
    taskId: second.id,
    approvalId: second.approval!.id,
    decision: "deny",
  });
  expect(await terminal(first.id)).toMatchObject({ status: "completed" });
  expect(await terminal(second.id)).toMatchObject({
    status: "failed",
    error: { code: "APPROVAL_DENIED" },
  });
  expect(invoke).toHaveBeenCalledTimes(1);
});
it("uses rule approval ahead of AI, and retains the frontend policy path for unowned compatibility calls", async () => {
  const agent = (await runtime.backend!.agents.get("agent"))!;
  agent.toolCallConfig!.defaultAutoApprove = true;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent,
  });
  const result = await terminal((await submit()).id);
  expect(result).toMatchObject({ status: "completed", approvalOrigin: "rule" });
  expect(requests).toHaveLength(0);
  agent.toolCallConfig!.defaultAutoApprove = false;
  const updated = (await runtime.backend!.agents.get("agent"))!;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: updated.repositoryRevision!,
    agent,
  });
  const receipt = await tools().submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "approval-fixture",
    method: "echo",
    args: {},
    agent: { id: "agent" },
  });
  const pending = await until(
    () => read(receipt.id),
    (task) => task.status === "waitingApproval"
  );
  expect(pending.approval?.policyOwner).toBeUndefined();
  expect(requests).toHaveLength(0);
  await tools().resolveApproval({
    taskId: pending.id,
    approvalId: pending.approval!.id,
    decision: "deny",
  });
  await terminal(pending.id);
});
