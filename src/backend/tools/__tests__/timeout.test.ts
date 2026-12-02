// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { BackendToolRegistry } from "../registry";
import type { ToolCallContext, ToolMethod } from "../types";
import { deferred } from "./fixture";

afterEach(() => vi.useRealTimers());

it.each([
  {
    label: "uses a larger Agent budget",
    agent: 120000,
    method: {},
    expected: 120000,
  },
  {
    label: "uses a smaller Agent budget",
    agent: 10000,
    method: {},
    expected: 10000,
  },
  {
    label: "uses the fallback without an Agent",
    agent: undefined,
    method: {},
    expected: 30000,
  },
  {
    label: "keeps a method default above the Agent fallback",
    agent: 30000,
    method: { defaultTimeoutMs: 120000 },
    expected: 120000,
  },
  {
    label: "caps the Agent budget at an explicit method limit",
    agent: 120000,
    method: { maxTimeoutMs: 15000 },
    expected: 15000,
  },
  {
    label: "caps a method default at its explicit limit",
    agent: 30000,
    method: { defaultTimeoutMs: 120000, maxTimeoutMs: 60000 },
    expected: 60000,
  },
])("$label", async ({ agent, method, expected }) => {
  vi.useFakeTimers();
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const entered = deferred(),
    release = deferred();
  let executionSignal!: AbortSignal;
  await registry.register({
    id: "timed",
    name: "Timed",
    methods: [
      {
        ...method,
        metadata: { name: "run", parameters: [], returnType: "string" },
        async invoke(_args, context) {
          executionSignal = context.signal;
          entered.resolve();
          await release.promise;
          return "late";
        },
      },
    ],
  });
  await registry.configureAvailability({});
  const context: ToolCallContext = {
    taskId: crypto.randomUUID(),
    signal: new AbortController().signal,
    settings: {},
    timeoutMs: agent,
    reportProgress() {},
    async requestApproval() {},
  };
  const result = registry.execute("timed", "run", {}, context);
  const rejected = expect(result).rejects.toMatchObject({
    code: "TOOL_TIMEOUT",
  });
  try {
    await entered.promise;
    // The invocation stays active until its selected execution deadline.
    await vi.advanceTimersByTimeAsync(expected - 1);
    expect(executionSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(executionSignal.aborted).toBe(true);
  } finally {
    release.resolve();
    await registry.shutdown();
  }
});

it("keeps domain execution alive beyond the Agent budget and still forwards cancellation", async () => {
  vi.useFakeTimers();
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const entered = deferred();
  let executionSignal!: AbortSignal;
  await registry.register({
    id: "owned",
    name: "Owned",
    methods: [
      {
        timeoutPolicy: "domain",
        completionBound: true,
        metadata: { name: "run", parameters: [], returnType: "string" },
        async invoke(_args, context) {
          executionSignal = context.signal;
          entered.resolve();
          await new Promise<void>((resolve) =>
            context.signal.addEventListener("abort", () => resolve(), {
              once: true,
            })
          );
          return "cancelled";
        },
      },
    ],
  });
  await registry.configureAvailability({});
  const controller = new AbortController();
  const result = registry.execute(
    "owned",
    "run",
    {},
    {
      taskId: crypto.randomUUID(),
      signal: controller.signal,
      settings: {},
      timeoutMs: 30000,
      reportProgress() {},
      async requestApproval() {},
    }
  );
  const rejected = expect(result).rejects.toThrow("stopped");
  try {
    await entered.promise;
    await vi.advanceTimersByTimeAsync(120000);
    expect(executionSignal.aborted).toBe(false);
  } finally {
    controller.abort(new Error("stopped"));
    await rejected;
    await registry.shutdown();
  }
});

it.each([
  { defaultTimeoutMs: 0 },
  { maxTimeoutMs: 2147483648 },
  { timeoutPolicy: "domain", defaultTimeoutMs: 30000 },
  { timeoutPolicy: "domain", maxTimeoutMs: 30000 },
])("rejects invalid or conflicting execution budgets: %j", async (policy) => {
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  try {
    await expect(
      registry.register({
        id: "invalid",
        name: "Invalid",
        methods: [
          {
            ...policy,
            metadata: { name: "run", parameters: [], returnType: "string" },
            invoke: () => "unused",
          } as ToolMethod,
        ],
      })
    ).rejects.toMatchObject({ code: "INVALID_TIMEOUT" });
  } finally {
    await registry.shutdown();
  }
});
