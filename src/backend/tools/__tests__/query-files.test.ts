// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import { openWorkspaceDirectory } from "../../../background-runtime/host/tool-work-directory";
import { createFileOperatorTool } from "../../file-operator/runtime";
import { createToolFixture } from "./fixture";
import { enableQueryFiles } from "../query-files";

it("hands the current page to scripts, retains truncation and checks write access even on a read method", async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-query-"))
  );
  const fixture = createToolFixture();
  const { registry, runtime, client } = fixture;
  try {
    await fixture.ready;
    await registry.register(
      enableQueryFiles(createFileOperatorTool(root), registry)
    );
    const sessionId = "query";
    const workspace = await openWorkspaceDirectory(root, sessionId);
    await fs.writeFile(
      path.join(workspace, "test.txt"),
      "hello\nhello world\n"
    );
    const policy = {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      defaultToolEnabled: true,
      approveAll: true,
    };
    const agent = fixture.saveAgent({ toolCallConfig: policy });
    const save = () =>
      runtime.submitOwnedAgent(
        {
          operationId: crypto.randomUUID(),
          agent: { id: agent.id },
          toolId: "aio-file-operator",
          method: "search_content",
          args: { query: "hello", maxResults: 1, saveResult: "true" },
        },
        { kind: "chatGeneration", sessionId, generationId: "gen" }
      );
    const task = await client.waitForTask((await save()).id);
    expect(task.status, JSON.stringify(task.error)).toBe("completed");
    expect(task.result).toMatchObject({
      count: 1,
      stopReason: "results",
      sample: { snippet: "hello", lineNumber: 1, relativePath: "test.txt" },
      key: "matches",
      fields: expect.arrayContaining(["snippet", "lineNumber", "relativePath"]),
    });
    const saved = JSON.parse(
      await fs.readFile(
        path.join(
          workspace,
          (task.result as { relativePath: string }).relativePath
        ),
        "utf8"
      )
    );
    expect(saved.matches).toEqual([
      expect.objectContaining({
        relativePath: "test.txt",
        lineNumber: 1,
        snippet: "hello",
      }),
    ]);
    fixture.saveAgent({
      ...agent,
      toolCallConfig: {
        ...policy,
        methodToggles: { "aio-file-operator_write": false },
      },
    });
    await expect(save()).rejects.toMatchObject({
      code: "AGENT_METHOD_DISABLED",
    });
    expect(await fs.readdir(path.join(workspace, ".results"))).toHaveLength(1);
  } finally {
    await runtime.shutdown();
    await registry.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("requires the activity grant and its approval even when status is preapproved", async () => {
  const fixture = createToolFixture({
    id: "sub-agent",
    name: "子任务",
    methods: ["get_task_status", "get_task_activity"].map((name) => ({
      metadata: {
        name,
        agentCallable: true,
        returnType: "object",
        parameters: [{ name: "activity", type: "number" }],
      },
      invoke: () => ({ state: "completed" }),
    })),
  });
  const { runtime, registry, client } = fixture;
  try {
    await fixture.ready;
    const policy = {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      mode: "auto" as const,
      defaultToolEnabled: true,
      defaultAutoApprove: false,
      autoApproveMethods: { "sub-agent_get_task_status": true },
    };
    const agent = fixture.saveAgent({
      toolCallConfig: {
        ...policy,
        methodToggles: { "sub-agent_get_task_activity": false },
      },
    });
    const read = (args: Record<string, number>) =>
      runtime.submitAgent({
        agent: { id: agent.id },
        operationId: crypto.randomUUID(),
        toolId: "sub-agent",
        method: "get_task_status",
        args,
      });
    expect((await client.waitForTask((await read({})).id)).status).toBe(
      "completed"
    );
    await expect(read({ activity: 2 })).rejects.toMatchObject({
      code: "AGENT_METHOD_DISABLED",
    });
    fixture.saveAgent({ ...agent, toolCallConfig: policy });
    const request = await read({ activity: 2 });
    const result = await client.waitForTask(request.id, {
      onApproval: async () => "deny",
    });
    expect(result.error?.code).toBe("APPROVAL_DENIED");
  } finally {
    await runtime.shutdown();
    await registry.shutdown();
  }
});
