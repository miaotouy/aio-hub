// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText, textMessageParts } from "../../shared/chat/content";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  it,
  expect,
  vi,
} from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { TransportOptions, WireRequest } from "@aiohub/llm-core";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { installBundledTokenizerFixture } from "../../../electron/fixtures/tokenizer-assets";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import { deferred, until } from "../tools/__tests__/fixture";
import type {
  ToolTaskSnapshot,
  ToolArguments,
} from "../../shared/runtime/tools";
import type {
  SubAgentHistoryPage,
  SubAgentRpc,
  SubAgentTaskSnapshot,
} from "../../shared/runtime/sub-agents";
let root: string, assets: string, runtime: BackgroundRuntimeServices;
let requests: WireRequest[],
  frames: (options: TransportOptions) => AsyncIterable<string>;
const frame = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
const agent = (id: string, extra: Partial<ChatAgent> = {}): ChatAgent => ({
  id,
  name: id,
  profileId: "profile",
  modelId: "model",
  createdAt: "2026-11-08",
  parameters: {},
  presetMessages: [
    {
      id: "history",
      parentId: null,
      childrenIds: [],
      role: "system",
      type: "chat_history",
      content: [],
      status: "complete",
    },
  ],
  greetings: [],
  toolCallConfig: {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    defaultToolEnabled: true,
    defaultAutoApprove: true,
  },
  extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
  ...extra,
});
const save = (value: ChatAgent) =>
  runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    agent: value,
  });
function create() {
  return new BackgroundRuntimeServices(
    root,
    undefined,
    {
      createTransport: () => ({
        dispose() {},
        async send(request, options) {
          if (request.url.endsWith("/interrupt"))
            return {
              status: 200,
              statusText: "OK",
              headers: { "content-type": "application/json" },
              body: (async function* () {
                yield new TextEncoder().encode("{}");
              })(),
            };
          requests.push(request);
          return {
            status: 200,
            statusText: "OK",
            headers: { "content-type": "text/event-stream" },
            body: (async function* () {
              for await (const part of frames(options))
                yield new TextEncoder().encode(part);
            })(),
          };
        },
      }),
    },
    {
      runtimeRoot: assets,
      getAssetRoot: async () => path.join(root, "assets"),
      getLocalSecurity: async () => ({
        allowedDirectories: [],
        blackListRules: [],
        sandboxMode: "whitelist",
        maxFileSize: 1024 * 1024,
      }),
    }
  );
}
const call = async (method: string, payload: unknown) => {
  const response = await runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
  if (!response.ok) throw Error(JSON.stringify(response));
  return response.result;
};
const finish = (id: string) =>
  until(
    () => runtime.backend!.tools.read(id),
    (read) =>
      ["completed", "failed", "cancelled"].includes(read.snapshot.status)
  ).then((read) => read.snapshot);
async function ask(args: ToolArguments, caller = "parent") {
  const task = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "ask",
    args,
    agent: { id: caller },
  });
  return finish(task.id);
}
function result(task: ToolTaskSnapshot) {
  expect(task.error).toBeUndefined();
  expect(task.status).toBe("completed");
  const value = task.result as { result: string };
  return JSON.parse(value.result) as {
    taskId: string;
    childSessionId: string;
    conversationId: string;
    response?: string;
    state: string;
  };
}
type Continuation = SubAgentRpc["subAgents.continueConversation"];
function followUp(
  {
    taskId,
    conversationId,
    childSessionId,
  }: Pick<SubAgentTaskSnapshot, "taskId" | "conversationId" | "childSessionId">,
  message: string
): Continuation["params"] {
  return {
    operationId: crypto.randomUUID(),
    taskId,
    conversationId,
    childSessionId,
    message,
  };
}
const send = (command: Continuation["params"]) =>
  call("subAgents.continueConversation", command) as Promise<
    Continuation["result"]
  >;
const snapshot = (taskId: string) => runtime.subAgents!.get(taskId);
const completed = (taskId: string) =>
  until(
    () => snapshot(taskId),
    (value) =>
      ["completed", "failed", "cancelled", "interrupted"].includes(value.state)
  );
beforeAll(async () => {
  assets = await fs.mkdtemp(path.join(os.tmpdir(), "aio-sub-assets-"));
  await installBundledTokenizerFixture(
    path.join(assets, "renderer/tokenizers")
  );
}, 30000);
afterAll(async () => {
  if (path.dirname(assets) === os.tmpdir())
    await fs.rm(assets, { recursive: true, force: true });
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-sub-agent-"));
  requests = [];
  frames = async function* () {
    yield frame("child reply");
    yield "data: [DONE]\n\n";
  };
  runtime = create();
  await save(agent("parent"));
  await save(agent("other"));
  await save(
    agent("child", {
      profileId: "",
      modelId: "",
      subAgentConfig: {
        enabled: true,
        modelBindingMode: "inherit_caller",
        maxDelegationDepth: 2,
      },
    })
  );
  const config = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "profile",
        name: "fixture",
        enabled: true,
        type: "new-api",
        baseUrl: "https://fixture.invalid",
        apiKeys: ["fixture"],
        models: [
          {
            id: "model",
            name: "fixture",
            capabilities: {},
            tokenizerProfileId: "gpt4o",
          },
        ],
      },
    ],
    config.revision
  );
});
afterEach(async () => {
  await runtime.shutdown();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});
