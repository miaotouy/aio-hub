// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { createToolFixture, deferred, until } from "./fixture";

it("keeps unrelated task completion and approval writes moving while a stopped tool drains", async () => {
  const entered = deferred(),
    aborted = deferred(),
    release = deferred();
  const fixture = createToolFixture(
    {
      id: "slow",
      name: "Slow",
      methods: [
        {
          completionBound: true,
          metadata: { name: "run", parameters: [], returnType: "string" },
          async invoke(_args, context) {
            entered.resolve();
            await new Promise<void>((resolve) =>
              context.signal.addEventListener(
                "abort",
                () => {
                  aborted.resolve();
                  resolve();
                },
                { once: true }
              )
            );
            await release.promise;
            return "stopped";
          },
        },
      ],
    },
    {
      id: "approval",
      name: "Approval",
      methods: [
        {
          metadata: { name: "run", parameters: [], returnType: "string" },
          async invoke(_args, context) {
            await context.requestApproval(
              { kind: "permission", title: "Proceed?", details: {} },
              context.signal
            );
            return "approved";
          },
        },
      ],
    }
  );
  await fixture.ready;
  const slow = await fixture.runtime.submit({
    operationId: "slow",
    toolId: "slow",
    method: "run",
    args: {},
  });
  await entered.promise;
  const settings = await fixture.runtime.getSettings();
  const disabling = fixture.runtime.saveSettings({
    ...settings,
    tools: { slow: { enabled: false, settings: {} } },
  });
  try {
    await aborted.promise;
    const task = await fixture.runtime.submit({
      operationId: "approval",
      toolId: "approval",
      method: "run",
      args: {},
    });
    const waiting = await until(
      () => fixture.runtime.read(task.id),
      (value) => value.snapshot.status === "waitingApproval"
    );
    await fixture.runtime.resolveApproval({
      taskId: task.id,
      approvalId: waiting.snapshot.approval!.id,
      decision: "approve",
    });
    await until(
      () => fixture.runtime.read(task.id),
      (value) => value.snapshot.status === "completed"
    );
  } finally {
    release.resolve();
    await disabling;
    await fixture.runtime.shutdown();
  }
  expect(
    (await fixture.storage.findTask({ operationId: "approval" }))?.snapshot
  ).toMatchObject({
    status: "completed",
    result: "approved",
    approval: { status: "approved" },
  });
  expect(
    (await fixture.storage.findTask({ id: slow.id }))?.snapshot.status
  ).toBe("failed");
  expect((await fixture.storage.read())?.settings.tools.slow.enabled).toBe(
    false
  );
});

it("keeps persisted disabled policy until an enable operation is saved", async () => {
  const fixture = createToolFixture({
    id: "tool",
    name: "Tool",
    methods: [
      {
        metadata: { name: "run", parameters: [], returnType: "string" },
        invoke: () => "ok",
      },
    ],
  });
  await fixture.ready;
  await fixture.runtime.saveSettings({
    revision: 0,
    tools: { tool: { enabled: false, settings: {} } },
  });
  const saving = deferred(),
    release = deferred();
  const write = fixture.storage.write.bind(fixture.storage);
  fixture.storage.write = async (...args) => {
    saving.resolve();
    await release.promise;
    return write(...args);
  };
  const enabling = fixture.runtime.saveSettings({
    revision: 1,
    tools: { tool: { enabled: true, settings: {} } },
  });
  try {
    await saving.promise;
    expect(fixture.registry.list()[0].enabled).toBe(true);
    await expect(
      fixture.runtime.query("tool", "run", {})
    ).rejects.toMatchObject({ code: "TOOL_DISABLED" });
  } finally {
    release.resolve();
    await enabling;
    await fixture.runtime.shutdown();
  }
});

it("preserves a concurrent settings edit and rejects restore while availability is changing", async () => {
  const disposing = deferred(),
    release = deferred();
  const fixture = createToolFixture({
    id: "tool",
    name: "Tool",
    methods: [],
    settingsFields: [{ name: "label", type: "string" }],
    async dispose() {
      disposing.resolve();
      await release.promise;
    },
  });
  await fixture.ready;
  const before = await fixture.runtime.getToolSettings("tool");
  const disabling = fixture.runtime.saveSettings({
    revision: 0,
    tools: { tool: { enabled: false, settings: {} } },
  });
  const rejected = expect(disabling).rejects.toMatchObject({
    code: "VERSION_CONFLICT",
  });
  try {
    await disposing.promise;
    await expect(
      fixture.runtime.withRepositoryRestore(undefined, false, async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_TASKS_ACTIVE" });
    await fixture.runtime.saveToolSettings({
      toolId: "tool",
      expectedRevision: before.revision,
      schemaRevision: before.schemaRevision,
      settings: { label: "changed" },
    });
  } finally {
    release.resolve();
    await rejected;
    await fixture.runtime.shutdown();
  }
  expect((await fixture.storage.read())?.settings.tools.tool).toEqual({
    enabled: true,
    settings: { label: "changed" },
  });
});
