// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../services";
import { createNativeToolPlan } from "./execution/native-tools";
import { runNativeBatch } from "./execution/native-batch";
import { deferred, until } from "../tools/__tests__/fixture";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import type { ToolMethod } from "../tools/types";
import type { SessionDocument } from "../../shared/runtime/sessions";
let root: string, backend: BackendServices, agent: ChatAgent;
const request = (method = "echo", text = "hello", toolId = "cycle-fixture") =>
  `<<<[TOOL_REQUEST]>>>\ntool_name:「始」${toolId}「末」,\ncommand:「始」${method}「末」,\ntext:「始」${text}「末」\n<<<[END_TOOL_REQUEST]>>>`;
const method = (
  name: string,
  invoke: ToolMethod["invoke"],
  extra: Partial<ToolMethod["metadata"]> = {}
): ToolMethod => ({
  metadata: {
    name,
    displayName: name,
    returnType: "object",
    agentCallable: true,
    parameters: [{ name: "text", type: "string", required: true }],
    ...extra,
  },
  invoke,
});
const session = (): SessionDocument => ({
  id: "session",
  name: "Chat",
  createdAt: "2026-11-08",
  updatedAt: "2026-11-08",
  messageCount: 1,
  rootNodeId: "root",
  activeLeafId: "user",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: ["user"],
      role: "system",
      content: [],
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      role: "user",
      content: textMessageParts("Hi"),
      status: "complete",
    },
  },
});
async function saveAgent() {
  await backend.agents.save({
    agent,
    expectedRevision: agent.repositoryRevision ?? null,
    operationId: crypto.randomUUID(),
  });
  agent = (await backend.agents.get(agent.id))!;
}
async function accept() {
  const current = (await backend.sessions.get("session"))!;
  const nodeId = "assistant-" + crypto.randomUUID();
  const receipt = await backend.chatSessions.accept(
    {
      operationId: crypto.randomUUID(),
      sessionId: "session",
      expectedSessionRevision: current.index.repositoryRevision!,
      targetNodeId: "user",
      mode: "reply",
      agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
    },
    async (draft) => {
      draft.nodes.user.childrenIds.push(nodeId);
      draft.nodes[nodeId] = {
        id: nodeId,
        parentId: "user",
        childrenIds: [],
        role: "assistant",
        content: [],
        status: "generating",
      };
      return {
        session: draft,
        assistantNodeId: nodeId,
        binding: {
          agentId: agent.id,
          agentRevision: agent.repositoryRevision!,
          modelId: "model",
          profileId: "profile",
        },
      };
    }
  );
  const owner = backend.chatSessions.getScope(receipt.id)!;
  await owner.start();
  return { owner, scope: backend.chatTools.createScope(owner) };
}
const run = (
  scope: Awaited<ReturnType<typeof accept>>["scope"],
  text: string,
  approve = async () => "approved" as const,
  config = agent.toolCallConfig!
) =>
  scope.processCycle(
    text,
    config,
    approve,
    () => {},
    { id: "ignored-caller" },
    undefined,
    undefined
  );
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-tool-cycle-"));
  backend = new BackendServices({ root });
  await backend.call("tools.list", null);
  await backend.sessions.save({
    session: session(),
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  agent = {
    id: "agent",
    name: "Agent",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-11-08",
    parameters: {},
    presetMessages: [],
    greetings: [],
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      defaultToolEnabled: true,
      defaultAutoApprove: true,
    },
    extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
  };
  await saveAgent();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await backend.shutdown();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});

// Protect the production cycle and durable parent/cancellation contract, across real owners.
it("passes original user authorization and current-cycle evidence from the executing branch", async () => {
  await backend.registry.register({
    id: "cycle-fixture",
    name: "Fixture",
    methods: [method("echo", async (args) => args)],
  });
  const { owner, scope } = await accept();
  const submit = vi.spyOn(backend.tools, "submitOwnedAgent");
  owner.session.nodes.user.content = textMessageParts("修复本地项目启动错误");
  owner.session.nodes[owner.receipt.assistantNodeId].childrenIds.push(
    "evidence"
  );
  owner.session.nodes.evidence = {
    id: "evidence",
    parentId: owner.receipt.assistantNodeId,
    childrenIds: ["current"],
    role: "tool",
    status: "complete",
    content: textMessageParts("启动错误：缺少依赖 vite"),
  };
  owner.session.nodes.current = {
    id: "current",
    parentId: "evidence",
    childrenIds: [],
    role: "assistant",
    status: "generating",
    content: textMessageParts("先补齐依赖，再验证启动"),
  };
  await scope.processCycle(
    request(),
    agent.toolCallConfig!,
    undefined,
    () => {},
    { id: agent.id },
    undefined,
    undefined,
    undefined,
    undefined,
    "current"
  );
  expect(submit.mock.calls[0][4]).toMatchObject({
    userMessages: [{ messageId: "user", text: "修复本地项目启动错误" }],
    recentActivity: [
      {
        messageId: "evidence",
        source: "tool",
        text: "启动错误：缺少依赖 vite",
      },
      {
        messageId: "current",
        source: "assistant",
        text: "先补齐依赖，再验证启动",
      },
    ],
  });
  await owner.finish("completed");
});

