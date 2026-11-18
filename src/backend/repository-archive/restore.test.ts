// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { SessionRepository } from "../chat/repository";
import { BackendToolRuntime } from "../tools/runtime";
import { BackendToolRegistry } from "../tools/registry";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import { RepositoryArchives } from "./runtime";
import { TOOL_HOT_AGE_MS } from "../tools/task-history";
import { until } from "../tools/__tests__/fixture";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { RepositoryRestoreCommand } from "../../shared/runtime/repository-archive";
import type { ToolMethod } from "../tools/types";

let directory: string;
const owners: { close(): Promise<void> }[] = [];
const document: SessionDocument = {
  id: "session",
  name: "Saved",
  createdAt: "2026-11-09",
  updatedAt: "2026-11-09",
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
      status: "complete",
      content: textMessageParts("Saved body"),
    },
  },
};
async function owner(name: string) {
  const root = path.join(directory, name);
  await fs.mkdir(root, { recursive: true });
  const sessions = new SessionRepository(root);
  const storage = new NodeToolRuntimeStorage(root);
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const invoke = vi.fn<ToolMethod["invoke"]>(async (args, context) => {
    if (args.approve)
      await context.requestApproval(
        { title: "Confirm", details: {} },
        context.signal
      );
    return String(args.text ?? "result");
  });
  await registry.register({
    id: "tool",
    name: "Tool",
    methods: [
      {
        metadata: { name: "run", parameters: [], returnType: "string" },
        invoke,
      },
    ],
  });
  const tools = new BackendToolRuntime(registry, storage);
  await tools.initialize();
  const archives = new RepositoryArchives(sessions, tools);
  const value = {
    root,
    sessions,
    storage,
    tools,
    archives,
    invoke,
    async close() {
      await archives.shutdown();
      await tools.shutdown();
      await sessions.close();
    },
  };
  owners.push(value);
  return value;
}
type Owner = Awaited<ReturnType<typeof owner>>;
const command = (operationId: string, text = "result", approve = false) => ({
  operationId,
  toolId: "tool",
  method: "run",
  args: { text, approve },
});
async function complete(instance: Owner, operationId: string, text = "result") {
  const receipt = await instance.tools.submit(command(operationId, text));
  await until(
    () => instance.tools.read(receipt.id),
    (value) => value.snapshot.status === "completed"
  );
  await instance.tools.cancelAndDrain(receipt.id);
  return receipt;
}
async function save(
  instance: Owner,
  name: string,
  operationId = "save-" + name
) {
  await instance.sessions.save({
    operationId,
    expectedRevision: null,
    session: { ...document, name },
  });
}
async function transfer(
  source: Owner,
  target: Owner,
  merge = false
): Promise<RepositoryRestoreCommand> {
  const snapshot = await source.archives.export(crypto.randomUUID());
  const id = crypto.randomUUID();
  const sessions = `llm-chat/session-transfer/${id}.sqlite`,
    tools = `backend/tool-transfer/${id}.sqlite`;
  try {
    for (const [from, to] of [
      [snapshot.sessions, sessions],
      [snapshot.tools, tools],
    ]) {
      await fs.mkdir(path.dirname(path.join(target.root, to)), {
        recursive: true,
      });
      await fs.copyFile(from, path.join(target.root, to));
    }
  } finally {
    await source.archives.release(snapshot.id);
  }
  return { operationId: id, sessions, tools, merge };
}
function sql(instance: Owner, relative: string, query: string) {
  const db = new DatabaseSync(path.join(instance.root, relative));
  try {
    return db.prepare(query).all();
  } finally {
    db.close();
  }
}
beforeEach(async () => {
  directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-repository-restore-")
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const instance of owners.splice(0).reverse()) await instance.close();
  if (!directory.startsWith(path.join(os.tmpdir(), "aio-repository-restore-")))
    throw Error("Unexpected fixture root");
  await fs.rm(directory, { recursive: true, force: true });
});

