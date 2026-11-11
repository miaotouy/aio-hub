// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../../services";
import { createBackendToolsClient } from "../../../shared/runtime/tool-client";
import type {
  ToolRuntimeRpc,
  ToolAgentTaskCommand,
} from "../../../shared/runtime/tools";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "../../../shared/agents/types";
import type { ToolCallContext } from "../types";
import { until } from "./fixture";

let root: string;
const owners: BackendServices[] = [];
const observed = vi.fn();
const draft = (): ChatAgent => ({
  id: "saved-agent",
  name: "Saved Agent",
  profileId: "profile",
  modelId: "model",
  createdAt: "2026-11-07",
  parameters: {},
  presetMessages: [],
  greetings: [],
  extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
  toolCallConfig: {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    defaultToolEnabled: true,
    defaultAutoApprove: true,
  },
});
async function setup() {
  const owner = new BackendServices({ root });
  owners.push(owner);
  await owner.call("tools.list", null);
  await owner.registry.register({
    id: "probe",
    name: "Admission probe",
    methods: [
      {
        metadata: {
          name: "inspect",
          agentCallable: true,
          parameters: [{ name: "count", type: "number" }],
          returnType: "object",
        },
        invoke(args, context: ToolCallContext) {
          observed(args, context.agent);
          return {
            args,
            agent: context.agent
              ? {
                  id: context.agent.id,
                  revision: context.agent.revision,
                  knowledgeAccess: { ...context.agent.knowledgeAccess },
                }
              : null,
          };
        },
      },
    ],
  });
  const client = createBackendToolsClient({
    async call<M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) {
      return (await owner.call(method, payload)) as ToolRuntimeRpc[M]["result"];
    },
  });
  return { owner, client };
}
const save = (owner: BackendServices, agent: ChatAgent) =>
  owner.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision ?? null,
    agent,
  });
const command = (agent: ChatAgent): ToolAgentTaskCommand => ({
  operationId: crypto.randomUUID(),
  toolId: "probe",
  method: "inspect",
  args: {},
  agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-admission-"));
  observed.mockClear();
});
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});

describe("saved Agent tool authority", () => {
  it("rejects missing, stale, disabled and caller-supplied authority before any effects", async () => {
    const { owner, client } = await setup();
    const original = draft();
    await save(owner, original);
    const accepted = (await owner.agents.get(original.id))!;
    await expect(
      client.submitAgent({
        ...command(accepted),
        agent: { id: "unknown-agent" },
      })
    ).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
    await expect(
      owner.call("tools.submitAgent", {
        ...command(accepted),
        policy: { enabled: true, defaultAutoApprove: true },
      })
    ).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    await save(owner, {
      ...accepted,
      toolCallConfig: { ...accepted.toolCallConfig!, enabled: false },
    });
    await expect(client.submitAgent(command(accepted))).rejects.toMatchObject({
      code: "AGENT_VERSION_CONFLICT",
    });
    const current = (await owner.agents.get(accepted.id))!;
    await expect(client.submitAgent(command(current))).rejects.toMatchObject({
      code: "AGENT_TOOL_DISABLED",
    });
    // Callers without a projected revision still resolve the latest saved policy.
    await expect(
      client.submitAgent({ ...command(current), agent: { id: current.id } })
    ).rejects.toMatchObject({ code: "AGENT_TOOL_DISABLED" });
    await save(owner, {
      ...current,
      toolCallConfig: {
        ...current.toolCallConfig!,
        enabled: true,
        timeout: -1,
      },
    });
    const malformed = (await owner.agents.get(current.id))!;
    await expect(client.submitAgent(command(malformed))).rejects.toMatchObject({
      code: "INVALID_AGENT_POLICY",
    });
    await owner.agents.delete({
      id: current.id,
      expectedRevision: malformed.repositoryRevision!,
      operationId: crypto.randomUUID(),
    });
    await expect(client.submitAgent(command(current))).rejects.toMatchObject({
      code: "AGENT_NOT_FOUND",
    });
    expect(await client.listTasks()).toEqual([]);
    expect(observed).not.toHaveBeenCalled();
  });

  it("retains accepted settings, knowledge scope and identity through Agent edits, deletion and restart retries", async () => {
    const { owner, client } = await setup();
    const original = draft();
    original.toolCallConfig = {
      ...original.toolCallConfig!,
      mode: "manual",
      toolSettings: { probe: { count: 7 } },
    };
    original.knowledgeAccess = {
      enabled: true,
      allowedLibraryIds: ["library-a"],
      allowSearchAll: false,
      allowDocumentRead: true,
      allowResearch: false,
    };
    await save(owner, original);
    const saved = (await owner.agents.get(original.id))!;
    const input = command(saved);
    const receipt = await client.submitAgent(input);
    const pending = await until(
      () => client.read(receipt.id),
      (value) => value.snapshot.status === "waitingApproval"
    );
    expect(receipt).toMatchObject({
      caller: "agent",
      agent: { id: saved.id, revision: saved.repositoryRevision },
    });
    expect(pending.snapshot.approval?.details.args).toMatchObject({ count: 7 });
    await save(owner, {
      ...saved,
      toolCallConfig: {
        ...saved.toolCallConfig!,
        enabled: false,
        mode: "auto",
      },
      knowledgeAccess: {
        ...saved.knowledgeAccess!,
        allowedLibraryIds: ["library-b"],
      },
    });
    expect((await client.submitAgent(input)).id).toBe(receipt.id);
    await expect(
      client.submitAgent({
        ...input,
        agent: {
          id: saved.id,
          expectedRevision: saved.repositoryRevision! + 1,
        },
      })
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    await owner.agents.delete({
      id: saved.id,
      expectedRevision: saved.repositoryRevision! + 1,
      operationId: crypto.randomUUID(),
    });
    expect((await client.submitAgent(input)).id).toBe(receipt.id);
    await client.resolveApproval({
      taskId: receipt.id,
      approvalId: pending.snapshot.approval!.id,
      decision: "approve",
    });
    const done = await client.waitForTask(receipt.id);
    expect(done).toMatchObject({
      status: "completed",
      approvalOrigin: "manual",
      result: {
        args: { count: 7 },
        agent: {
          id: saved.id,
          revision: saved.repositoryRevision,
          knowledgeAccess: saved.knowledgeAccess,
        },
      },
    });
    expect(observed).toHaveBeenCalledTimes(1);
    await owner.shutdown();
    const restarted = await setup();
    expect(await restarted.client.submitAgent(input)).toEqual(done);
    expect(observed).toHaveBeenCalledTimes(1);
    await expect(
      restarted.client.submitAgent({
        ...input,
        operationId: crypto.randomUUID(),
      })
    ).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
  });
});
