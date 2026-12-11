// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "../chat/repository";
import type { SubAgentTaskSnapshot } from "../../shared/runtime/sub-agents";

let root: string;
const owners: SessionRepository[] = [];
const repository = () => {
  const owner = new SessionRepository(root);
  owners.push(owner);
  return owner;
};
const at = "2026-11-01T00:00:00.000Z";
const task = (
  taskId: string,
  state: SubAgentTaskSnapshot["state"]
): SubAgentTaskSnapshot => ({
  taskId,
  state,
  seq: 4,
  phase: state,
  callerAgent: { kind: "agent", channel: "sub_agent", actorId: "parent" },
  owner: { kind: "agent", channel: "sub_agent", actorId: "parent" },
  targetAgent: {
    kind: "agent",
    channel: "sub_agent",
    actorId: "child",
    actorDisplayName: "Worker",
  },
  parentSessionId: "parent-session",
  childSessionId: "child-session",
  conversationId: "old-conversation",
  executionLaneKey: "sub-agent:child-session",
  createdAt: at,
  updatedAt: at,
  lastOperationSummary: "Saved progress",
  stale: false,
  runtimeGeneration: 1,
  recentActivity: [],
});
async function put(relative: string, value: unknown) {
  const filename = path.join(root, relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  await fs.writeFile(filename, raw, "utf8");
  return raw;
}
async function child() {
  await put("llm-chat/sessions/child-session.json", {
    id: "child-session",
    name: "Saved child",
    createdAt: at,
    updatedAt: at,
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
        content: "",
        status: "complete",
      },
    },
  });
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-legacy-sub-agent-"));
});
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.close();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});
it("imports original histories and handles once, archives raw files, and interrupts window-owned work without executable bindings", async () => {
  await child();
  const done = task("old-done", "completed");
  done.result = { summary: "Saved answer", completedAt: at };
  done.approvals = [
    {
      requestId: "approval-1",
      toolId: "file",
      methodName: "write",
      toolName: "Write file",
      decision: "approved",
      origin: "manual",
      at,
    },
  ];
  const running = task("old-running", "awaiting_approval");
  running.attention = "awaiting_approval";
  running.currentOperation = {
    kind: "approval",
    startedAt: at,
    summary: "Waiting",
  };
  const failed = task("old-failed", "failed");
  failed.error = { message: "Saved error", failedAt: at };
  const snapshots = await put("background-tasks/tasks.json", {
    version: "1.0.0",
    tasks: [done, running, failed],
  });
  const conversations = await put("sub-agent/conversations.json", {
    version: "1.0.0",
    conversations: [
      {
        conversationId: "old-conversation",
        agentId: "child",
        sessionId: "child-session",
        createdAt: at,
        lastUsedAt: at,
      },
    ],
  });
  const a = repository(),
    b = repository();
  const [left, right] = await Promise.all([
    a.subAgents.list(),
    b.subAgents.list(),
  ]);
  expect(right).toEqual(left);
  expect(left.map((record) => record.snapshot.taskId)).toEqual([
    "old-done",
    "old-running",
    "old-failed",
  ]);
  expect(left[0].snapshot).toEqual(done);
  expect(left[1].snapshot).toMatchObject({
    state: "interrupted",
    phase: "interrupted",
    seq: 5,
    stale: true,
    staleReason: "runtime_heartbeat_lost",
  });
  expect(left[1].snapshot.currentOperation).toBeUndefined();
  expect(left[1].snapshot.attention).toBeUndefined();
  expect(left[1].snapshot.recentActivity).toEqual([
    expect.objectContaining({ kind: "state_changed" }),
  ]);
  expect(left[2].snapshot.error).toEqual(failed.error);
  expect(await a.subAgents.conversation("old-conversation")).toMatchObject({
    agentId: "child",
    sessionId: "child-session",
  });
  expect((await a.get("child-session"))?.index.name).toBe("Saved child");
  expect(await a.diagnostics()).toEqual([]);
  const backups = await fs.readdir(path.join(root, "sub-agent/legacy-backups"));
  expect(
    await Promise.all(
      backups.map((name) =>
        fs.readFile(path.join(root, "sub-agent/legacy-backups", name), "utf8")
      )
    )
  ).toEqual(expect.arrayContaining([snapshots, conversations]));
  expect(
    await fs.readFile(path.join(root, "background-tasks/tasks.json"), "utf8")
  ).toBe(snapshots);
  expect(
    await fs.readFile(path.join(root, "sub-agent/conversations.json"), "utf8")
  ).toBe(conversations);
  await a.close();
  await b.close();
  // An old window's later flush cannot replace migrated authority on the next restart.
  await put("background-tasks/tasks.json", {
    tasks: [task("old-running", "running"), task("late-old-window", "running")],
  });
  const reopened = repository();
  await reopened.subAgents.recover();
  expect(await reopened.subAgents.list()).toEqual(left);
});
it("recovers a pruned conversation handle from a valid snapshot and reports missing child content", async () => {
  await put("background-tasks/tasks.json", {
    tasks: [task("old-task", "completed")],
  });
  const owner = repository();
  expect(await owner.subAgents.conversation("old-conversation")).toEqual({
    conversationId: "old-conversation",
    agentId: "child",
    sessionId: "child-session",
    parentSessionId: "parent-session",
    title: "子会话",
    defaultName: "子智能体：Worker",
    createdAt: at,
    lastUsedAt: at,
  });
  expect((await owner.subAgents.list())[0].snapshot.state).toBe("completed");
  expect(await owner.diagnostics()).toEqual([
    expect.objectContaining({
      id: "child-session",
      source: "sub-agent/conversations.json#old-conversation",
    }),
  ]);
});
it("retains good rows beside corrupt and duplicate data and reports unreadable originals after backing them up", async () => {
  await child();
  const raw = "{ broken conversations";
  await put("sub-agent/conversations.json", raw);
  await put("background-tasks/tasks.json", {
    tasks: [
      task("valid", "completed"),
      { ...task("valid", "failed"), targetAgent: null },
      task("valid", "failed"),
      { ...task("bad", "running"), childSessionId: "../outside" },
    ],
  });
  const owner = repository();
  expect(
    (await owner.subAgents.list()).map((record) => record.snapshot.state)
  ).toEqual(["completed"]);
  expect((await owner.diagnostics()).map((issue) => issue.source)).toEqual([
    "background-tasks/tasks.json#tasks[1]",
    "background-tasks/tasks.json#tasks[2]",
    "background-tasks/tasks.json#tasks[3]",
    "sub-agent/conversations.json",
  ]);
  const backups = await fs.readdir(path.join(root, "sub-agent/legacy-backups"));
  expect(
    await Promise.all(
      backups.map((name) =>
        fs.readFile(path.join(root, "sub-agent/legacy-backups", name), "utf8")
      )
    )
  ).toContain(raw);
});
it("leaves migration retryable when its backup cannot be written", async () => {
  await child();
  await put("background-tasks/tasks.json", {
    tasks: [task("retryable", "running")],
  });
  const blocked = path.join(root, "sub-agent/legacy-backups");
  await put("sub-agent/legacy-backups", "blocked directory");
  const owner = repository();
  await expect(owner.subAgents.list()).rejects.toThrow();
  await owner.close();
  await fs.unlink(blocked);
  const recovered = repository();
  expect((await recovered.subAgents.list())[0].snapshot).toMatchObject({
    taskId: "retryable",
    state: "interrupted",
    seq: 5,
  });
});