it("restores cold results and pending approvals with sessions, retains local receipts and replays the import after staging is gone", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  await save(target, "Target");
  const cold = await complete(
    source,
    "source-result",
    "large saved result".repeat(100000)
  );
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TOOL_HOT_AGE_MS + 1000);
  expect(await source.tools.list()).toEqual([]);
  clock.mockRestore();
  const pending = await source.tools.submit(
    command("pending", "approved result", true)
  );
  await until(
    () => source.tools.read(pending.id),
    (value) => value.snapshot.status === "waitingApproval"
  );
  const local = await complete(target, "local-result");
  const input = await transfer(source, target);
  const receipt = await target.archives.import(input);
  expect(receipt).toEqual({ sessionCount: 1, taskCount: 2 });
  expect((await target.sessions.get(document.id))?.index.name).toBe("Source");
  expect((await target.tools.read(cold.id)).snapshot.result).toBe(
    "large saved result".repeat(100000)
  );
  expect(await target.tools.list()).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ id: cold.id })])
  );
  expect((await target.tools.read(pending.id)).snapshot).toMatchObject({
    status: "interrupted",
    approval: { status: "expired" },
    error: { code: "ARCHIVE_RESTORED" },
  });
  expect(
    await target.tools.submit(
      command("source-result", "large saved result".repeat(100000))
    )
  ).toMatchObject({ id: cold.id, status: "completed" });
  expect(await target.tools.submit(command("local-result"))).toMatchObject({
    id: local.id,
    status: "completed",
  });
  expect(target.invoke).toHaveBeenCalledOnce();
  await fs.unlink(path.join(target.root, input.sessions));
  await fs.unlink(path.join(target.root, input.tools!));
  expect(await target.archives.import(input)).toEqual(receipt);
  await target.close();
  owners.splice(owners.indexOf(target), 1);
  const reopened = await owner("target");
  expect(await reopened.archives.import(input)).toEqual(receipt);
  expect((await reopened.tools.read(cold.id)).snapshot.result).toBe(
    "large saved result".repeat(100000)
  );
  expect(reopened.invoke).not.toHaveBeenCalled();
});

it("rolls both stores back when session receipt validation fails after tool rows were written, and returns both to WAL", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source", "shared-save");
  await save(target, "Target", "shared-save");
  await complete(source, "source-only");
  const input = await transfer(source, target);
  await expect(target.archives.import(input)).rejects.toMatchObject({
    code: "SESSION_OPERATION_CONFLICT",
  });
  expect((await target.sessions.get(document.id))?.index.name).toBe("Target");
  expect(await target.tools.findTask("source-only")).toBeNull();
  expect((await target.tools.getSettings()).revision).toBe(0);
  expect(
    sql(target, "llm-chat/session-repository.sqlite", "PRAGMA journal_mode")
  ).toEqual([{ journal_mode: "wal" }]);
  expect(
    sql(target, "backend/tool-runtime.sqlite", "PRAGMA journal_mode")
  ).toEqual([{ journal_mode: "wal" }]);
  expect((await complete(target, "after-rollback")).status).toBe("accepted");
});

it("rejects conflicting tool identities before modifying either repository", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  await save(target, "Target");
  await complete(source, "shared-operation", "source");
  const local = await complete(target, "shared-operation", "local");
  await expect(
    target.archives.import(await transfer(source, target))
  ).rejects.toMatchObject({ code: "TOOL_OPERATION_CONFLICT" });
  expect((await target.sessions.get(document.id))?.index.name).toBe("Target");
  expect((await target.tools.read(local.id)).snapshot.result).toBe("local");
});

it("refuses restoration until live task cleanup is drained and then restores without executing the imported task", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  await save(target, "Target");
  await complete(source, "saved");
  const active = await target.tools.submit(command("active", "wait", true));
  await until(
    () => target.tools.read(active.id),
    (value) => value.snapshot.status === "waitingApproval"
  );
  const input = await transfer(source, target);
  await expect(target.archives.import(input)).rejects.toMatchObject({
    code: "REPOSITORY_TASKS_ACTIVE",
  });
  expect((await target.sessions.get(document.id))?.index.name).toBe("Target");
  await target.tools.cancelAndDrain(active.id);
  await target.archives.import(input);
  expect((await target.tools.findTask("saved"))?.status).toBe("completed");
  expect(target.invoke).toHaveBeenCalledOnce();
});

