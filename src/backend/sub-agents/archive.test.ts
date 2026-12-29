// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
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
      content: [],
      status: "complete",
    },
  },
});
async function admit(
  owner: SessionRepository,
  id: string,
  child = "child",
  parent = "parent",
  state: SubAgentExecutionRecord["snapshot"]["state"] = "completed",
  dispatchNodeId?: string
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
    ...(dispatchNodeId ? { dispatchNodeId } : {}),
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
  vi.useRealTimers();
  for (const owner of owners.splice(0)) await owner.close();
  roots.clear();
  if (path.dirname(root) === os.tmpdir())
    await fs.rm(root, { recursive: true, force: true });
});
it("restores a pending receipt to its dispatch branch in a forked parent", async () => {
  const source = await repository("source"),
    parent = session("parent");
  for (const id of ["night", "white"]) {
    parent.nodes.root.childrenIds.push(id);
    parent.nodes[id] = {
      ...parent.nodes.root,
      id,
      role: "assistant",
      parentId: "root",
      childrenIds: [],
    };
  }
  await source.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: parent,
  });
  await admit(source, "job", "worker-session", "parent", "completed", "night");
  const target = await repository("target");
  await restore(target, await source.exportRepository());
  const restored = await target.subAgents.get("job");
  await target.subAgents.deliver("job", restored.epoch);
  const tree = (await target.get("parent"))!.detail.nodes;
  expect(tree["sub-result-job"]?.parentId).toBe("night");
  expect(tree.white.childrenIds).toEqual([]);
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
  expect((await owner.get("child"))?.index.subAgent).toMatchObject({
    parentSessionId: "parent",
    title: "child",
    defaultName: "child",
    latestTaskId: "task",
  });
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
        content: textMessageParts("stale"),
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
    content: [],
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
it("recovers old navigation from the first dispatch using the original target snapshot and source", async () => {
  const source = await repository("source"),
    target = await repository("target");
  await admit(source, "first", "child", "parent");
  await admit(source, "second", "child", "other-parent");
  const filename = await source.exportRepository();
  const archive = await openSessionDatabase(filename);
  archive.exec(`UPDATE sub_agent_conversations
    SET body_json=json_remove(body_json,'$.parentSessionId','$.title','$.defaultName');
    UPDATE sub_agent_tasks SET body_json=json_set(body_json,'$.message','First task' || char(10) || 'details') WHERE id='first';`);
  archive.close();
  await restore(target, filename);
  expect(
    (await target.list()).sessions.find(({ id }) => id === "child")?.subAgent
  ).toMatchObject({
    parentSessionId: "parent",
    defaultName: "子智能体：Worker",
    title: "First task",
    latestTaskId: "second",
  });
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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-02T00:00:00.000Z"));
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
it("clears hot and cold task summaries atomically while preserving receipts, execution times and independent conversation content", async () => {
  const owner = await repository("result-cleanup");
  const accepted = await admit(owner, "result");
  await owner.subAgents.deliver("result", accepted.epoch);
  await owner.subAgents.patch("result", (record) => {
    record.snapshot.result!.summary = "retained summary".repeat(2000);
    record.snapshot.lastOperationSummary = record.snapshot.result!.summary;
    record.snapshot.recentActivity = [
      {
        id: "finished",
        taskId: "result",
        kind: "state_changed",
        actor: record.snapshot.targetAgent,
        timestamp: at,
        summary: record.snapshot.result!.summary,
      },
    ];
    record.snapshot.approvals = [
      {
        requestId: "approved",
        toolId: "file",
        methodName: "read",
        toolName: "Read",
        decision: "approved",
        origin: "manual",
        at,
      },
    ];
  });
  const original = await owner.subAgents.get("result"),
    child = await owner.get("child"),
    parent = await owner.get("parent");
  const db = await openSessionDatabase(
    path.join(roots.get(owner)!, "llm-chat/session-repository.sqlite")
  );
  try {
    db.prepare("INSERT INTO sub_agent_archives VALUES(?,?)").run("result", 123);
    const [cleared, duplicate] = await Promise.all([
      owner.subAgents.clearResult("result", () => {}),
      owner.subAgents.clearResult("result", () => {}),
    ]);
    expect(duplicate).toEqual(cleared);
    expect(cleared.result).toBeUndefined();
    expect(cleared.resultClearedAt).toEqual(expect.any(String));
    expect(cleared.updatedAt).toBe(original.snapshot.updatedAt);
    expect(cleared.seq).toBe(original.snapshot.seq + 1);
    expect(cleared.recentActivity[0]).toMatchObject({
      id: "finished",
      timestamp: at,
      actor: original.snapshot.targetAgent,
    });
    expect(cleared.recentActivity[0].summary).not.toBe(
      original.snapshot.result!.summary
    );
    expect(cleared.approvals).toEqual(original.snapshot.approvals);
    expect(
      db
        .prepare(
          "SELECT archived_at FROM sub_agent_archives WHERE task_id='result'"
        )
        .get()?.archived_at
    ).toBe(123);
    const saved = await owner.subAgents.find(original.operationId);
    expect(saved).toEqual({ ...original, snapshot: cleared });
    expect(await owner.get("child")).toEqual(child);
    expect(await owner.get("parent")).toEqual(parent);
    await owner.close();
    const restarted = new SessionRepository(roots.get(owner)!);
    owners.push(restarted);
    expect(
      (await restarted.subAgents.find(original.operationId))?.snapshot
    ).toEqual(cleared);
    expect(await restarted.subAgents.clearResult("result", () => {})).toEqual(
      cleared
    );
  } finally {
    db.close();
  }
});
it("rejects unsettled summaries and rolls back the entire clear if cold membership cannot be saved", async () => {
  const owner = await repository("clear-failure");
  const record = await admit(owner, "pending");
  await expect(
    owner.subAgents.clearResult("pending", () => {})
  ).rejects.toMatchObject({ code: "SUB_AGENT_RESULT_IN_USE" });
  await owner.subAgents.deliver("pending", record.epoch);
  const original = await owner.subAgents.get("pending");
  const db = await openSessionDatabase(
    path.join(roots.get(owner)!, "llm-chat/session-repository.sqlite")
  );
  try {
    db.prepare("INSERT INTO sub_agent_archives VALUES(?,?)").run("pending", 11);
    db.exec(
      "CREATE TRIGGER fail_clear BEFORE INSERT ON sub_agent_archives BEGIN SELECT RAISE(ABORT,'storage unavailable'); END;"
    );
    await expect(
      owner.subAgents.clearResult("pending", () => {})
    ).rejects.toThrow("storage unavailable");
    expect(await owner.subAgents.get("pending")).toEqual(original);
    expect(
      db
        .prepare(
          "SELECT archived_at FROM sub_agent_archives WHERE task_id='pending'"
        )
        .get()?.archived_at
    ).toBe(11);
    db.exec("DROP TRIGGER fail_clear");
    expect(
      (await owner.subAgents.clearResult("pending", () => {})).result
    ).toBeUndefined();
  } finally {
    db.close();
  }
});
it("keeps local cleanup through older running backups and carries cleared summaries into new backups without changing receipt identity", async () => {
  const source = await repository("clear-source"),
    target = await repository("clear-target");
  const record = await admit(
    source,
    "clear-restore",
    "child",
    "parent",
    "running"
  );
  const oldArchive = await source.exportRepository();
  await source.subAgents.patch("clear-restore", (current) => {
    current.snapshot.state = current.snapshot.phase = "completed";
    current.snapshot.result = { summary: "saved completion", completedAt: at };
  });
  await source.subAgents.deliver("clear-restore", record.epoch);
  const cleared = await source.subAgents.clearResult("clear-restore", () => {});
  await restore(source, oldArchive);
  const restored = await source.subAgents.get("clear-restore");
  expect(restored.snapshot.resultClearedAt).toBe(cleared.resultClearedAt);
  expect(restored.snapshot.result).toBeUndefined();
  expect(restored.delivery).toBe("delivered");
  expect(restored.operationId).toBe(record.operationId);
  const freshArchive = await source.exportRepository();
  await restore(target, freshArchive);
  expect(
    (await target.subAgents.find(record.operationId))?.snapshot
  ).toMatchObject({ resultClearedAt: cleared.resultClearedAt });
  expect(
    (await target.subAgents.get("clear-restore")).snapshot.result
  ).toBeUndefined();
  expect(
    await target.subAgents.ownerOfConversation(record.snapshot.conversationId)
  ).toMatchObject({ operationId: record.operationId });
  const malformed = await source.exportRepository();
  const db = await openSessionDatabase(malformed);
  try {
    db.prepare(
      "UPDATE sub_agent_tasks SET body_json=json_set(body_json,'$.snapshot.result',json(?)) WHERE id=?"
    ).run(
      JSON.stringify({ summary: "resurrected", completedAt: at }),
      "clear-restore"
    );
  } finally {
    db.close();
  }
  const before = await target.subAgents.get("clear-restore");
  await expect(restore(target, malformed)).rejects.toMatchObject({
    code: "INVALID_SESSION_ARCHIVE",
  });
  expect(await target.subAgents.get("clear-restore")).toEqual(before);
});

it("persists all external task terminal states once in their source chat", async () => {
  const owner = await repository("external-terminal-status");
  const states = ["completed", "failed", "cancelled"] as const;
  for (const status of states) {
    const sessionId = `source-${status}`;
    await owner.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      session: session(sessionId),
    });
    const input = {
      sessionId,
      taskId: status,
      dispatchNodeId: "root",
      executor: "DSH",
      text: "Result text in another language",
      status,
    };
    expect(await owner.subAgents.deliverExternal(input)).toBe(true);
    expect(await owner.subAgents.deliverExternal(input)).toBe(true);
  }
  await owner.close();
  const reopened = new SessionRepository(roots.get(owner)!);
  owners.push(reopened);
  for (const status of states) {
    const snapshot = await reopened.get(`source-${status}`);
    const nodes = Object.values(snapshot!.detail.nodes).filter(
      (node) => node.metadata?.origin?.taskId === status
    );
    expect(nodes).toHaveLength(1);
    expect(nodes[0].metadata?.externalTaskStatus).toBe(status);
  }
});