it("runs production VCP parsing, typed task admission and result formatting under the generation identity", async () => {
  const unrelatedMethods = vi.fn(async () => {
    throw new Error("Unrelated provider unavailable");
  });
  await backend.registry.register({
    id: "unrelated-dynamic-provider",
    name: "Unrelated provider",
    methods: [],
    getMethods: unrelatedMethods,
  });
  const invoke = vi.fn(async (args: Parameters<ToolMethod["invoke"]>[0]) => ({
    result: { text: args.text },
    executionMetadata: { sourceCount: 2 },
  }));
  await backend.registry.register({
    id: "cycle:fixture",
    name: "Fixture",
    methods: [],
    getMethods: async () => [method("echo", invoke)],
  });
  const { owner, scope } = await accept();
  const result = await run(
    scope,
    "```\n" +
      request("echo", "ignored", "cycle:fixture") +
      "\n```\n" +
      request("echo", "first", "cycle:fixture") +
      request("echo", "second", "cycle:fixture")
  );
  expect(result.parsedRequests).toHaveLength(2);
  expect(result.executionResults).toMatchObject([
    {
      status: "success",
      result: '{"text":"first"}',
      metadata: { sourceCount: 2, approvalOrigin: "rule" },
    },
    { status: "success", result: '{"text":"second"}' },
  ]);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(unrelatedMethods).not.toHaveBeenCalled();
  const tasks = await backend.tools.list();
  expect(tasks).toHaveLength(2);
  expect(
    tasks.every(
      (task) =>
        task.owner?.generationId === owner.receipt.id &&
        task.owner.sessionId === "session" &&
        task.agent?.id === agent.id
    )
  ).toBe(true);
  expect(scope.formatCycleResults(result.executionResults, "vcp")).toContain(
    "first"
  );
  await owner.finish("completed");
  expect((await backend.tools.list()).map((task) => task.status)).toEqual([
    "completed",
    "completed",
  ]);
});

it("keeps parallel human approvals durable and waiting until the last decision, preserving denial", async () => {
  agent.toolCallConfig!.defaultAutoApprove = false;
  await saveAgent();
  const invoke = vi.fn(() => "ok");
  await backend.registry.register({
    id: "cycle-fixture",
    name: "Fixture",
    methods: [method("echo", invoke)],
  });
  const { owner, scope } = await accept();
  const pending = new Promise<"approved">(() => {});
  const result = run(
    scope,
    request("echo", "one") + request("echo", "two"),
    () => pending
  );
  const tasks = await until(
    () => backend.tools.listApprovals(),
    (tasks) => tasks.length === 2
  );
  await until(
    () => owner.snapshot.status,
    (status) => status === "waitingApproval"
  );
  expect(invoke).not.toHaveBeenCalled();
  await backend.tools.resolveApproval({
    taskId: tasks[0].id,
    approvalId: tasks[0].approval!.id,
    decision: "approve",
  });
  await until(
    () => backend.tools.list(),
    (list) => list.some((task) => task.status === "completed")
  );
  await scope.flush();
  expect(owner.snapshot.status).toBe("waitingApproval");
  await backend.tools.resolveApproval({
    taskId: tasks[1].id,
    approvalId: tasks[1].approval!.id,
    decision: "deny",
  });
  const settled = await result;
  expect(settled.executionResults[1].metadata).toMatchObject({
    approvalOrigin: "manual",
    approvalAudit: { origin: "manual" },
  });
  expect(settled.executionResults.map((entry) => entry.status)).toEqual([
    "success",
    "denied",
  ]);
  expect(owner.snapshot.status).toBe("running");
  expect(invoke).toHaveBeenCalledTimes(1);
  await owner.finish("completed");
});