it("merges sessions and settings by local identity while importing missing task receipts", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  await save(target, "Target");
  await complete(source, "saved");
  await source.tools.saveSettings({
    revision: 0,
    tools: { tool: { enabled: false, settings: {} } },
  });
  await target.tools.saveSettings({
    revision: 0,
    tools: { tool: { enabled: true, settings: {} } },
  });
  await target.archives.import(await transfer(source, target, true));
  expect((await target.sessions.get(document.id))?.index.name).toBe("Target");
  expect(await target.tools.getSettings()).toEqual({
    revision: 2,
    tools: { tool: { enabled: true, settings: {} } },
  });
  expect((await target.tools.findTask("saved"))?.status).toBe("completed");
  expect(target.invoke).not.toHaveBeenCalled();
});

it("keeps a later local outcome when an older backup still has its approval pending", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  const task = await source.tools.submit(
    command("original", "final outcome", true)
  );
  const waiting = await until(
    () => source.tools.read(task.id),
    (value) => value.snapshot.status === "waitingApproval"
  );
  const older = await transfer(source, target);
  await source.tools.resolveApproval({
    taskId: task.id,
    approvalId: waiting.snapshot.approval!.id,
    decision: "approve",
  });
  await until(
    () => source.tools.read(task.id),
    (value) => value.snapshot.status === "completed"
  );
  await source.tools.cancelAndDrain(task.id);
  await target.archives.import(await transfer(source, target));
  await target.archives.import(older);
  expect((await target.tools.read(task.id)).snapshot).toMatchObject({
    status: "completed",
    result: "final outcome",
    approval: { status: "approved" },
  });
  expect(
    await target.tools.submit(command("original", "final outcome", true))
  ).toMatchObject({ id: task.id, result: "final outcome" });
  expect(target.invoke).not.toHaveBeenCalled();
});

it("rejects an archive whose task payload disagrees with its durable receipt key", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  await save(target, "Target");
  await complete(source, "original");
  const input = await transfer(source, target);
  const db = new DatabaseSync(path.join(target.root, input.tools!));
  try {
    db.prepare(
      "UPDATE tool_tasks SET snapshot_json=json_set(snapshot_json,'$.operationId','wrong')"
    ).run();
  } finally {
    db.close();
  }
  await expect(target.archives.import(input)).rejects.toMatchObject({
    code: "INVALID_TOOL_ARCHIVE",
  });
  expect((await target.sessions.get(document.id))?.index.name).toBe("Target");
  expect(await target.tools.findTask("original")).toBeNull();
});

// A real Bun owner dies after writing attached tool rows, before the enclosing session transaction commits.
it("recovers both live databases after a Bun crash inside the shared restore transaction", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await save(source, "Source");
  await save(target, "Target");
  await complete(source, "imported-effect");
  const local = await complete(target, "local-effect");
  const input = await transfer(source, target);
  await target.close();
  owners.splice(owners.indexOf(target), 1);
  const { spawn } = await import("node:child_process");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const module = (relative: string) =>
    pathToFileURL(fileURLToPath(new URL(relative, import.meta.url))).href;
  const script = path.join(directory, "crash-restore.mjs");
  await fs.writeFile(
    script,
    [
      `import { SessionRepository } from ${JSON.stringify(module("../chat/repository.ts"))};`,
      `import { BackendToolRuntime } from ${JSON.stringify(module("../tools/runtime.ts"))};`,
      `import { BackendToolRegistry } from ${JSON.stringify(module("../tools/registry.ts"))};`,
      `import { NodeToolRuntimeStorage } from ${JSON.stringify(module("../tools/node-storage.ts"))};`,
      `const root=${JSON.stringify(target.root)}, command=${JSON.stringify(input)};`,
      `const sessions=new SessionRepository(root);`,
      `const registry=new BackendToolRegistry({debug(){},info(){},warn(){},error(){}});`,
      `const tools=new BackendToolRuntime(registry,new NodeToolRuntimeStorage(root));`,
      `await tools.initialize();`,
      `await tools.withRepositoryRestore(command.tools,command.merge,async companion=>sessions.importRepository({operationId:command.operationId,relative:command.sessions,merge:command.merge},{...companion,prepare(db){const apply=companion.prepare(db);return ()=>{apply();process.exit(73);};}}));`,
    ].join("\n"),
    "utf8"
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (bytes) => {
    output += bytes;
  });
  child.stderr.on("data", (bytes) => {
    output += bytes;
  });
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(exit, output).toBe(73);
  const reopened = await owner("target");
  expect((await reopened.sessions.get(document.id))?.index.name).toBe("Target");
  expect(await reopened.tools.findTask("imported-effect")).toBeNull();
  expect((await reopened.tools.read(local.id)).snapshot.result).toBe("result");
  expect(await reopened.archives.import(input)).toEqual({
    sessionCount: 1,
    taskCount: 1,
  });
  expect((await reopened.sessions.get(document.id))?.index.name).toBe("Source");
  expect((await reopened.tools.findTask("imported-effect"))?.status).toBe(
    "completed"
  );
}, 20000);

