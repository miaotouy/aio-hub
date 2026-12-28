// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { createToolFixtureWithPolicy, deferred, until } from "./fixture";
import type {
  ToolApprovalPolicy,
  ToolApprovalReview,
} from "../approval-policy";
import type { ArbiterDecision } from "../../../services/decision-arbiter/types";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "../../../services/decision-arbiter/types";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import { BackendToolRuntime } from "../runtime";
import { BackendToolRegistry } from "../registry";
const fixtures: ReturnType<typeof createToolFixtureWithPolicy>[] = [];
function setup(policy: ToolApprovalPolicy) {
  const invoke = vi.fn(() => "executed");
  const fixture = createToolFixtureWithPolicy(policy, {
    id: "fixture",
    name: "Fixture",
    methods: [
      {
        metadata: {
          name: "run",
          description: "Run fixture",
          agentCallable: true,
          returnType: "string",
          parameters: [],
        },
        invoke,
      },
      {
        metadata: {
          name: "permission",
          description: "Request domain permission",
          approval: "always",
          agentCallable: true,
          returnType: "string",
          parameters: [],
        },
        async invoke(_args, context) {
          await context.requestApproval(
            {
              kind: "permission",
              title: "Access file",
              details: { path: "note.txt" },
            },
            context.signal,
            true
          );
          return invoke();
        },
      },
    ],
  });
  fixtures.push(fixture);
  const saved = fixture.saveAgent({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      defaultToolEnabled: true,
      defaultAutoApprove: false,
      decisionArbitration: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
      },
    },
  });
  const submit = (method = "run") =>
    fixture.runtime.submitOwnedAgent(
      {
        operationId: crypto.randomUUID(),
        toolId: "fixture",
        method,
        args: {},
        agent: { id: saved.id },
      },
      {
        kind: "chatGeneration",
        sessionId: "session",
        generationId: "generation",
      },
      "Accepted user intent"
    );
  return { ...fixture, saved, invoke, submit };
}
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    fixture.storage.fail = false;
    await fixture.runtime.shutdown();
  }
});
it.each(["run", "permission"])(
  "switches %s from no approval to saved manual policy and then to rules",
  async (method) => {
    const review = vi.fn<ToolApprovalPolicy["review"]>().mockResolvedValue({
      action: "approve",
      engine: "llm",
      reason: "Accepted",
      audit: null,
    });
    const getManualTimeout = vi.fn(async () => 1000);
    const f = setup({ review, getManualTimeout });
    const config = {
      ...f.saved.toolCallConfig!,
      mode: "manual" as const,
      approveAll: true,
      defaultAutoApprove: true,
    };
    f.saveAgent({ ...f.saved, toolCallConfig: config });
    const receipt = await f.submit(method);
    const completed = await f.client.waitForTask(receipt.id, {
      signal: AbortSignal.timeout(3000),
    });
    expect(completed).toMatchObject({
      status: "completed",
      result: "executed",
    });
    if (method === "permission")
      expect(completed.approval).toMatchObject({
        status: "approved",
        audit: { origin: "rule" },
      });
    expect(review).not.toHaveBeenCalled();
    expect(getManualTimeout).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenCalledOnce();

    f.saveAgent({
      ...f.saved,
      toolCallConfig: {
        ...config,
        approveAll: false,
      },
    });
    const pending = await f.submit(method);
    await until(
      () => f.runtime.listApprovals(),
      (tasks) => tasks.some((task) => task.id === pending.id)
    );
    expect(review).not.toHaveBeenCalled();
    expect(f.invoke).toHaveBeenCalledOnce();
    f.saveAgent({
      ...f.saved,
      toolCallConfig: {
        ...config,
        mode: "auto",
        approveAll: false,
        defaultAutoApprove: false,
      },
    });
    const waiting = (await f.runtime.read(pending.id)).snapshot;
    expect(waiting.approval?.phase).toBe("manual");
    await f.runtime.resolveApproval({
      taskId: pending.id,
      approvalId: waiting.approval!.id,
      decision: "approve",
    });
    expect(await f.client.waitForTask(pending.id)).toMatchObject({
      status: "completed",
    });
    expect(f.invoke).toHaveBeenCalledTimes(2);

    const auto = await f.submit(method);
    if (method === "permission") {
      const tasks = await until(
        () => f.runtime.listApprovals(),
        (tasks) => tasks.some((task) => task.id === auto.id)
      );
      const manual = tasks.find((task) => task.id === auto.id)!;
      expect(manual.approval?.phase).toBe("manual");
      expect(review).not.toHaveBeenCalled();
      await f.runtime.resolveApproval({
        taskId: auto.id,
        approvalId: manual.approval!.id,
        decision: "approve",
      });
    }
    expect(
      await f.client.waitForTask(auto.id, { signal: AbortSignal.timeout(3000) })
    ).toMatchObject({
      status: "completed",
      approvalOrigin: method === "run" ? "llm" : "manual",
    });
    expect(review).toHaveBeenCalledTimes(method === "run" ? 1 : 0);
  }
);
it("cancels the old timer, renews changed durations and times out using the latest manual policy", async () => {
  let timeout: number | null = null;
  const f = setup({
    getManualTimeout: async () => timeout,
    review: async () => ({
      action: "escalate",
      reason: "Review manually",
      audit: null,
    }),
  });
  const task = await f.submit();
  await until(
    () => f.runtime.listApprovals(),
    (tasks) => tasks.length === 1
  );
  vi.useFakeTimers();
  try {
    timeout = 10000;
    await f.runtime.refreshApprovalTimeouts();
    await vi.advanceTimersByTimeAsync(5000);
    timeout = null;
    await f.runtime.refreshApprovalTimeouts();
    await vi.advanceTimersByTimeAsync(10000);
    expect((await f.runtime.read(task.id)).snapshot.status).toBe(
      "waitingApproval"
    );
    timeout = 10000;
    await f.runtime.refreshApprovalTimeouts();
    await vi.advanceTimersByTimeAsync(9000);
    timeout = 20000;
    await f.runtime.refreshApprovalTimeouts();
    await vi.advanceTimersByTimeAsync(10000);
    expect((await f.runtime.read(task.id)).snapshot.status).toBe(
      "waitingApproval"
    );
    await vi.advanceTimersByTimeAsync(10000);
    await vi.waitFor(async () => {
      expect((await f.runtime.read(task.id)).snapshot).toMatchObject({
        status: "failed",
        error: { code: "APPROVAL_TIMEOUT" },
        approvalOrigin: "timeout",
      });
    });
    expect(f.invoke).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
it("still expires manual approval when its timer wakes just before the deadline", async () => {
  let timeout: number | null = null;
  const f = setup({
    getManualTimeout: async () => timeout,
    review: async () => ({
      action: "escalate",
      reason: "Review manually",
      audit: null,
    }),
  });
  const task = await f.submit();
  await until(
    () => f.runtime.listApprovals(),
    (tasks) => tasks.length === 1
  );
  vi.useFakeTimers();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    timeout = 1000;
    await f.runtime.refreshApprovalTimeouts();
    clock.mockReturnValue(now + 999);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await f.runtime.read(task.id)).snapshot.status).toBe(
      "waitingApproval"
    );
    clock.mockReturnValue(now + 1000);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(async () => {
      expect((await f.runtime.read(task.id)).snapshot).toMatchObject({
        status: "failed",
        error: { code: "APPROVAL_TIMEOUT" },
        approvalOrigin: "timeout",
      });
    });
    expect(f.invoke).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    vi.useRealTimers();
  }
});
it("freezes saved Agent policy and branch intent before a later edit, and blocks human settlement during AI review", async () => {
  const gate = deferred<ArbiterDecision>();
  let received: ToolApprovalReview | undefined;
  const f = setup({
    async review(input) {
      received = input;
      return gate.promise;
    },
  });
  const receipt = await f.submit();
  await until(
    () => received,
    (value) => !!value
  );
  f.saveAgent({
    ...f.saved,
    toolCallConfig: {
      ...f.saved.toolCallConfig!,
      decisionArbitration: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: false,
      },
    },
  });
  expect(received).toMatchObject({
    admission: {
      recentUserMessage: "Accepted user intent",
      policy: { decisionArbitration: { enabled: true } },
    },
  });
  await expect(
    f.runtime.resolveApproval({
      taskId: receipt.id,
      approvalId: received!.task.approval!.id,
      decision: "deny",
    })
  ).rejects.toMatchObject({ code: "APPROVAL_ARBITRATING" });
  gate.resolve({
    action: "approve",
    engine: "llm",
    reason: "Accepted",
    audit: null,
  });
  expect(await f.client.waitForTask(receipt.id)).toMatchObject({
    status: "completed",
    approvalOrigin: "llm",
  });
  expect(f.invoke).toHaveBeenCalledTimes(1);
});
it("never invokes after approval persistence fails; restart expires the durable pending record without rerunning review", async () => {
  const gate = deferred<ArbiterDecision>(),
    review = vi.fn(() => gate.promise);
  const f = setup({ review });
  const receipt = await f.submit();
  await until(
    () => review.mock.calls.length,
    (count) => count === 1
  );
  f.storage.fail = true;
  gate.resolve({
    action: "approve",
    engine: "jev",
    reason: "Accepted",
    audit: null,
  });
  const result = await f.client.waitForTask(receipt.id);
  expect(result).toMatchObject({
    status: "interrupted",
    error: { code: "RESULT_NOT_SAVED" },
  });
  expect(f.invoke).not.toHaveBeenCalled();
  expect(f.storage.value!.tasks[0].snapshot.approval).toMatchObject({
    status: "pending",
    phase: "arbitrating",
  });
  f.storage.fail = false;
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const restored = new BackendToolRuntime(registry, f.storage, undefined, {
    review,
  });
  try {
    expect((await restored.read(receipt.id)).snapshot).toMatchObject({
      status: "interrupted",
      approval: { status: "expired", audit: { origin: "cancelled" } },
    });
    expect(review).toHaveBeenCalledTimes(1);
  } finally {
    await restored.shutdown();
  }
});