it("presents all approvals together but runs in request order even when the middle request is denied first", async () => {
  agent.toolCallConfig!.defaultAutoApprove = false;
  await saveAgent();
  const seen: string[] = [];
  await backend.registry.register({
    id: "cycle-fixture",
    name: "Fixture",
    methods: [
      method("echo", async (args) => {
        seen.push(String(args.text));
        return args;
      }),
    ],
  });
  const { owner, scope } = await accept();
  const result = run(
    scope,
    ["one", "two", "three"].map((t) => request("echo", t)).join(""),
    () => new Promise(() => {})
  );
  const tasks = await until(
    () => backend.tools.listApprovals(),
    (tasks) => tasks.length === 3
  );
  for (const index of [1, 2, 0]) {
    const task = tasks[index];
    await backend.tools.resolveApproval({
      taskId: task.id,
      approvalId: task.approval!.id,
      decision: index === 1 ? "deny" : "approve",
    });
  }
  expect((await result).executionResults.map((r) => r.status)).toEqual([
    "success",
    "denied",
    "success",
  ]);
  expect(seen).toEqual(["one", "three"]);
  await owner.finish("completed");
});

it("cancels and drains only its owned task when the parent stops, leaving a sibling generation alive", async () => {
  const entered = new Set<string>(),
    released = new Set<string>();
  await backend.registry.register({
    id: "cycle-fixture",
    name: "Fixture",
    methods: [
      method("echo", async (args, context) => {
        const text = String(args.text);
        entered.add(text);
        try {
          await new Promise<void>((resolve) => {
            context.signal.addEventListener("abort", () => resolve(), {
              once: true,
            });
            if (context.signal.aborted) resolve();
          });
          return text;
        } finally {
          released.add(text);
        }
      }),
    ],
  });
  const a = await accept(),
    b = await accept();
  const first = run(a.scope, request("echo", "a")),
    second = run(b.scope, request("echo", "b"));
  await until(
    () => entered.size,
    (size) => size === 2
  );
  await a.owner.cancel();
  await first;
  expect(released.has("a")).toBe(true);
  expect(released.has("b")).toBe(false);
  expect((await backend.tools.list()).map((task) => task.status)).toEqual([
    "cancelled",
    "running",
  ]);
  expect(b.owner.signal.aborted).toBe(false);
  await b.owner.cancel();
  await second;
  expect(released.has("b")).toBe(true);
});

it("waits for late durable submission acknowledgements and invocation cleanup during cancellation", async () => {
  const ack = deferred(),
    cleanup = deferred();
  let entered = false,
    stopped = false;
  await backend.registry.register({
    id: "cycle-fixture",
    name: "Fixture",
    methods: [
      method("echo", async (_args, context) => {
        entered = true;
        await new Promise<void>((resolve) => {
          context.signal.addEventListener("abort", () => resolve(), {
            once: true,
          });
          if (context.signal.aborted) resolve();
        });
        await cleanup.promise;
        stopped = true;
        return "late";
      }),
    ],
  });
  const original = backend.tools.submitOwnedAgent.bind(backend.tools);
  vi.spyOn(backend.tools, "submitOwnedAgent").mockImplementation(
    async (...args) => {
      const receipt = await original(...args);
      await ack.promise;
      return receipt;
    }
  );
  const { owner, scope } = await accept();
  const output = run(scope, request());
  await until(
    () => entered,
    (value) => value
  );
  let cancelled = false;
  const cancellation = owner.cancel().then(() => {
    cancelled = true;
  });
  try {
    await until(
      () => owner.signal.aborted,
      (value) => value
    );
    expect(cancelled).toBe(false);
    ack.resolve();
    await until(
      () => backend.tools.list(),
      (tasks) => tasks[0]?.status === "cancelled"
    );
    expect(cancelled).toBe(false);
    expect(stopped).toBe(false);
  } finally {
    ack.resolve();
    cleanup.resolve();
  }
  await cancellation;
  await output;
  expect(stopped).toBe(true);
  expect((await backend.tools.list())[0].owner?.generationId).toBe(
    owner.receipt.id
  );
});

