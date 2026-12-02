// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { createToolFixture, deferred, until } from "./fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";

it.each(["disabled", "deleted"])(
  "checks the saved Agent after discovery when its access was %s",
  async (change) => {
    const entered = deferred(),
      release = deferred();
    const invoke = vi.fn(() => "result");
    const fixture = createToolFixture({
      id: "dynamic",
      name: "Dynamic",
      methods: [],
      async getMethods() {
        entered.resolve();
        await release.promise;
        return [
          {
            metadata: {
              name: "run",
              parameters: [],
              returnType: "string",
              agentCallable: true,
            },
            invoke,
          },
        ];
      },
    });
    await fixture.ready;
    const agent = fixture.saveAgent({
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        enabled: true,
        defaultToolEnabled: true,
        defaultAutoApprove: true,
      },
    });
    const submission = fixture.runtime.submitAgent({
      operationId: "changed-agent",
      toolId: "dynamic",
      method: "run",
      args: {},
      agent: { id: agent.id },
    });
    const rejected = expect(submission).rejects.toMatchObject({
      code: change === "deleted" ? "AGENT_NOT_FOUND" : "AGENT_TOOL_DISABLED",
    });
    try {
      await entered.promise;
      if (change === "deleted") fixture.agents.delete(agent.id);
      else
        fixture.saveAgent({
          ...agent,
          toolCallConfig: { ...agent.toolCallConfig!, enabled: false },
        });
      release.resolve();
      await rejected;
      expect(await fixture.runtime.findTask("changed-agent")).toBeNull();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await fixture.runtime.shutdown();
    }
  }
);

it("lets other tools finish and approve during slow dynamic discovery, while preserving submission receipts", async () => {
  const entered = deferred(),
    release = deferred();
  const invoke = vi.fn(() => "dynamic result");
  const getMethods = vi.fn(async () => {
    entered.resolve();
    await release.promise;
    return [
      {
        metadata: {
          name: "run",
          parameters: [],
          returnType: "string" as const,
        },
        invoke,
      },
    ];
  });
  const fixture = createToolFixture(
    { id: "dynamic", name: "Dynamic", methods: [], getMethods },
    {
      id: "other",
      name: "Other",
      methods: [
        {
          metadata: { name: "run", parameters: [], returnType: "string" },
          async invoke(_args, context) {
            await context.requestApproval(
              { kind: "permission", title: "Proceed?", details: {} },
              context.signal
            );
            return "done";
          },
        },
      ],
    }
  );
  await fixture.ready;
  const command = {
    operationId: "dynamic-operation",
    toolId: "dynamic",
    method: "run",
    args: {},
  };
  const submitting = fixture.runtime.submit(command);
  let recovered = false;
  let retry: ReturnType<typeof fixture.runtime.submit> | undefined;
  let lookup: ReturnType<typeof fixture.runtime.findTask> | undefined;
  try {
    await entered.promise;
    retry = fixture.runtime.submit(command);
    lookup = fixture.runtime.findTask(command.operationId).then((task) => {
      recovered = true;
      return task;
    });
    const other = await fixture.runtime.submit({
      operationId: "other-operation",
      toolId: "other",
      method: "run",
      args: {},
    });
    const waiting = await until(
      () => fixture.runtime.read(other.id),
      (value) => value.snapshot.status === "waitingApproval"
    );
    await fixture.runtime.resolveApproval({
      taskId: other.id,
      approvalId: waiting.snapshot.approval!.id,
      decision: "approve",
    });
    await until(
      () => fixture.runtime.read(other.id),
      (value) => value.snapshot.status === "completed"
    );
    expect(recovered).toBe(false);
  } finally {
    release.resolve();
    await Promise.allSettled([submitting, retry, lookup]);
    try {
      await fixture.client.waitForTask((await submitting).id);
    } finally {
      await fixture.runtime.shutdown();
    }
  }
  const accepted = await submitting;
  expect((await retry)?.id).toBe(accepted.id);
  expect(await lookup).toMatchObject({
    id: accepted.id,
    operationId: command.operationId,
  });
  expect(invoke).toHaveBeenCalledOnce();
});

it("aborts discovery on shutdown without accepting a late task", async () => {
  const entered = deferred(),
    aborted = deferred(),
    release = deferred();
  const invoke = vi.fn(() => "late");
  const fixture = createToolFixture({
    id: "dynamic",
    name: "Dynamic",
    methods: [],
    async getMethods(signal) {
      entered.resolve();
      signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      await release.promise;
      signal.throwIfAborted();
      return [
        {
          metadata: { name: "run", parameters: [], returnType: "string" },
          invoke,
        },
      ];
    },
  });
  await fixture.ready;
  const submission = fixture.runtime.submit({
    operationId: "late",
    toolId: "dynamic",
    method: "run",
    args: {},
  });
  const rejected = expect(submission).rejects.toThrow();
  await entered.promise;
  const shutdown = fixture.runtime.shutdown();
  try {
    await aborted.promise;
    await rejected;
  } finally {
    release.resolve();
    await shutdown;
  }
  expect(
    await fixture.storage.findTask({ operationId: "late" })
  ).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();
});