async function createParentSession() {
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: {
      id: "parent-session",
      name: "Parent",
      createdAt: "2026-11-08",
      updatedAt: "2026-11-08",
      messageCount: 0,
      rootNodeId: "root",
      activeLeafId: "root",
      nodes: {
        root: {
          id: "root",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: [],
          status: "complete",
        },
      },
      history: [],
      historyIndex: -1,
    },
  });
  return (await runtime.backend!.sessions.get("parent-session"))!;
}
it("persists the dispatch on the parent tool message while the foreground child is still running", async () => {
  const saved = await createParentSession();
  const release = deferred();
  let turns = 0;
  frames = async function* () {
    const turn = ++turns;
    if (turn === 2 || turn === 3) await release.promise;
    yield frame(
      turn === 1
        ? ["background", "foreground"]
            .map(
              (mode) =>
                `<<<[TOOL_REQUEST]>>>\ntool_name:「始」sub-agent「末」,\ncommand:「始」ask「末」,\nrequest_id:「始」same「末」,\nagentId:「始」child「末」,\nmessage:「始」investigate「末」,\nmode:「始」${mode}「末」\n<<<[END_TOOL_REQUEST]>>>`
            )
            .join("\n")
        : "done"
    );
    yield "data: [DONE]\n\n";
  };
  const receipt = await runtime.chatGenerations!.submit({
    operationId: crypto.randomUUID(),
    sessionId: saved.detail.id,
    expectedSessionRevision: saved.detail.repositoryRevision!,
    targetNodeId: "root",
    mode: "send",
    input: { text: "delegate" },
    agent: { id: "parent" },
  });
  const readCall = async () =>
    Object.values(
      (await runtime.backend!.sessions.get(saved.detail.id))!.detail.nodes
    ).find((node) => node.role === "tool")?.metadata?.toolCalls?.[1];
  try {
    const active = await until(
      readCall,
      (call) =>
        !!call?.resultMetadata?.backgroundTask && call.status === "executing"
    );
    const link = active!.resultMetadata!.backgroundTask as {
      taskId: string;
      childSessionId: string;
    };
    expect(await snapshot(link.taskId)).toMatchObject({
      childSessionId: link.childSessionId,
      parentSessionId: saved.detail.id,
    });
    const catalog = await runtime.backend!.sessions.list();
    expect(
      catalog.sessions.find((entry) => entry.id === link.childSessionId)
    ).toMatchObject({
      name: "investigate",
      subAgent: {
        parentSessionId: saved.detail.id,
        title: "investigate",
        latestTaskId: link.taskId,
      },
    });
    release.resolve();
    await until(
      () => runtime.backend!.sessions.generations.get(receipt.id),
      (run) => run.status === "completed"
    );
    expect((await readCall())?.resultMetadata?.backgroundTask).toMatchObject(
      link
    );
    const calls = Object.values(
      (await runtime.backend!.sessions.get(saved.detail.id))!.detail.nodes
    ).find((node) => node.role === "tool")!.metadata!.toolCalls!;
    expect(calls.map((c) => c.requestId)).toEqual(["same", "same"]);
    expect(calls[0].resultMetadata?.backgroundTask).not.toMatchObject(link);
  } finally {
    release.resolve();
  }
});
it("returns a failed child receipt and retains reasoning when output runs out before an answer", async () => {
  frames = async function* () {
    yield `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "checking the signed order" }, finish_reason: "length" }] })}\n\n`;
    yield "data: [DONE]\n\n";
  };
  const handle = result(await ask({ agentId: "child", message: "audit" }));
  expect(handle.state).toBe("failed");
  const task = await snapshot(handle.taskId);
  expect(task.error?.message).toContain("输出");
  const child = await runtime.backend!.sessions.get(handle.childSessionId);
  expect(Object.values(child!.detail.nodes)).toContainEqual(
    expect.objectContaining({
      role: "assistant",
      status: "error",
      content: expect.arrayContaining([
        expect.objectContaining({
          type: "reasoning",
          text: "checking the signed order",
        }),
      ]),
    })
  );
  expect(requests).toHaveLength(1);
});
it("runs a foreground subtask through the production generation owner and returns a durable link", async () => {
  const handle = result(await ask({ agentId: "child", message: "work" }));
  expect(handle.response).toBe("child reply");
  expect(handle.state).toBe("completed");
  const task = await snapshot(handle.taskId);
  expect(task.owner.actorId).toBe("parent");
  expect(task.generationId).toBeTruthy();
  expect(task.result?.summary).toBe("child reply");
  const generation = await runtime.backend!.sessions.generations.get(
    task.generationId!
  );
  expect(generation.binding).toMatchObject({
    profileId: "profile",
    modelId: "model",
    agentId: "child",
  });
  expect(generation.delegationDepth).toBe(1);
  expect(requests).toHaveLength(1);
  const inspect = async (method: string, args: ToolArguments = {}) => {
    const query = await runtime.backend!.tools.submitAgent({
      operationId: crypto.randomUUID(),
      toolId: "sub-agent",
      method,
      args: { taskId: handle.taskId, ...args },
      agent: { id: "parent" },
    });
    return JSON.parse((await finish(query.id)).result as string);
  };
  const { recentActivity, ...status } = task;
  expect(await inspect("get_task_status")).toEqual({
    status: JSON.parse(JSON.stringify(status)),
  });
  expect(recentActivity.at(-1)?.summary).toBe("child reply");
  expect(await inspect("get_task_status", { activity: "0" })).toEqual({
    status: JSON.parse(JSON.stringify(status)),
    count: 1,
    activities: recentActivity.slice(-1),
  });
  expect(await inspect("get_task_activity", { limit: 1.9 })).toEqual({
    taskId: handle.taskId,
    state: "completed",
    count: 1,
    activities: recentActivity.slice(-1),
  });
  const cancel = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "cancel_task",
    args: { taskId: handle.taskId },
    agent: { id: "parent" },
  });
  expect(JSON.parse((await finish(cancel.id)).result as string)).toMatchObject({
    taskId: handle.taskId,
    state: "completed",
    cancelled: false,
  });
});
it("accepts background work immediately, queues continuation, and appends guidance before the next ask", async () => {
  const gate = deferred(),
    started = deferred();
  let count = 0;
  frames = async function* () {
    count++;
    if (count === 1) {
      started.resolve();
      await gate.promise;
    }
    yield frame(`reply ${count}`);
    yield "data: [DONE]\n\n";
  };
  const first = result(
    await ask({ agentId: "child", message: "first", mode: "background" })
  );
  await started.promise;
  const second = result(
    await ask({
      agentId: "child",
      message: "second",
      conversationId: first.conversationId,
      mode: "background",
    })
  );
  expect(second.childSessionId).toBe(first.childSessionId);
  expect(
    (await runtime.backend!.sessions.get(first.childSessionId))?.index
  ).toMatchObject({
    name: "first",
    subAgent: {
      title: "first",
      defaultName: "first",
      latestTaskId: second.taskId,
    },
  });
  expect(
    await call("subAgents.getTask", { taskId: first.taskId })
  ).not.toHaveProperty("request");
  expect(
    await call("subAgents.getTask", {
      taskId: first.taskId,
      includeRequest: true,
    })
  ).toHaveProperty("request", "first");
  expect(
    await call("subAgents.getTask", {
      taskId: second.taskId,
      includeRequest: true,
    })
  ).toHaveProperty("request", "second");
  expect(requests).toHaveLength(1);
  const operationId = crypto.randomUUID();
  const guidance = call("subAgents.sendMessage", {
    operationId,
    taskId: first.taskId,
    message: "keep this guidance",
  });
  // The guidance lane is reserved before later asks enter it.
  await new Promise((done) => setTimeout(done, 20));
  const third = ask({
    agentId: "child",
    message: "third",
    conversationId: first.conversationId,
    mode: "background",
  });
  gate.resolve();
  await guidance;
  const last = result(await third);
  await completed(last.taskId);
  expect((await snapshot(second.taskId)).state).toBe("completed");
  expect(requests).toHaveLength(3);
  const serialized = JSON.stringify(requests[2].body);
  expect(serialized).toContain("keep this guidance");
  expect(serialized).toContain("reply 2");
  await call("subAgents.sendMessage", {
    operationId,
    taskId: first.taskId,
    message: "keep this guidance",
  });
  const saved = await runtime.backend!.sessions.get(first.childSessionId);
  expect(
    Object.values(saved!.detail.nodes).filter(
      (node) => getMessageText(node) === "keep this guidance"
    )
  ).toHaveLength(1);
  expect(requests).toHaveLength(3);
  const toolGuidance = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "send_task_message",
    args: { taskId: last.taskId, message: "guidance from the parent Agent" },
    agent: { id: "parent" },
  });
  expect(JSON.parse((await finish(toolGuidance.id)).result as string)).toMatchObject({
    taskId: last.taskId,
    appended: true,
  });
  const updated = await runtime.backend!.sessions.get(first.childSessionId);
  expect(Object.values(updated!.detail.nodes).map(getMessageText)).toContain(
    "guidance from the parent Agent"
  );
  const inputs = Object.values(saved!.detail.nodes).filter(
    (node) => node.role === "user"
  );
  for (const task of [first, second, last]) {
    expect(
      inputs.find(
        (node) =>
          node.metadata?.origin?.taskId === task.taskId &&
          node.metadata.origin.kind === "agent"
      )?.metadata?.origin
    ).toMatchObject({
      actorId: "parent",
      channel: "sub_agent",
    });
  }
  expect(
    inputs.find((node) => getMessageText(node) === "keep this guidance")
      ?.metadata?.origin
  ).toMatchObject({ kind: "user", channel: "user_intervention" });
});
it("queues one human turn per operation, preserves senders on reload and continues from the latest reply", async () => {
  const first = result(await ask({ agentId: "child", message: "initial" }));
  const guidance = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "send_task_message",
    args: { taskId: first.taskId, message: "agent guidance" },
    agent: { id: "parent" },
  });
  expect((await finish(guidance.id)).status).toBe("completed");
  const started = deferred(),
    release = deferred();
  frames = async function* () {
    if (requests.length === 2) {
      started.resolve();
      await release.promise;
    }
    yield frame(`answer ${requests.length}`);
    yield "data: [DONE]\n\n";
  };
  const next = await send(followUp(first, "first human turn"));
  const command = followUp(first, "another question\nsecond line");
  let queued: Continuation["result"];
  try {
    await started.promise;
    expect(next.queued).toBe(false);
    const [a, b] = await Promise.all([send(command), send(command)]);
    queued = a;
    expect(b).toEqual(a);
    expect(a).toMatchObject({
      queued: true,
      childSessionId: first.childSessionId,
      conversationId: first.conversationId,
    });
    expect(a.taskId).not.toBe(next.taskId);
    expect(requests).toHaveLength(2);
    await expect(send({ ...command, message: "changed" })).rejects.toThrow(
      "SUB_AGENT_OPERATION_CONFLICT"
    );
    await expect(send({ ...command, taskId: next.taskId })).rejects.toThrow(
      "SUB_AGENT_OPERATION_CONFLICT"
    );
    await expect(send({ ...command, childSessionId: "wrong" })).rejects.toThrow(
      "SUB_AGENT_CONVERSATION_MISMATCH"
    );
    await expect(
      call("subAgents.continueConversation", { ...command, agentId: "other" })
    ).rejects.toThrow("INVALID_ARGUMENTS");
  } finally {
    release.resolve();
  }
  expect((await completed(queued.taskId)).result?.summary).toBe("answer 3");
  expect(JSON.stringify(requests[2].body)).toContain("answer 2");
  expect((await snapshot(first.taskId)).result?.summary).toBe("child reply");
  await runtime.shutdown();
  runtime = create();
  expect(await send(command)).toEqual(queued);
  expect(requests).toHaveLength(3);
  const saved = (await runtime.backend!.sessions.get(first.childSessionId))!;
  const nodes = Object.values(saved.detail.nodes);
  expect(
    nodes.find((node) => getMessageText(node) === "agent guidance")?.metadata
      ?.origin
  ).toMatchObject({ kind: "agent", actorId: "parent" });
  const inputs = nodes.filter(
    (node) => getMessageText(node) === command.message
  );
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toMatchObject({
    role: "user",
    metadata: {
      origin: {
        kind: "user",
        channel: "user_intervention",
        taskId: queued.taskId,
      },
    },
  });
  expect(
    nodes.find((node) => getMessageText(node) === "answer 3")
  ).toMatchObject({ role: "assistant", metadata: { agentId: "child" } });
});
it("cancels the actual model signal and enforces saved caller ownership", async () => {
  const source = result(await ask({ agentId: "child", message: "start" }));
  let signal: AbortSignal | undefined;
  const started = deferred();
  frames = async function* (options) {
    signal = options.signal;
    yield frame("partial");
    started.resolve();
    await new Promise<void>((resolve) => {
      options.signal?.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true }
      );
      if (options.signal?.aborted) resolve();
    });
    options.signal?.throwIfAborted();
    yield frame("late");
  };
  const handle = await send(followUp(source, "wait"));
  await started.promise;
  const foreign = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "cancel_task",
    args: { taskId: handle.taskId },
    agent: { id: "other" },
  });
  expect((await finish(foreign.id)).error?.code).toBe(
    "SUB_AGENT_ACCESS_DENIED"
  );
  expect(signal?.aborted).toBe(false);
  const cancelled = (await call("subAgents.cancelTask", {
    taskId: handle.taskId,
  })) as SubAgentTaskSnapshot;
  expect(cancelled.state).toBe("cancelled");
  expect(signal?.aborted).toBe(true);
});
it("materializes the bundled baseline and preserves edits and disabled state", async () => {
  const { AgentRepositoryError } = await import("../agents/repository");
  const fault = vi
    .spyOn(runtime.backend!.agents, "materializeMissing")
    .mockRejectedValueOnce(
      new AgentRepositoryError("AGENT_EXTERNAL_CHANGED", "请先导入已有配置")
    );
  await expect(call("subAgents.ensureBaseline", null)).rejects.toThrow(
    "AGENT_EXTERNAL_CHANGED"
  );
  fault.mockRestore();
  await Promise.all([
    call("subAgents.ensureBaseline", null),
    call("subAgents.ensureBaseline", null),
  ]);
  const baseline = (await runtime.backend!.agents.get("builtin-subagent"))!;
  expect(baseline.profileId).toBe("");
  expect(baseline.parameters?.maxTokens).toBe(65536);
  baseline.displayName = "Saved custom name";
  baseline.subAgentConfig!.enabled = false;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: baseline.repositoryRevision!,
    agent: baseline,
  });
  await call("subAgents.ensureBaseline", null);
  expect(
    (await runtime.subAgents!.listAgents()).agents.some(
      (agent) => agent.id === "builtin-subagent"
    )
  ).toBe(false);
  expect(
    (await runtime.backend!.agents.get("builtin-subagent"))!.displayName
  ).toBe("Saved custom name");
  const customized = (await runtime.backend!.agents.get("builtin-subagent"))!;
  await runtime.backend!.agents.delete({
    id: customized.id,
    operationId: crypto.randomUUID(),
    expectedRevision: customized.repositoryRevision!,
  });
  await call("subAgents.ensureBaseline", null);
  expect(
    (await runtime.backend!.agents.get("builtin-subagent"))!.subAgentConfig!
      .enabled
  ).toBe(true);
  const child = (await runtime.backend!.agents.get("child"))!;
  child.subAgentConfig!.enabled = false;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: child.repositoryRevision!,
    agent: child,
  });
  expect(
    (await runtime.backend!.agents.get("child"))!.subAgentConfig!.enabled
  ).toBe(false);
  expect(
    (await ask({ agentId: "child", message: "disabled target" })).error?.code
  ).toBe("SUB_AGENT_DISABLED");
});
it("recovers a completed generation whose subtask settlement was interrupted and delivers only once", async () => {
  // Attach trusted backend provenance without asking the transport to fabricate a second execution engine.
  const saved = await createParentSession();
  const config = await runtime.configuration!.load();
  config.profiles[0].models.push({
    id: "temporary",
    name: "temporary",
    capabilities: {},
    tokenizerProfileId: "gpt4o",
  });
  await runtime.configuration!.save(config.profiles, config.revision);
  const parent = await runtime.chatGenerations!.submit({
    operationId: "parent-generation",
    modelOverride: { profileId: "profile", modelId: "temporary" },
    delegationDepth: 2,
    sessionId: "parent-session",
    expectedSessionRevision: saved.detail.repositoryRevision!,
    targetNodeId: "root",
    mode: "send",
    input: { text: "parent" },
    agent: { id: "parent" },
  });
  await until(
    () => runtime.backend!.sessions.generations.get(parent.id),
    (run) => run.status === "completed"
  );
  const owner = {
    kind: "chatGeneration" as const,
    sessionId: "parent-session",
    generationId: parent.id,
  };
  const denied = await runtime.backend!.tools.submitOwnedAgent(
    {
      operationId: crypto.randomUUID(),
      toolId: "sub-agent",
      method: "ask",
      agent: { id: "parent" },
      args: { agentId: "child", message: "too deep", delegationDepth: 0 },
    },
    owner
  );
  expect((await finish(denied.id)).error?.code).toBe("SUB_AGENT_DEPTH_LIMIT");
  const target = (await runtime.backend!.agents.get("child"))!;
  target.subAgentConfig!.maxDelegationDepth = 3;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: target.repositoryRevision!,
    agent: target,
  });
  // The newest leaf belongs to a different branch when the original owner's tool settles.
  const latest = (await runtime.backend!.sessions.get(parent.sessionId))!;
  const sibling = await runtime.chatGenerations!.submit({
    operationId: "sibling-generation",
    sessionId: parent.sessionId,
    expectedSessionRevision: latest.detail.repositoryRevision!,
    targetNodeId: "root",
    mode: "send",
    input: { text: "unrelated branch" },
    agent: { id: "parent" },
  });
  await until(
    () => runtime.backend!.sessions.generations.get(sibling.id),
    (run) => run.status === "completed"
  );
  const tool = await runtime.backend!.tools.submitOwnedAgent(
    {
      operationId: crypto.randomUUID(),
      toolId: "sub-agent",
      method: "ask",
      args: {
        agentId: "child",
        message: "child",
        mode: "background",
        delegationDepth: 0,
        callerModelId: "forged",
      },
      agent: { id: "parent" },
    },
    {
      kind: "chatGeneration",
      sessionId: "parent-session",
      generationId: parent.id,
    }
  );
  const handle = result(await finish(tool.id));
  const childTask = await completed(handle.taskId);
  const childRun = await runtime.backend!.sessions.generations.get(
    childTask.generationId!
  );
  expect(childRun.binding.modelId).toBe("temporary");
  expect(childRun.delegationDepth).toBe(3);
  await until(
    () => runtime.backend!.sessions.subAgents.get(handle.taskId),
    (record) => record.delivery === "delivered"
  );
  await runtime.shutdown();
  // Simulate the durable boundary: inference completed, task update/delivery receipt lost.
  const { SessionRepository } = await import("../chat/repository");
  const repository = new SessionRepository(root);
  await repository.subAgents.patch(handle.taskId, (record) => {
    record.snapshot.state = "running";
    delete record.snapshot.result;
    delete record.generationId;
    delete record.snapshot.generationId;
    record.delivery = "pending";
  });
  await repository.close();
  runtime = create();
  const restored = await completed(handle.taskId);
  expect(restored.state).toBe("completed");
  expect(restored.result?.summary).toBe("child reply");
  await until(
    () => runtime.backend!.sessions.subAgents.get(handle.taskId),
    (record) => record.delivery === "delivered"
  );
  const parentSession = await runtime.backend!.sessions.get("parent-session");
  expect(
    Object.values(parentSession!.detail.nodes).filter(
      (node) => node.metadata?.origin?.taskId === handle.taskId
    )
  ).toHaveLength(1);
  expect(
    parentSession!.detail.nodes[`sub-result-${handle.taskId}`].parentId
  ).toBe(parent.assistantNodeId);
  expect(requests).toHaveLength(3);
});
it("propagates foreground tool cancellation and restores interrupted background work without resubmitting", async () => {
  const entered = deferred();
  let signal: AbortSignal | undefined;
  frames = async function* (options) {
    signal = options.signal;
    yield frame("partial");
    entered.resolve();
    await new Promise<void>((done) => {
      signal!.addEventListener("abort", () => done(), { once: true });
      if (signal!.aborted) done();
    });
    signal!.throwIfAborted();
  };
  const tool = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "ask",
    agent: { id: "parent" },
    args: { agentId: "child", message: "foreground wait" },
  });
  await entered.promise;
  await runtime.backend!.tools.cancel(tool.id);
  const foreground = (await runtime.backend!.sessions.subAgents.list())[0];
  await until(
    () => snapshot(foreground.snapshot.taskId),
    (task) => task.state === "cancelled"
  );
  expect(signal?.aborted).toBe(true);
  const bg = result(
    await ask({
      agentId: "child",
      message: "background wait",
      mode: "background",
    })
  );
  await until(
    () => requests.length,
    (count) => count === 2
  );
  await runtime.shutdown();
  runtime = create();
  expect((await completed(bg.taskId)).state).toBe("interrupted");
  expect(requests).toHaveLength(2);
});
it.each(["approve", "deny"] as const)("settles the same child generation after approval decision %s", async (decision) => {
  let round = 0;
  frames = async function* () {
    yield frame(
      ++round === 1
        ? "<<<[TOOL_REQUEST]>>>\ntool_name:「始」sub-approval-fixture「末」,\ncommand:「始」confirm「末」\n<<<[END_TOOL_REQUEST]>>>"
        : "approval completed"
    );
    yield "data: [DONE]\n\n";
  };
  await runtime.backend!.initialize();
  await runtime.backend!.registry.register({
    id: "sub-approval-fixture",
    name: "Confirmation fixture",
    methods: [
      {
        metadata: {
          name: "confirm",
          displayName: "Confirm fixture",
          agentCallable: true,
          approval: "always",
          parameters: [],
          returnType: "string",
        },
        async invoke(_args, context) {
          await context.requestApproval(
            {
              kind: "permission",
              title: "Allow fixture",
              details: { path: "fixture" },
            },
            context.signal
          );
          return "approved fixture";
        },
      },
    ],
  });
  const handle = result(
    await ask({
      agentId: "child",
      message: "ask permission",
      mode: "background",
    })
  );
  const waiting = await until(
    () => snapshot(handle.taskId),
    (task) => task.state === "awaiting_approval"
  );
  expect(waiting.currentOperation?.kind).toBe("approval");
  const pending = (await runtime.backend!.tools.listApprovals()).find(
    (task) => task.owner?.generationId === waiting.generationId
  )!;
  expect(pending).toBeTruthy();
  const projected = await call("subAgents.getApprovals", {
    taskId: handle.taskId,
  });
  expect(projected).toEqual([
    { taskId: pending.id, approval: pending.approval },
  ]);
  const follow = decision === "approve"
    ? await send(followUp(handle, "after approval"))
    : undefined;
  if (follow) {
    expect(follow.queued).toBe(true);
    expect((await snapshot(follow.taskId)).state).toBe("queued");
  }
  const unrelated = await runtime.backend!.tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "sub-approval-fixture",
    method: "confirm",
    args: {},
  });
  await until(
    () => runtime.backend!.tools.read(unrelated.id),
    (read) => read.snapshot.status === "waitingApproval"
  );
  expect(
    await call("subAgents.getApprovals", { taskId: handle.taskId })
  ).toEqual(projected);
  await runtime.backend!.tools.cancel(unrelated.id);
  await runtime.backend!.tools.resolveApproval({
    taskId: pending.id,
    approvalId: pending.approval!.id,
    decision,
  });
  const done = await completed(handle.taskId);
  expect(done.generationId).toBe(waiting.generationId);
  if (decision === "deny") {
    expect(done.state).toBe("failed");
    expect(done.error?.message).toContain("拒绝");
    expect(done.result).toBeUndefined();
    expect(round).toBe(1);
  } else {
    expect(done.state).toBe("completed");
    expect(done.result?.summary).toContain("approval completed");
  }
  if (follow) {
    expect((await completed(follow.taskId)).state).toBe("completed");
    expect(JSON.stringify(requests.at(-1)!.body)).toContain("approval completed");
  }
  const audited = decision === "approve" ? "approved" : "denied";
  expect(done.approvals).toEqual([
    expect.objectContaining({
      requestId: pending.approval!.id,
      decision: decision === "approve" ? "approved" : "rejected",
      origin: "manual",
    }),
  ]);
  await runtime.backend!.sessions.subAgents.patch(handle.taskId, (record) => {
    delete record.snapshot.approvals;
    if (decision === "deny") {
      // Archive taken between the terminal tool checkpoint and subtask settlement.
      record.snapshot.state = record.snapshot.phase = "running";
      delete record.snapshot.error;
    }
  });
  const exported = (await call("sessions.exportRepository", null)) as string;
  const { SessionRepository } = await import("../chat/repository");
  const importedRoot = path.join(root, "restored-audit");
  const relative = `llm-chat/session-transfer/${crypto.randomUUID()}.sqlite`;
  await fs.mkdir(path.dirname(path.join(importedRoot, relative)), {
    recursive: true,
  });
  await fs.copyFile(exported, path.join(importedRoot, relative));
  const restoredRepository = new SessionRepository(importedRoot);
  try {
    await restoredRepository.importRepository({
      operationId: "restore-audit",
      relative,
      merge: false,
    });
    const restored = (await restoredRepository.subAgents.get(handle.taskId)).snapshot;
    expect(restored.approvals).toEqual(done.approvals);
    expect(restored.state).toBe(done.state);
    expect(restored.error?.message).toBe(done.error?.message);
  } finally {
    await restoredRepository.close();
  }
  await runtime.shutdown();
  runtime = create();
  const history = (await call("subAgents.getApprovals", {
    taskId: handle.taskId,
  })) as {
    taskId: string;
    approval: { status: string; audit: { origin: string } };
  }[];
  expect(history).toHaveLength(1);
  expect(history[0].approval.status).toBe(audited);
  expect(history[0].approval.audit.origin).toBe("manual");
});
it("links nested delegations to their accepted parent and permits ancestor task access", async () => {
  let round = 0;
  frames = async function* () {
    yield frame(
      ++round === 1
        ? "<<<[TOOL_REQUEST]>>>\ntool_name:「始」sub-agent「末」,\ncommand:「始」ask「末」,\nagentId:「始」child「末」,\nmessage:「始」nested child work「末」\n<<<[END_TOOL_REQUEST]>>>"
        : `nested reply ${round}`
    );
    yield "data: [DONE]\n\n";
  };
  const top = result(await ask({ agentId: "child", message: "nested start" }));
  expect(top.response).toBe("nested reply 3");
  const records = await runtime.backend!.sessions.subAgents.list();
  const nested = records.find(
    (record) => record.snapshot.parentTaskId === top.taskId
  )!;
  expect(nested).toBeTruthy();
  expect(
    (await runtime.backend!.sessions.get(nested.snapshot.childSessionId))?.index
      .subAgent
  ).toMatchObject({
    parentSessionId: top.childSessionId,
    parentTaskId: top.taskId,
    title: "nested child work",
  });
  const run = await runtime.backend!.sessions.generations.get(
    nested.generationId!
  );
  expect(run.delegationDepth).toBe(2);
  const follow = await send(followUp(nested.snapshot, "human follow-up"));
  const human = await completed(follow.taskId);
  expect(human).toMatchObject({
    owner: { kind: "user" },
    callerAgent: { kind: "user" },
    parentSessionId: top.childSessionId,
    parentTaskId: top.taskId,
    state: "completed",
  });
  expect(
    (await runtime.backend!.sessions.generations.get(human.generationId!))
      .delegationDepth
  ).toBe(2);
  expect(
    (await runtime.backend!.sessions.subAgents.get(human.taskId)).delivery
  ).toBe("none");
  const inspect = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "get_task_status",
    agent: { id: "parent" },
    args: { taskId: nested.snapshot.taskId },
  });
  expect(
    JSON.parse((await finish(inspect.id)).result as string).status.state
  ).toBe("completed");
  const foreign = await runtime.backend!.tools.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "sub-agent",
    method: "get_task_status",
    agent: { id: "other" },
    args: { taskId: nested.snapshot.taskId },
  });
  expect((await finish(foreign.id)).error?.code).toBe(
    "SUB_AGENT_ACCESS_DENIED"
  );
});
it("adopts old handles beside existing backend tasks, permits explicit continuation, and never replays historical execution or notifications", async () => {
  const existing = result(
    await ask({ agentId: "child", message: "current backend task" })
  );
  const saved = await snapshot(existing.taskId);
  const { SessionRepository } = await import("../chat/repository");
  const { openSessionDatabase } = await import("../chat/database");
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: {
      id: "legacy-parent",
      name: "Parent",
      createdAt: "2026-11-01",
      updatedAt: "2026-11-01",
      messageCount: 0,
      rootNodeId: "root",
      activeLeafId: "root",
      history: [],
      historyIndex: -1,
      nodes: {
        root: {
          id: "root",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: [],
          status: "complete",
        },
      },
    },
  });
  await runtime.shutdown();
  // Upgrade fixture: an earlier repository already owns sessions and current tasks,
  // but has not yet consumed the window-owned sub-agent files.
  const db = await openSessionDatabase(
    path.join(root, "llm-chat/session-repository.sqlite")
  );
  db.prepare(
    "DELETE FROM metadata WHERE id='subAgentsMigrationComplete'"
  ).run();
  db.close();
  await fs.mkdir(path.join(root, "background-tasks"), { recursive: true });
  await fs.writeFile(
    path.join(root, "background-tasks/tasks.json"),
    JSON.stringify({
      tasks: [
        { ...saved, state: "failed" },
        {
          ...saved,
          taskId: "legacy-task",
          conversationId: "legacy-conversation",
          parentSessionId: "legacy-parent",
          state: "running",
          seq: 7,
          generationId: undefined,
          result: undefined,
        },
      ],
    }),
    "utf8"
  );
  await fs.mkdir(path.join(root, "sub-agent"), { recursive: true });
  await fs.writeFile(
    path.join(root, "sub-agent/conversations.json"),
    JSON.stringify({
      conversations: [
        {
          conversationId: "orphan-conversation",
          agentId: "child",
          sessionId: existing.childSessionId,
          createdAt: saved.createdAt,
          lastUsedAt: saved.updatedAt,
        },
      ],
    }),
    "utf8"
  );
  runtime = create();
  const imported = (await call("subAgents.getTask", {
    taskId: "legacy-task",
  })) as SubAgentTaskSnapshot;
  expect(imported).toMatchObject({ state: "interrupted", seq: 8 });
  expect(imported.generationId).toBeUndefined();
  await expect(send(followUp(imported, "resume"))).rejects.toThrow(
    "SUB_AGENT_BINDING_UNAVAILABLE"
  );
  expect((await snapshot(existing.taskId)).state).toBe("completed");
  expect(
    await call("subAgents.getApprovals", { taskId: imported.taskId })
  ).toEqual([]);
  expect(
    await call("subAgents.cancelTask", { taskId: imported.taskId })
  ).toEqual(imported);
  expect(requests).toHaveLength(1);
  expect(
    Object.keys(
      (await runtime.backend!.sessions.get("legacy-parent"))!.detail.nodes
    )
  ).toEqual(["root"]);
  const guidance = {
    operationId: "legacy-guidance",
    taskId: imported.taskId,
    message: "legacy guidance",
  };
  await call("subAgents.sendMessage", guidance);
  await call("subAgents.sendMessage", guidance);
  const denied = await ask(
    {
      agentId: "child",
      message: "stolen",
      conversationId: "legacy-conversation",
    },
    "other"
  );
  expect(denied.error?.code).toBe("SUB_AGENT_ACCESS_DENIED");
  const orphan = await ask({
    agentId: "child",
    message: "unknown ownership",
    conversationId: "orphan-conversation",
  });
  expect(orphan.error?.code).toBe("SUB_AGENT_ACCESS_DENIED");
  const continued = result(
    await ask({
      agentId: "child",
      message: "resume explicitly",
      conversationId: "legacy-conversation",
    })
  );
  expect(continued.childSessionId).toBe(existing.childSessionId);
  expect(continued.taskId).not.toBe(imported.taskId);
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1])).toContain("legacy guidance");
  const child = (await runtime.backend!.sessions.get(existing.childSessionId))!;
  expect(
    Object.values(child.detail.nodes).filter(
      (node) => getMessageText(node) === "legacy guidance"
    )
  ).toHaveLength(1);
  await runtime.shutdown();
  const repository = new SessionRepository(root);
  expect((await repository.subAgents.get("legacy-task")).snapshot).toEqual(
    imported
  );
  expect(
    Object.keys((await repository.get("legacy-parent"))!.detail.nodes)
  ).toEqual(["root"]);
  await repository.close();
});
it("requires settled work before restoring, fences old guidance and delivers the restored interruption independently of the observer", async () => {
  const entered = deferred(),
    released = deferred();
  let signal: AbortSignal | undefined;
  frames = async function* (options) {
    const activeSignal = options.signal;
    if (!activeSignal)
      throw new Error("fixture requires a cancellable request");
    signal = activeSignal;
    entered.resolve();
    yield frame("partial before restore");
    await Promise.race([
      released.promise,
      new Promise<void>((resolve) =>
        activeSignal.addEventListener("abort", () => resolve(), {
          once: true,
        })
      ),
    ]);
    activeSignal.throwIfAborted();
    yield "data: [DONE]\n\n";
  };
  const handle = result(
    await ask({
      agentId: "child",
      message: "run before restore",
      mode: "background",
    })
  );
  await entered.promise;
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: {
      id: "restore-parent",
      name: "Parent",
      createdAt: "2026-11-08",
      updatedAt: "2026-11-08",
      messageCount: 0,
      rootNodeId: "root",
      activeLeafId: "root",
      history: [],
      historyIndex: -1,
      nodes: {
        root: {
          id: "root",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: [],
          status: "complete",
        },
      },
    },
  });
  // Attach the trusted background-parent relation; inference stays owned by the real runtime.
  await runtime.backend!.sessions.subAgents.patch(handle.taskId, (record) => {
    record.snapshot.parentSessionId = "restore-parent";
    if (record.source !== "legacy") record.delivery = "pending";
  });
  const archived = (await call("sessions.exportRepository", null)) as string;
  const relative = `llm-chat/session-transfer/${crypto.randomUUID()}.sqlite`;
  await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true });
  await fs.copyFile(archived, path.join(root, relative));
  const originalRecord = await runtime.backend!.sessions.subAgents.get(
    handle.taskId
  );
  const original = originalRecord.snapshot;
  const guidance = {
    operationId: "guidance-across-restore",
    taskId: handle.taskId,
    message: "retry after restore",
  };
  await expect(
    call("sessions.importRepository", {
      operationId: "restore-live-subtask",
      relative,
      merge: false,
    })
  ).rejects.toThrow("REPOSITORY_CHAT_ACTIVE");
  await call("subAgents.cancelTask", { taskId: handle.taskId });
  await until(
    async () =>
      runtime.backend!.chatSessions.usesToolResults(
        original.generationId ?? ""
      ),
    (active) => !active
  );
  await call("sessions.importRepository", {
    operationId: "restore-live-subtask",
    relative,
    merge: false,
  });
  const restored = await completed(handle.taskId);
  expect(restored.state).toBe("interrupted");
  expect(restored.seq).toBeGreaterThan(original.seq);
  expect(signal?.aborted).toBe(true);
  expect(requests).toHaveLength(1);
  await expect(
    runtime.backend!.sessions.subAgents.appendGuidance(
      handle.taskId,
      originalRecord.epoch,
      {
        operationId: guidance.operationId,
        sessionId: handle.childSessionId,
        node: {
          id: "stale-guidance",
          parentId: null,
          childrenIds: [],
          role: "user",
          content: textMessageParts(guidance.message),
          status: "complete",
        },
      }
    )
  ).rejects.toMatchObject({ code: "SUB_AGENT_RECORD_CHANGED" });
  await until(
    () => runtime.backend!.sessions.get("restore-parent"),
    (saved) =>
      Object.values(saved!.detail.nodes).filter(
        (node) => node.metadata?.origin?.taskId === handle.taskId
      ).length === 1
  );
  let child = (await runtime.backend!.sessions.get(handle.childSessionId))!;
  expect(
    Object.values(child.detail.nodes).filter(
      (node) => getMessageText(node) === guidance.message
    )
  ).toHaveLength(0);
  await call("subAgents.sendMessage", guidance);
  await call("subAgents.sendMessage", guidance);
  child = (await runtime.backend!.sessions.get(handle.childSessionId))!;
  expect(
    Object.values(child.detail.nodes).filter(
      (node) => getMessageText(node) === guidance.message
    )
  ).toHaveLength(1);
  frames = async function* () {
    yield frame("continued after restore");
    yield "data: [DONE]\n\n";
  };
  const continued = result(
    await ask({
      agentId: "child",
      message: "continue explicitly",
      conversationId: handle.conversationId,
    })
  );
  expect(continued.childSessionId).toBe(handle.childSessionId);
  expect(continued.response).toBe("continued after restore");
  expect(requests).toHaveLength(2);
  released.resolve();
});
it("serves bounded public subtask history while preserving cold dispatch replay and continuation authorization", async () => {
  const args = {
    agentId: "child",
    message: "remember this",
    mode: "background",
  };
  const original = await ask(args);
  const handle = result(original);
  await completed(handle.taskId);
  await until(
    () => runtime.backend!.sessions.subAgents.get(handle.taskId),
    (record) =>
      record.delivery !== "pending" &&
      !runtime.backend!.chatSessions.usesToolResults(record.generationId ?? "")
  );
  const { openSessionDatabase } = await import("../chat/database");
  const db = await openSessionDatabase(
    path.join(root, "llm-chat/session-repository.sqlite")
  );
  try {
    db.prepare(
      "UPDATE sub_agent_tasks SET body_json=json_set(body_json,'$.snapshot.updatedAt','2020-01-01T00:00:00.000Z') WHERE id=?"
    ).run(handle.taskId);
  } finally {
    db.close();
  }
  expect(await call("subAgents.listTasks", null)).toEqual([]);
  const page = (await call("subAgents.taskHistory", {
    limit: 1,
  })) as import("../../shared/runtime/sub-agents").SubAgentHistoryPage;
  expect(page.tasks.map((task) => task.taskId)).toEqual([handle.taskId]);
  expect(
    (
      (await call("subAgents.getTask", {
        taskId: handle.taskId,
      })) as SubAgentTaskSnapshot
    ).state
  ).toBe("completed");
  for (const invalid of [
    { limit: 0 },
    { limit: 101 },
    { limit: 1, other: true },
    { limit: 1, childSessionId: "" },
    { limit: 1, before: { createdAt: "bad", taskId: handle.taskId } },
    { limit: 1, before: { createdAt: page.tasks[0].createdAt, taskId: "" } },
  ])
    await expect(call("subAgents.taskHistory", invalid)).rejects.toThrow(
      "INVALID_ARGUMENTS"
    );
  const requestsBefore = requests.length;
  const replay = await runtime.backend!.tools.submitAgent({
    operationId: original.operationId,
    toolId: "sub-agent",
    method: "ask",
    args,
    agent: { id: "parent" },
  });
  expect(replay.id).toBe(original.id);
  expect(requests).toHaveLength(requestsBefore);
  const denied = await ask(
    {
      agentId: "child",
      message: "take over",
      conversationId: handle.conversationId,
    },
    "other"
  );
  expect(denied.error?.code).toBe("SUB_AGENT_ACCESS_DENIED");
  const continued = result(
    await ask({
      agentId: "child",
      message: "continue",
      conversationId: handle.conversationId,
    })
  );
  expect(continued.childSessionId).toBe(handle.childSessionId);
  expect(requests).toHaveLength(requestsBefore + 1);
  await ask({ agentId: "child", message: "another session" });
  const filter = { limit: 1, childSessionId: handle.childSessionId };
  const recent = (await call(
    "subAgents.taskHistory",
    filter
  )) as SubAgentHistoryPage;
  expect(recent.tasks).toMatchObject([
    { taskId: continued.taskId, requestPreview: "continue" },
  ]);
  const older = (await call("subAgents.taskHistory", {
    ...filter,
    before: recent.next,
  })) as SubAgentHistoryPage;
  expect(older.tasks).toMatchObject([
    { taskId: handle.taskId, requestPreview: "remember this" },
  ]);
  expect(older.next).toBeUndefined();
});
it("clears only task-owned summaries through the public command, retaining independent outputs, identity and restart receipts", async () => {
  const args = { agentId: "child", message: "keep this conversation" };
  const original = await ask(args),
    handle = result(original);
  await until(
    () => runtime.backend!.sessions.subAgents.get(handle.taskId),
    (record) =>
      record.delivery !== "pending" &&
      !runtime.backend!.chatSessions.usesToolResults(record.generationId ?? "")
  );
  const before = await snapshot(handle.taskId),
    child = await runtime.backend!.sessions.get(handle.childSessionId),
    originalTool = await runtime.backend!.tools.read(original.id);
  const command = { taskId: handle.taskId };
  const { openSessionDatabase } = await import("../chat/database");
  const db = await openSessionDatabase(
    path.join(root, "llm-chat/session-repository.sqlite")
  );
  try {
    db.exec(
      "CREATE TRIGGER fail_public_clear BEFORE UPDATE OF body_json ON sub_agent_tasks BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;"
    );
    await expect(call("subAgents.clearTaskResult", command)).rejects.toThrow(
      "SUB_AGENT_RESULT_NOT_CLEARED"
    );
    expect(await snapshot(handle.taskId)).toEqual(before);
  } finally {
    db.exec("DROP TRIGGER fail_public_clear");
    db.close();
  }
  const cleared = (await call(
    "subAgents.clearTaskResult",
    command
  )) as SubAgentTaskSnapshot;
  expect(cleared.result).toBeUndefined();
  expect(cleared.updatedAt).toBe(before.updatedAt);
  expect(cleared.seq).toBe(before.seq + 1);
  expect(cleared.resultClearedAt).toEqual(expect.any(String));
  expect(await call("subAgents.clearTaskResult", command)).toEqual(cleared);
  expect(await runtime.backend!.sessions.get(handle.childSessionId)).toEqual(
    child
  );
  expect(
    (await runtime.backend!.tools.read(original.id)).snapshot.result
  ).toEqual(originalTool.snapshot.result);
  await expect(
    call("subAgents.clearTaskResult", { ...command, all: true })
  ).rejects.toThrow("INVALID_ARGUMENTS");
  const requestsBefore = requests.length;
  await expect(
    runtime.subAgents!.ask(args, {
      taskId: original.id,
      signal: new AbortController().signal,
    } as import("../tools/types").ToolCallContext)
  ).rejects.toMatchObject({ code: "SUB_AGENT_RESULT_CLEARED" });
  expect(requests).toHaveLength(requestsBefore);
  const replay = await runtime.backend!.tools.submitAgent({
    operationId: original.operationId,
    toolId: "sub-agent",
    method: "ask",
    args,
    agent: { id: "parent" },
  });
  expect(replay.id).toBe(original.id);
  const previous = runtime.subAgents!;
  await runtime.shutdown();
  await expect(previous.clearResult(handle.taskId)).rejects.toMatchObject({
    code: "SUB_AGENT_STOPPED",
  });
  runtime = create();
  expect(await call("subAgents.getTask", command)).toEqual(cleared);
  const continued = result(
    await ask({
      agentId: "child",
      message: "continue explicitly",
      conversationId: handle.conversationId,
    })
  );
  expect(continued.childSessionId).toBe(handle.childSessionId);
});
it("keeps active and foreground-consumed summaries leased until their original reader finishes", async () => {
  const entered = deferred(),
    release = deferred();
  frames = async function* () {
    entered.resolve();
    await release.promise;
    yield frame("protected answer");
    yield "data: [DONE]\n\n";
  };
  const args = { agentId: "child", message: "wait for my answer" };
  const pending = ask(args);
  await entered.promise;
  const active = (await runtime.backend!.sessions.subAgents.working())[0];
  await expect(
    call("subAgents.clearTaskResult", { taskId: active.snapshot.taskId })
  ).rejects.toThrow("SUB_AGENT_RESULT_IN_USE");
  await expect(
    call("repositories.compactStorage", { key: "sessions" })
  ).rejects.toThrow("REPOSITORY_SUB_AGENTS_ACTIVE");
  release.resolve();
  const original = await pending,
    handle = result(original);
  await until(
    () => runtime.backend!.sessions.subAgents.get(handle.taskId),
    (record) =>
      record.delivery !== "pending" &&
      !runtime.backend!.chatSessions.usesToolResults(record.generationId ?? "")
  );
  const reading = deferred(),
    readRelease = deferred();
  const repository = runtime.backend!.sessions,
    originalGet = repository.get.bind(repository);
  const spy = vi.spyOn(repository, "get").mockImplementation(async (id) => {
    const saved = await originalGet(id);
    if (id === handle.childSessionId) {
      reading.resolve();
      await readRelease.promise;
    }
    return saved;
  });
  const replay = runtime.subAgents!.ask(args, {
    taskId: original.id,
    signal: new AbortController().signal,
  } as import("../tools/types").ToolCallContext);
  try {
    await reading.promise;
    await expect(
      call("repositories.compactStorage", { key: "sessions" })
    ).rejects.toThrow("REPOSITORY_SUB_AGENTS_ACTIVE");
    await expect(
      call("subAgents.clearTaskResult", { taskId: handle.taskId })
    ).rejects.toThrow("SUB_AGENT_RESULT_IN_USE");
  } finally {
    readRelease.resolve();
    spy.mockRestore();
  }
  expect(JSON.parse((await replay).result).response).toBe("protected answer");
  const lease = vi
    .spyOn(runtime.backend!.chatSessions, "usesToolResults")
    .mockReturnValue(true);
  try {
    await expect(
      call("subAgents.clearTaskResult", { taskId: handle.taskId })
    ).rejects.toThrow("SUB_AGENT_RESULT_IN_USE");
  } finally {
    lease.mockRestore();
  }
  expect(
    (
      (await call("subAgents.clearTaskResult", {
        taskId: handle.taskId,
      })) as SubAgentTaskSnapshot
    ).result
  ).toBeUndefined();
});
