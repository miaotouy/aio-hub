// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { createToolFixture, deferred, until } from "./fixture";
import type {
  ToolAgentTaskCommand,
  ToolTaskSnapshot,
  ToolArguments,
} from "../../../shared/runtime/tools";
import { createBackendToolsClient } from "../../../shared/runtime/tool-client";
import type { ToolMethod } from "../types";
import type { ToolAgentPolicy } from "../agent-policy";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";

const policy = (extra: Partial<ToolAgentPolicy> = {}): ToolAgentPolicy => ({
  enabled: true,
  mode: "auto",
  toolToggles: {},
  autoApproveTools: {},
  defaultToolEnabled: true,
  defaultAutoApprove: true,
  timeout: 1000,
  ...extra,
});
const command = (
  f: ReturnType<typeof createToolFixture>,
  extra: Partial<ToolAgentTaskCommand> & { policy?: ToolAgentPolicy } = {}
): ToolAgentTaskCommand => {
  const { policy: config = policy(), ...fields } = extra;
  const saved = f.saveAgent({
    toolCallConfig: { ...DEFAULT_TOOL_CALL_CONFIG, ...config },
  });
  return {
    operationId: crypto.randomUUID(),
    toolId: "test",
    method: "echo",
    args: {},
    agent: { id: saved.id, expectedRevision: saved.repositoryRevision },
    ...fields,
  };
};
const fixtures: ReturnType<typeof createToolFixture>[] = [];
function setup(...methods: ToolMethod[]) {
  const invoke = vi.fn((args) => args);
  const fixture = createToolFixture({
    id: "test",
    name: "Test",
    defaultSettings: { count: 1, label: "domain" },
    methods: [
      {
        metadata: {
          name: "echo",
          agentCallable: true,
          returnType: "object",
          parameters: [
            { name: "count", type: "number" },
            { name: "flag", type: "boolean", defaultValue: false },
            { name: "items", type: "array" },
            { name: "options", type: "object" },
          ],
        },
        invoke,
      },
      {
        metadata: {
          name: "private",
          agentCallable: false,
          returnType: "object",
          parameters: [],
        },
        invoke,
      },
      ...methods,
    ],
  });
  fixtures.push(fixture);
  return { ...fixture, invoke };
}
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.runtime.shutdown();
});
const snapshot = async (fixture: ReturnType<typeof setup>, id: string) =>
  (await fixture.client.read(id)).snapshot;
const waiting = (fixture: ReturnType<typeof setup>, id: string) =>
  until(
    () => snapshot(fixture, id),
    (task) => task.status === "waitingApproval"
  );
const approve = (fixture: ReturnType<typeof setup>, task: ToolTaskSnapshot) =>
  fixture.client.resolveApproval({
    taskId: task.id,
    approvalId: task.approval!.id,
    decision: "approve",
  });

