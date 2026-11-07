// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "../chat/repository";
import { openSessionDatabase } from "../chat/database";
import { fingerprint } from "../chat/document";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { SubAgentExecutionRecord } from "./journal";

let root: string;
const owners: SessionRepository[] = [],
  roots = new Map<SessionRepository, string>();
const at = "2026-11-01T00:00:00.000Z";
async function repository(name: string) {
  const directory = path.join(root, name);
  const owner = new SessionRepository(directory);
  owners.push(owner);
  roots.set(owner, directory);
  await owner.list();
  return owner;
}
const session = (id: string, name = id): SessionDocument => ({
  id,
  name,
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
async function admit(
  owner: SessionRepository,
  id: string,
  child = "child",
  parent = "parent",
  state: SubAgentExecutionRecord["snapshot"]["state"] = "completed"
) {
  if (!(await owner.get(parent)))
    await owner.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      session: session(parent),
    });
  const record: SubAgentExecutionRecord = {
    epoch: crypto.randomUUID(),
    operationId: `dispatch-${id}`,
    requestHash: fingerprint({ id }),
    agent: { id: "worker", expectedRevision: 1 },
    model: { profileId: "profile", modelId: "model" },
    depth: 1,
    mode: "background",
    message: "work",
    generationOperationId: `generation-${id}`,
    delivery: "pending",
    snapshot: {
      taskId: id,
      seq: 3,
      state,
      phase: state,
      createdAt: at,
      updatedAt: at,
      owner: { kind: "agent", channel: "sub_agent", actorId: "caller" },
      callerAgent: { kind: "agent", channel: "sub_agent", actorId: "caller" },
      targetAgent: {
        kind: "agent",
        channel: "sub_agent",
        actorId: "worker",
        actorDisplayName: "Worker",
      },
      executionLaneKey: `sub-agent:${child}`,
      parentSessionId: parent,
      childSessionId: child,
      conversationId: `conversation-${child}`,
      lastOperationSummary: "Saved answer",
      stale: false,
      runtimeGeneration: 1,
      recentActivity: [],
      ...(state === "completed"
        ? { result: { summary: "Saved answer", completedAt: at } }
        : {}),
    },
  };
  return owner.subAgents.accept(
    record,
    {
      conversationId: record.snapshot.conversationId,
      agentId: "worker",
      sessionId: child,
      createdAt: at,
      lastUsedAt: new Date(Date.parse(at) + id.length * 1000).toISOString(),
    },
    (await owner.get(child)) ? undefined : session(child)
  );
}
async function restore(
  owner: SessionRepository,
  source: string,
  merge = false,
  operationId = crypto.randomUUID()
) {
  const relative = `llm-chat/session-transfer/${crypto.randomUUID()}.sqlite`;
  const filename = path.join(roots.get(owner)!, relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.copyFile(source, filename);
  const command = { operationId, relative, merge };
  const receipt = await owner.importRepository(command);
  return { command, receipt, filename };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-sub-agent-archive-"));
});
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.close();
  roots.clear();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});