it("retains owned receipts after Agent deletion and restart, rejecting changed parent provenance and public injection", async () => {
  const invoke = vi.fn(() => "ok");
  await backend.registry.register({
    id: "cycle-fixture",
    name: "Fixture",
    methods: [method("echo", invoke)],
  });
  const command = {
    operationId: crypto.randomUUID(),
    toolId: "cycle-fixture",
    method: "echo",
    args: { text: "one" },
    agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
  };
  const parent = {
    kind: "chatGeneration" as const,
    generationId: "generation",
    sessionId: "session",
  };
  const receipt = await backend.tools.submitOwnedAgent(command, parent);
  await until(
    () => backend.tools.list(),
    (tasks) => tasks[0]?.status === "completed"
  );
  await backend.agents.delete({
    id: agent.id,
    expectedRevision: agent.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  expect((await backend.tools.submitOwnedAgent(command, parent)).id).toBe(
    receipt.id
  );
  await expect(
    backend.tools.submitOwnedAgent(command, {
      ...parent,
      generationId: "other",
    })
  ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
  expect(() =>
    backend.tools.submitAgent({ ...command, owner: parent } as typeof command)
  ).toThrow();
  await backend.shutdown();
  backend = new BackendServices({ root });
  expect(await backend.tools.submitOwnedAgent(command, parent)).toMatchObject({
    id: receipt.id,
    owner: parent,
    status: "completed",
  });
  expect(invoke).toHaveBeenCalledTimes(1);
});

// Exercise the same saved-agent admission and durable approvals as ordinary chat.
async function scriptFixture(invoke?: ToolMethod["invoke"]) {
  if (invoke)
    await backend.registry.register({
      id: "cycle-fixture",
      name: "Fixture",
      methods: [method("echo", invoke)],
    });
  const { owner, scope } = await accept();
  const config = { ...agent.toolCallConfig!, nativeOrchestration: true };
  const discovery = await backend.discovery.createScope({ id: agent.id });
  const plan = createNativeToolPlan(
    "openai-responses",
    discovery
      .getToolDefinitions({})
      .filter((t) => t.toolId === (invoke ? "cycle-fixture" : "agent-assets")),
    config
  );
  async function script(code: string) {
    const [request] = await plan.parseCalls([
      {
        id: "parent",
        type: "function",
        function: { name: "orchestrate", arguments: JSON.stringify({ code }) },
      },
    ]);
    return runNativeBatch(
      request,
      plan,
      async (child, signal) => {
        const cycle = await scope.processCycle(
          [child],
          config,
          undefined,
          () => {},
          { id: agent.id },
          undefined,
          undefined,
          owner.signal,
          undefined,
          undefined,
          signal
        );
        return cycle.executionResults[0];
      },
      owner.signal,
      config
    );
  }
  return { owner, script };
}

it("serializes 11 ordinary same-round asset edits against the shared agent revision", async () => {
  agent.assets = Array.from({ length: 11 }, (_, i) => ({
    id: "表情" + i,
    type: "image",
    filename: i + ".png",
    path: "assets/" + i + ".png",
  }));
  await saveAgent();
  const { owner, scope } = await accept();
  const requests = agent.assets.map(({ id }, i) =>
    request("update_asset", id, "agent-assets").replace(
      `text:「始」${id}「末」`,
      `ref:「始」agent-asset://self/default/${id}「末」,\ndescription:「始」用途${i}「末」`
    )
  );
  const result = await run(scope, requests.join("\n"));
  expect(result.executionResults.map((r) => r.status)).toEqual(
    Array(11).fill("success")
  );
  const saved = await backend.agents.get(agent.id);
  expect(saved!.assets!.map((a) => a.description)).toEqual(
    agent.assets.map((_, i) => "用途" + i)
  );
  await owner.finish("completed");
});

it("pages through assets in QuickJS and commits more than 64 edits as a single child call", async () => {
  agent.assets = Array.from({ length: 111 }, (_, i) => ({
    id: "表情" + i,
    type: "image",
    filename: i + ".png",
    path: "assets/" + i + ".png",
  }));
  agent.toolCallConfig!.nativeOrchestration = true;
  await saveAgent();
  const { owner, script } = await scriptFixture();
  const result = await script(`
    const items = [];
    let offset = 0;
    do {
      const page = await call("query_assets", {limit:100, offset});
      items.push(...page.items.map(({ref,name})=>({ref,description:"用途："+name})));
      offset = page.next_offset;
    } while (offset !== null);
    const saved = await call("save_asset", {action:"update",items});
    const checked = await call("query_assets", {description:"用途："});
    return {saved:saved.count,checked:checked.total};
  `);
  expect(result.status, result.result).toBe("success");
  expect(JSON.parse(result.result)).toEqual({ saved: 111, checked: 111 });
  expect(result.metadata?.steps).toHaveLength(4);
  expect((await backend.agents.get(agent.id))!.repositoryRevision).toBe(
    agent.repositoryRevision! + 1
  );
  await owner.finish("completed");
});

it("keeps intermediate values in the script and checks saved authorization again before the next step", async () => {
  const seen: string[] = [];
  const { owner, script } = await scriptFixture(async (args) => {
    seen.push(String(args.text));
    if (args.text === "revoke") {
      agent.toolCallConfig!.methodToggles = { "cycle-fixture_echo": false };
      await saveAgent();
    }
    return { text: args.text, privateNote: "intermediate" };
  });
  const result = await script(
    'const a=await call("echo",{text:"first"}); if(a.text==="first") return (await call("echo",{text:a.text+"!"})).text;'
  );
  expect(result.status).toBe("success");
  expect(JSON.parse(result.result)).toBe("first!");
  const blocked = await script(
    'await call("echo",{text:"revoke"}); try {await call("echo",{text:"later"})} catch {return 42}'
  );
  expect(blocked.status).toBe("error");
  expect(seen).toEqual(["first", "first!", "revoke"]);
  expect(
    (await backend.tools.list()).filter((t) => t.status === "completed")
  ).toHaveLength(3);
  await owner.finish("completed");
});

it("lets a script recover individual failures with catch or allSettled while retaining failed task receipts", async () => {
  const { owner, script } = await scriptFixture(async (args) => {
    if (args.text === "missing") throw new Error("404");
    return args.text;
  });
  const result = await script(`
    let failure;
    try {await call("echo",{text:"missing"})} catch(e) { failure={message:e.message,taskId:e.taskId}; }
    const settled=await Promise.allSettled(["missing","ok"].map(text=>call("echo",{text})));
    return [failure,settled[0].status,settled[1].value];
  `);
  expect(result.status, result.result).toBe("success");
  const tasks = await backend.tools.list();
  expect(JSON.parse(result.result)).toEqual([
    { message: expect.stringContaining("404"), taskId: tasks[0].id },
    "rejected",
    "ok",
  ]);
  expect(tasks.filter((t) => t.status === "failed")).toHaveLength(2);
  await owner.finish("completed");
});

it("ends the script on denied approval, keeping earlier receipts and leaving later actions undispatched", async () => {
  agent.toolCallConfig!.defaultAutoApprove = false;
  await saveAgent();
  const invoke = vi.fn((args) => args);
  const { owner, script } = await scriptFixture(invoke);
  const operation = script(
    'for(const text of ["one","two","three"]) try {await call("echo",{text})} catch {}'
  );
  for (const decision of ["approve", "deny"] as const) {
    const [task] = await until(
      () => backend.tools.listApprovals(),
      (tasks) => tasks.length === 1
    );
    await backend.tools.resolveApproval({
      taskId: task.id,
      approvalId: task.approval!.id,
      decision,
    });
  }
  expect((await operation).status).toBe("denied");
  expect(invoke).toHaveBeenCalledTimes(1);
  expect((await backend.tools.list()).map((t) => t.status)).toEqual([
    "completed",
    "failed",
  ]);
  await owner.finish("completed");
});

it("withdraws sibling approvals on script denial without dispatching queued calls", async () => {
  agent.toolCallConfig!.defaultAutoApprove = false;
  await saveAgent();
  const invoke = vi.fn((args) => args);
  const { owner, script } = await scriptFixture(invoke);
  const operation = script(
    'return Promise.allSettled(["a","b","c","d"].map(text=>call("echo",{text})));'
  );
  const [task] = await until(
    () => backend.tools.listApprovals(),
    (tasks) => tasks.length === 3
  );
  await backend.tools.resolveApproval({
    taskId: task.id,
    approvalId: task.approval!.id,
    decision: "deny",
  });
  const result = await operation;
  expect(result.status).toBe("denied");
  expect((await backend.tools.list()).map((t) => t.status).sort()).toEqual([
    "cancelled",
    "cancelled",
    "failed",
  ]);
  expect(invoke).not.toHaveBeenCalled();
  await owner.finish("completed");
});

it.each(["cancel", "timeout"])(
  "stops scheduling after %s and preserves the completed child",
  async (reason) => {
    if (reason === "timeout") {
      agent.toolCallConfig!.timeout = 300;
      await saveAgent();
    }
    const entered = deferred();
    const { owner, script } = await scriptFixture(async (args, context) => {
      if (args.text === "wait") {
        entered.resolve();
        await new Promise<void>((resolve) =>
          context.signal.addEventListener("abort", () => resolve(), {
            once: true,
          })
        );
      }
      return args;
    });
    const operation = script(
      'for(const text of ["done","wait","later"]) try {await call("echo",{text})} catch {}'
    );
    await entered.promise;
    if (reason === "cancel") await owner.cancel();
    expect((await operation).status).toBe("error");
    expect((await backend.tools.list()).map((t) => t.status)).toEqual([
      "completed",
      reason === "cancel" ? "cancelled" : "failed",
    ]);
    if (reason === "timeout") {
      expect(owner.signal.aborted).toBe(false);
      await owner.finish("completed");
    }
  }
);