// An old backup must not resurrect a locally cleared result; a new backup carries the marker to a fresh owner.
it("preserves explicit result clearing through stale overwrite restore and a fresh backup round trip", async () => {
  const source = await owner("source"),
    target = await owner("target"),
    fresh = await owner("fresh");
  const task = await complete(source, "cleared-result", "saved result");
  await target.archives.import(await transfer(source, target));
  const cleared = await target.tools.clearTaskResult(task.id);
  await target.archives.import(await transfer(source, target));
  expect((await target.tools.read(task.id)).snapshot).toEqual(cleared);
  await fresh.archives.import(await transfer(target, fresh));
  expect((await fresh.tools.read(task.id)).snapshot).toEqual(cleared);
  expect(
    await fresh.tools.submit(command("cleared-result", "saved result"))
  ).toEqual(cleared);
  expect(fresh.invoke).not.toHaveBeenCalled();
});

// Recovery review travels with receipts, while a stale overwrite keeps the local acknowledgment authoritative.
it("keeps file recovery review across stale overwrite and fresh owner restore", async () => {
  const source = await owner("source"),
    target = await owner("target"),
    fresh = await owner("fresh");
  const original = {
    fingerprint: "b".repeat(64),
    snapshot: {
      id: "reviewed-file",
      operationId: "reviewed-file",
      toolId: "aio-file-operator",
      method: "move_file",
      status: "interrupted" as const,
      createdAt: 1,
      updatedAt: 2,
      error: { code: "FILE_TRANSFER_RECOVERY_REQUIRED", message: "Inspect" },
      result: { backupPath: "/held" },
    },
  };
  await source.storage.write(
    { version: 1, settings: { revision: 0, tools: {} }, tasks: [original] },
    [original.snapshot.id]
  );
  await source.storage.archive([original.snapshot.id], 3);
  await target.archives.import(await transfer(source, target));
  const pending = await target.tools.read(original.snapshot.id);
  const reviewed = await target.tools.resolveFileRecovery(
    original.snapshot.id,
    pending.fileRecoveryVersion!
  );
  await target.archives.import(await transfer(source, target));
  expect((await target.tools.read(original.snapshot.id)).snapshot).toEqual(
    reviewed
  );
  await fresh.archives.import(await transfer(target, fresh));
  expect((await fresh.tools.read(original.snapshot.id)).snapshot).toEqual(
    reviewed
  );
  expect(
    (await fresh.tools.list()).some((task) => task.id === original.snapshot.id)
  ).toBe(false);
  const cleared = await fresh.tools.clearTaskResult(original.snapshot.id);
  expect(cleared.fileRecoveryResolvedAt).toBe(reviewed.fileRecoveryResolvedAt);
  expect(fresh.invoke).not.toHaveBeenCalled();
});
