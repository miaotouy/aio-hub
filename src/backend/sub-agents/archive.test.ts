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
it("archives bounded terminal history without losing receipts, ownership, deliveries or cursor continuity across restart", async () => {
  const owner = await repository("history");
  const template = await admit(owner, "template");
  const db = await openSessionDatabase(
    path.join(roots.get(owner)!, "llm-chat/session-repository.sqlite")
  );
  try {
    const insert = db.prepare(
      "INSERT INTO sub_agent_tasks(id,operation_id,body_json) VALUES(?,?,?)"
    );
    const put = (
      id: string,
      options: Partial<SubAgentExecutionRecord> = {}
    ) => {
      const record = structuredClone(template);
      record.snapshot.taskId = id;
      record.operationId = "operation-" + id;
      record.delivery = "none";
      Object.assign(record, options);
      insert.run(id, record.operationId, JSON.stringify(record));
    };
    db.exec("BEGIN");
    for (let i = 0; i < 1005; i++) put("history-" + String(i).padStart(4, "0"));
    put("lease", { generationId: "leased-generation" });
    put("running", {
      snapshot: {
        ...template.snapshot,
        taskId: "running",
        state: "running",
        phase: "running",
      },
    });
    db.exec("COMMIT");
    const protectedHot = await owner.subAgents.hot(
      (id) => id === "leased-generation"
    );
    expect(
      protectedHot.filter(
        (record) =>
          record.delivery === "none" &&
          record.snapshot.taskId !== "running" &&
          record.snapshot.taskId !== "lease"
      )
    ).toHaveLength(1000);
    expect(protectedHot.map((record) => record.snapshot.taskId)).toEqual(
      expect.arrayContaining(["template", "running", "lease"])
    );
    expect(
      (await owner.subAgents.working()).map((record) => record.snapshot.taskId)
    ).toEqual(["template", "running"]);
    const cold = await owner.subAgents.get("history-0000");
    expect(await owner.subAgents.find(cold.operationId)).toEqual(cold);
    expect(
      await owner.subAgents.ownerOfConversation(cold.snapshot.conversationId)
    ).toEqual(template);
    expect(
      (await owner.subAgents.ownerOfGeneration("leased-generation", "missing"))
        ?.snapshot.taskId
    ).toBe("lease");
    const first = await owner.subAgents.history({ limit: 50 });
    expect(first.tasks).toHaveLength(50);
    put("zz-new-after-first-page");
    const seen = new Set(first.tasks.map((task) => task.taskId));
    let cursor = first.next;
    while (cursor) {
      const page = await owner.subAgents.history({
        limit: 100,
        before: cursor,
      });
      for (const task of page.tasks) {
        expect(seen.has(task.taskId)).toBe(false);
        seen.add(task.taskId);
      }
      cursor = page.next;
    }
    expect(seen.size).toBe(1008);
    expect(seen.has("history-0000")).toBe(true);
    expect(seen.has("zz-new-after-first-page")).toBe(false);
    await owner.close();
    const reopened = new SessionRepository(roots.get(owner)!);
    owners.push(reopened);
    expect(await reopened.subAgents.get("history-0000")).toEqual(cold);
    expect(await reopened.subAgents.find(cold.operationId)).toEqual(cold);
    expect(
      (await reopened.subAgents.hot()).some(
        (record) => record.snapshot.taskId === "history-0000"
      )
    ).toBe(false);
  } finally {
    db.close();
  }
}, 60000);
it("keeps an entire archive decision atomic and reclassifies updated cold records", async () => {
  const owner = await repository("archive-failure");
  const record = await admit(owner, "old");
  await owner.subAgents.deliver("old", record.epoch);
  const db = await openSessionDatabase(
    path.join(roots.get(owner)!, "llm-chat/session-repository.sqlite")
  );
  try {
    db.prepare(
      "UPDATE sub_agent_tasks SET body_json=json_set(body_json,'$.snapshot.updatedAt','2020-01-01T00:00:00.000Z') WHERE id='old'"
    ).run();
    db.exec(
      "CREATE TRIGGER fail_archive BEFORE INSERT ON sub_agent_archives BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;"
    );
    await expect(owner.subAgents.hot()).rejects.toThrow("disk unavailable");
    expect(
      db.prepare("SELECT count(*) AS n FROM sub_agent_archives").get()?.n
    ).toBe(0);
    expect((await owner.subAgents.get("old")).snapshot.result?.summary).toBe(
      "Saved answer"
    );
    db.exec("DROP TRIGGER fail_archive");
    expect(await owner.subAgents.hot()).toEqual([]);
    await owner.subAgents.patch("old", (current) => {
      current.snapshot.lastOperationSummary = "updated after recovery";
    });
    expect(
      (await owner.subAgents.hot()).map((current) => current.snapshot.taskId)
    ).toEqual(["old"]);
    expect((await owner.subAgents.get("old")).delivery).toBe("delivered");
  } finally {
    db.close();
  }
});
it("bounds hot request bytes while preserving complete cold records through a repository restore", async () => {
  const source = await repository("byte-source"),
    target = await repository("byte-target");
  const record = await admit(source, "large");
  record.delivery = "none";
  record.message = "长".repeat(200000);
  const db = await openSessionDatabase(
    path.join(roots.get(source)!, "llm-chat/session-repository.sqlite")
  );
  try {
    const insert = db.prepare(
      "INSERT INTO sub_agent_tasks(id,operation_id,body_json) VALUES(?,?,?)"
    );
    db.exec("BEGIN");
    for (let i = 0; i < 115; i++) {
      const id = "large-" + String(i).padStart(3, "0");
      record.snapshot.taskId = id;
      record.operationId = "dispatch-" + id;
      insert.run(id, record.operationId, JSON.stringify(record));
    }
    db.exec("COMMIT");
    const hot = await source.subAgents.hot();
    expect(hot.length).toBeLessThan(115);
    expect(
      hot.reduce(
        (bytes, item) =>
          bytes +
          (item.delivery === "pending"
            ? 0
            : Buffer.byteLength(JSON.stringify(item))),
        0
      )
    ).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect(
      ((await source.subAgents.get("large-000")) as SubAgentExecutionRecord)
        .message
    ).toBe(record.message);
    const archive = await source.exportRepository();
    await restore(target, archive);
    expect(
      (
        (await target.subAgents.find(
          "dispatch-large-000"
        )) as SubAgentExecutionRecord
      ).message
    ).toBe(record.message);
    expect(
      (
        await target.subAgents.ownerOfConversation(
          record.snapshot.conversationId
        )
      )?.snapshot.childSessionId
    ).toBe("child");
    expect((await target.subAgents.history({ limit: 100 })).next).toBeDefined();
  } finally {
    db.close();
  }
}, 60000);