describe("backend Agent admission and observer contracts", () => {
  it("resolves legacy zero timeouts to the default execution budget", async () => {
    const f = setup({
      metadata: {
        name: "budget",
        agentCallable: true,
        parameters: [],
        returnType: "number",
      },
      invoke: (_args, context) => context.timeoutMs!,
    });
    const receipt = await f.client.submitAgent(
      command(f, {
        method: "budget",
        policy: policy({ timeout: 0 }),
      })
    );
    expect(await f.client.waitForTask(receipt.id)).toMatchObject({
      status: "completed",
      result: DEFAULT_TOOL_CALL_CONFIG.timeout,
    });
  });

  it("requires manual approval for a legacy Agent without the default auto-approval field", async () => {
    const f = setup();
    const saved = f.saveAgent({
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        defaultToolEnabled: true,
        mode: "auto",
      },
    });
    delete (saved.toolCallConfig as Partial<typeof DEFAULT_TOOL_CALL_CONFIG>)
      .defaultAutoApprove;
    f.agents.set(saved.id, saved);
    const receipt = await f.client.submitAgent({
      operationId: crypto.randomUUID(),
      toolId: "test",
      method: "echo",
      args: {},
      agent: { id: saved.id },
    });
    const task = await waiting(f, receipt.id);
    expect(task.status).toBe("waitingApproval");
    expect(f.invoke).not.toHaveBeenCalled();
    await approve(f, task);
    await until(
      () => snapshot(f, receipt.id),
      (value) => value.status === "completed"
    );
    expect(f.invoke).toHaveBeenCalledTimes(1);
    expect(saved.toolCallConfig).not.toHaveProperty("defaultAutoApprove");
  });

  it("enforces callable methods, bindings and typed protocol args before admission", async () => {
    const f = setup();
    await expect(
      f.client.submitAgent(command(f, { method: "private" }))
    ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
    await expect(
      f.client.submitAgent(
        command(f, { policy: policy({ toolToggles: { test: false } }) })
      )
    ).rejects.toMatchObject({ code: "AGENT_TOOL_DISABLED" });
    await expect(
      f.client.submitAgent(
        command(f, { policy: policy({ methodToggles: { test_echo: false } }) })
      )
    ).rejects.toMatchObject({ code: "AGENT_METHOD_DISABLED" });
    for (const args of [
      { count: "NaN" },
      { flag: "yes" },
      { items: "{}" },
      { options: "[]" },
    ] as ToolArguments[])
      await expect(
        f.client.submitAgent(command(f, { args }))
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    expect(await f.client.listTasks()).toEqual([]);
    expect(f.invoke).not.toHaveBeenCalled();
  });

  it("captures effective settings for approval and invocation, with immutable idempotent policy", async () => {
    const f = setup();
    const settings = await f.client.getSettings();
    await f.client.saveSettings({
      revision: settings.revision,
      tools: {
        test: { enabled: true, settings: { count: 2, label: "global" } },
      },
    });
    const input = command(f, {
      args: {
        count: "4",
        flag: "true",
        items: "[1,2]",
        options: '{"key":"value"}',
      },
      policy: policy({ mode: "manual", toolSettings: { test: { count: 3 } } }),
    });
    const task = await f.client.submitAgent(input);
    const pending = await waiting(f, task.id);
    expect(pending.approval).toMatchObject({
      kind: "tool",
      details: {
        args: {
          count: 4,
          label: "global",
          flag: true,
          items: [1, 2],
          options: { key: "value" },
        },
      },
    });
    const current = await f.client.getSettings();
    await f.client.saveSettings({
      revision: current.revision,
      tools: { test: { enabled: true, settings: { label: "changed" } } },
    });
    expect((await f.client.submitAgent(input)).id).toBe(task.id);
    await expect(
      f.client.submitAgent({
        ...input,
        agent: {
          ...input.agent,
          expectedRevision: input.agent.expectedRevision! + 1,
        },
      })
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    await expect(f.client.submit(input)).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
    await approve(f, pending);
    const done = await f.client.waitForTask(task.id);
    expect(done).toMatchObject({
      status: "completed",
      approvalOrigin: "manual",
      result: pending.approval!.details.args,
    });
    expect(f.invoke).toHaveBeenCalledTimes(1);
  });

  it("captures command identity and arguments before admission yields", async () => {
    const f = setup();
    await f.ready;
    const input = command(f, { args: { count: 4 } });
    const retry = structuredClone(input);
    const pending = f.runtime.submitAgent(input);
    input.args.count = 99;
    input.agent.id = "changed-before-acceptance";
    const receipt = await pending;
    expect(await f.client.waitForTask(receipt.id)).toMatchObject({
      status: "completed",
      result: { count: 4 },
    });
    expect((await f.client.submitAgent(retry)).id).toBe(receipt.id);
  });

  it("keeps explicit user protocol calls typed, callable-only and subject to domain permissions", async () => {
    const effect = vi.fn();
    const f = setup({
      metadata: {
        name: "write",
        agentCallable: true,
        approval: "always",
        parameters: [],
        returnType: "string",
      },
      async invoke(args, context) {
        await context.requestApproval(
          { kind: "permission", title: "Write", details: args },
          context.signal
        );
        effect();
        return "written";
      },
    });
    const userCommand = {
      operationId: crypto.randomUUID(),
      toolId: "test",
      method: "echo",
      args: { count: "4", flag: "true" },
    };
    const receipt = await f.client.submitUser(userCommand);
    expect(await f.client.waitForTask(receipt.id)).toMatchObject({
      caller: "user",
      status: "completed",
      result: { count: 4, flag: true },
    });
    expect((await f.client.submitUser(userCommand)).id).toBe(receipt.id);
    await expect(
      f.client.submitAgent({ ...userCommand, agent: { id: "unknown-agent" } })
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    await expect(
      f.client.submitUser({
        ...userCommand,
        operationId: crypto.randomUUID(),
        method: "private",
      })
    ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
    const write = await f.client.submitUser({
      ...userCommand,
      operationId: crypto.randomUUID(),
      method: "write",
      args: {},
    });
    const permission = await waiting(f, write.id);
    expect(permission.approval?.kind).toBe("permission");
    await f.client.resolveApproval({
      taskId: write.id,
      approvalId: permission.approval!.id,
      decision: "deny",
    });
    expect((await f.client.waitForTask(write.id)).error?.code).toBe(
      "APPROVAL_DENIED"
    );
    expect(effect).not.toHaveBeenCalled();
  });

  it("suspends the execution deadline while awaiting routine and domain decisions", async () => {
    const f = setup({
      defaultTimeoutMs: 80,
      metadata: {
        name: "twoPrompts",
        agentCallable: true,
        returnType: "string",
        parameters: [],
      },
      async invoke(_args, context) {
        await context.requestApproval(
          { kind: "permission", title: "Confirm resource", details: {} },
          context.signal
        );
        return "done";
      },
    });
    const receipt = await f.client.submitAgent(
      command(f, {
        method: "twoPrompts",
        policy: policy({ mode: "manual", timeout: 80 }),
      })
    );
    const routine = await waiting(f, receipt.id);
    await new Promise((resolve) => setTimeout(resolve, 130));
    expect((await snapshot(f, receipt.id)).status).toBe("waitingApproval");
    await approve(f, routine);
    const permission = await until(
      () => snapshot(f, receipt.id),
      (task) =>
        task.approval?.id !== routine.approval!.id &&
        task.status === "waitingApproval"
    );
    await new Promise((resolve) => setTimeout(resolve, 130));
    await approve(f, permission);
    expect((await f.client.waitForTask(receipt.id)).status).toBe("completed");
  });

  it("expires routine approval on service disable without invoking the method", async () => {
    const f = setup();
    const receipt = await f.client.submitAgent(
      command(f, { policy: policy({ mode: "manual" }) })
    );
    const pending = await waiting(f, receipt.id);
    const settings = await f.client.getSettings();
    await f.client.saveSettings({
      revision: settings.revision,
      tools: { test: { enabled: false, settings: {} } },
    });
    const done = await f.client.waitForTask(receipt.id);
    expect(done).toMatchObject({
      status: "failed",
      approval: { status: "expired" },
    });
    expect(f.invoke).not.toHaveBeenCalled();
    await expect(approve(f, pending)).rejects.toMatchObject({
      code: "APPROVAL_CONFLICT",
    });
  });

  it("auto-approval rules still require an explicit domain permission and denial prevents effects", async () => {
    const effect = vi.fn();
    const f = setup({
      metadata: {
        name: "write",
        approval: "always",
        agentCallable: true,
        parameters: [],
        returnType: "string",
      },
      async invoke(args, context) {
        await context.requestApproval(
          { kind: "permission", title: "Write", details: args },
          context.signal
        );
        effect();
        return "written";
      },
    });
    const receipt = await f.client.submitAgent(
      command(f, {
        method: "write",
        policy: policy({ autoApproveMethods: { test_write: true } }),
      })
    );
    const pending = await waiting(f, receipt.id);
    expect(pending.approval?.kind).toBe("permission");
    await f.client.resolveApproval({
      taskId: receipt.id,
      approvalId: pending.approval!.id,
      decision: "deny",
    });
    expect((await f.client.waitForTask(receipt.id)).error?.code).toBe(
      "APPROVAL_DENIED"
    );
    expect(effect).not.toHaveBeenCalled();
  });

  it("detaching during approval preserves accepted work for a new observer", async () => {
    const f = setup();
    const input = command(f, { policy: policy({ mode: "manual" }) });
    const receipt = await f.client.submitAgent(input);
    const controller = new AbortController();
    const shown = deferred<AbortSignal>();
    const observation = f.client.waitForTask(receipt.id, {
      signal: controller.signal,
      onApproval: async (_task, signal) => {
        shown.resolve(signal);
        return new Promise(() => {});
      },
    });
    const rejected = expect(observation).rejects.toThrow();
    const promptSignal = await shown.promise;
    controller.abort(new Error("window closed"));
    await rejected;
    expect(promptSignal.aborted).toBe(true);
    expect((await snapshot(f, receipt.id)).status).toBe("waitingApproval");
    expect((await f.client.submitAgent(input)).id).toBe(receipt.id);
    expect(
      (
        await f.client.waitForTask(receipt.id, {
          onApproval: async () => "approve",
        })
      ).status
    ).toBe("completed");
    expect(f.invoke).toHaveBeenCalledTimes(1);
  });

  it("invalidates stale prompt callbacks when a second window settles the request", async () => {
    const f = setup();
    const receipt = await f.client.submitAgent(
      command(f, { policy: policy({ mode: "manual" }) })
    );
    const shown = deferred<AbortSignal>();
    const lateDecision = deferred<"deny">();
    const first = f.client.waitForTask(receipt.id, {
      onApproval: async (_task, signal) => {
        shown.resolve(signal);
        return lateDecision.promise;
      },
    });
    const signal = await shown.promise;
    const second = createBackendToolsClient(f.transport);
    const result = await second.waitForTask(receipt.id, {
      onApproval: async () => "approve",
    });
    expect(result.status).toBe("completed");
    expect((await first).status).toBe("completed");
    expect(signal.aborted).toBe(true);
    lateDecision.resolve("deny");
    await Promise.resolve();
    expect((await snapshot(f, receipt.id)).approval?.status).toBe("approved");
    expect(f.invoke).toHaveBeenCalledTimes(1);
  });

  it("reconciles conflicting window decisions by reading the authoritative task", async () => {
    const f = setup();
    const receipt = await f.client.submitAgent(
      command(f, { policy: policy({ mode: "manual" }) })
    );
    const barrier = deferred();
    let arrivals = 0;
    const decide = async (choice: "approve" | "deny") => {
      if (++arrivals === 2) barrier.resolve();
      await barrier.promise;
      return choice;
    };
    const results = await Promise.all([
      f.client.waitForTask(receipt.id, { onApproval: () => decide("approve") }),
      f.client.waitForTask(receipt.id, { onApproval: () => decide("deny") }),
    ]);
    expect(results[0]).toMatchObject({
      id: results[1].id,
      status: results[1].status,
      approval: results[1].approval,
    });
    expect(f.invoke.mock.calls.length).toBe(
      results[0].status === "completed" ? 1 : 0
    );
  });
});