it("restores task histories, audits and handles while fencing pre-restore callbacks and delivering a pending result once after parent rollback", async () => {
  const owner = await repository("source");
  const before = await admit(owner, "task");
  await owner.subAgents.patch("task", (record) => {
    record.snapshot.approvals = [
      {
        requestId: "approval",
        toolId: "file",
        methodName: "write",
        toolName: "Write",
        decision: "approved",
        origin: "manual",
        at,
      },
    ];
  });
  const archive = await owner.exportRepository();
  await owner.subAgents.deliver("task", before.epoch);
  expect(Object.keys((await owner.get("parent"))!.detail.nodes)).toContain(
    "sub-result-task"
  );
  const live = await owner.subAgents.get("task");
  const restored = await restore(owner, archive);
  const record = await owner.subAgents.get("task");
  expect(record.snapshot).toMatchObject({
    state: "completed",
    result: { summary: "Saved answer" },
    approvals: [{ requestId: "approval", decision: "approved" }],
  });
  expect(record.snapshot.seq).toBeGreaterThan(live.snapshot.seq);
  expect(
    await owner.subAgents.conversation("conversation-child")
  ).toMatchObject({ sessionId: "child", agentId: "worker" });
  expect(Object.keys((await owner.get("parent"))!.detail.nodes)).toEqual([
    "root",
  ]);
  await owner.subAgents.deliver("task", live.epoch);
  await owner.subAgents.patch(
    "task",
    (current) => {
      current.snapshot.error = { message: "stale result", failedAt: at };
    },
    { epoch: live.epoch }
  );
  await expect(
    owner.subAgents.appendGuidance("task", live.epoch, {
      operationId: "stale-guidance",
      sessionId: "child",
      node: {
        id: "stale",
        parentId: null,
        childrenIds: [],
        role: "user",
        content: "stale",
        status: "complete",
      },
    })
  ).rejects.toMatchObject({ code: "SUB_AGENT_RECORD_CHANGED" });
  expect((await owner.subAgents.get("task")).snapshot).toEqual(record.snapshot);
  expect(Object.keys((await owner.get("parent"))!.detail.nodes)).toEqual([
    "root",
  ]);
  await owner.subAgents.deliver("task", record.epoch);
  await owner.subAgents.deliver("task", record.epoch);
  expect(
    Object.values((await owner.get("parent"))!.detail.nodes).filter(
      (node) => node.metadata?.origin?.taskId === "task"
    )
  ).toHaveLength(1);
  const accepted = await owner.subAgents.get("task");
  expect(await owner.importRepository(restored.command)).toEqual(
    restored.receipt
  );
  expect(await owner.subAgents.get("task")).toEqual(accepted);
  await owner.close();
  const reopened = new SessionRepository(roots.get(owner)!);
  owners.push(reopened);
  expect((await reopened.subAgents.get("task")).snapshot.approvals).toEqual(
    record.snapshot.approvals
  );
  expect(await reopened.importRepository(restored.command)).toEqual(
    restored.receipt
  );
});
it("merges only imported child histories and protects a preserved parent from archived pending notifications", async () => {
  const source = await repository("source"),
    target = await repository("target");
  await admit(source, "source-shared", "shared");
  await admit(source, "source-new", "new-child");
  const keep = await admit(
    target,
    "local-shared",
    "shared",
    "parent",
    "running"
  );
  const keepConversation = await target.subAgents.conversation(
    "conversation-shared"
  );
  const archive = await source.exportRepository();
  await restore(target, archive, true);
  expect(await target.subAgents.get("local-shared")).toEqual(keep);
  await expect(target.subAgents.get("source-shared")).rejects.toMatchObject({
    code: "SUB_AGENT_TASK_NOT_FOUND",
  });
  const imported = await target.subAgents.get("source-new");
  expect(imported.snapshot.state).toBe("completed");
  await target.subAgents.deliver("source-new", imported.epoch);
  expect(Object.keys((await target.get("parent"))!.detail.nodes)).toEqual([
    "root",
  ]);
  expect(
    await target.subAgents.conversation("conversation-new-child")
  ).toMatchObject({ sessionId: "new-child" });
  expect(await target.subAgents.conversation("conversation-shared")).toEqual(
    keepConversation
  );
});
it("interrupts restored activity and local-only execution, retaining historical content and removing obsolete continuation handles", async () => {
  const source = await repository("source"),
    target = await repository("target");
  const archivedTask = await admit(
    source,
    "archived-active",
    "archive-child",
    "parent",
    "awaiting_approval"
  );
  const local = await admit(
    target,
    "local-active",
    "local-child",
    "local-parent",
    "running"
  );
  const archive = await source.exportRepository();
  await restore(target, archive);
  for (const id of ["archived-active", "local-active"]) {
    const record = await target.subAgents.get(id);
    expect(record.snapshot.state).toBe("interrupted");
    expect(record.snapshot.error?.message).toContain("恢复");
    expect(record.snapshot.attention).toBeUndefined();
  }
  expect(
    (await target.subAgents.get("local-active")).snapshot.seq
  ).toBeGreaterThan(local.snapshot.seq);
  const child = (await target.get("archive-child"))!;
  const document: SessionDocument = { ...child.index, ...child.detail };
  document.nodes.root.childrenIds = ["late-assistant"];
  document.nodes["late-assistant"] = {
    id: "late-assistant",
    parentId: "root",
    childrenIds: [],
    role: "assistant",
    content: "",
    status: "queued",
  };
  document.activeLeafId = "late-assistant";
  await expect(
    target.generations.accept(
      {
        operationId: "late-sub-generation",
        sessionId: "archive-child",
        expectedSessionRevision: child.detail.repositoryRevision!,
        targetNodeId: "root",
        mode: "reply",
        agent: { id: "worker", expectedRevision: 1 },
      },
      {
        session: document,
        assistantNodeId: "late-assistant",
        binding: {
          agentId: "worker",
          agentRevision: 1,
          profileId: "profile",
          modelId: "model",
        },
        subAgentOwner: { taskId: "archived-active", epoch: archivedTask.epoch },
      },
      target.generations.ownerId
    )
  ).rejects.toMatchObject({ code: "SUB_AGENT_RECORD_CHANGED" });
  expect(
    Object.keys((await target.get("archive-child"))!.detail.nodes)
  ).toEqual(["root"]);
  expect(await target.get("local-child")).toBeNull();
  expect(
    await target.subAgents.conversation("conversation-local-child")
  ).toBeUndefined();
  expect(
    await target.subAgents.conversation("conversation-archive-child")
  ).toMatchObject({ sessionId: "archive-child" });
});
it("rejects identity-conflicting or malformed task archives atomically and permits retrying the same restore after repairing the archive", async () => {
  const source = await repository("source"),
    target = await repository("target");
  await admit(source, "collision");
  await admit(target, "collision", "local-child", "local-parent", "running");
  const filename = await source.exportRepository();
  const relative = `llm-chat/session-transfer/${crypto.randomUUID()}.sqlite`;
  const staged = path.join(roots.get(target)!, relative);
  await fs.mkdir(path.dirname(staged), { recursive: true });
  await fs.copyFile(filename, staged);
  const command = { operationId: "retry-restore", relative, merge: false };
  const before = await target.subAgents.get("collision"),
    catalog = await target.list();
  await expect(target.importRepository(command)).rejects.toMatchObject({
    code: "INVALID_SESSION_ARCHIVE",
  });
  expect(await target.list()).toEqual(catalog);
  expect(await target.subAgents.get("collision")).toEqual(before);
  const db = await openSessionDatabase(staged);
  db.prepare("UPDATE sub_agent_tasks SET body_json=? WHERE id='collision'").run(
    "{broken"
  );
  db.close();
  await expect(target.importRepository(command)).rejects.toMatchObject({
    code: "INVALID_SESSION_ARCHIVE",
  });
  expect(await target.subAgents.get("collision")).toEqual(before);
  const repaired = await openSessionDatabase(staged);
  repaired.exec(
    "DELETE FROM sub_agent_tasks; DELETE FROM sub_agent_conversations;"
  );
  repaired.close();
  await expect(target.importRepository(command)).resolves.toMatchObject({
    sessionCount: 2,
  });
  expect((await target.subAgents.get("collision")).snapshot.state).toBe(
    "interrupted"
  );
});
it("accepts older archives without sub-agent tables while invalidating the replaced runtime's tasks", async () => {
  const source = await repository("source"),
    target = await repository("target");
  await source.save({
    operationId: "source",
    expectedRevision: null,
    session: session("old-session"),
  });
  const filename = await source.exportRepository();
  const archive = await openSessionDatabase(filename);
  archive.exec(
    "DROP TABLE sub_agent_tasks; DROP TABLE sub_agent_conversations;"
  );
  archive.close();
  await admit(target, "local", "local-child", "parent", "running");
  await restore(target, filename);
  expect((await target.subAgents.get("local")).snapshot.state).toBe(
    "interrupted"
  );
  expect(
    await target.subAgents.conversation("conversation-local-child")
  ).toBeUndefined();
  expect((await target.get("old-session"))!.index.name).toBe("old-session");
});
