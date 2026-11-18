// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { SessionRepository } from "../chat/repository";
import { openSessionDatabase } from "../chat/database";
import { BackendToolRuntime } from "../tools/runtime";
import { BackendToolRegistry } from "../tools/registry";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import { RepositoryArchives } from "./runtime";
import { RepositoryAccessScope } from "./access";
import { TOOL_HOT_AGE_MS } from "../tools/task-history";
import { deferred, until } from "../tools/__tests__/fixture";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ToolMethod } from "../tools/types";
const command = {
  operationId: "operation",
  toolId: "tool",
  method: "run",
  args: {},
};
const document: SessionDocument = {
  id: "session",
  name: "before",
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
      content: textMessageParts("Saved body"),
      role: "system",
      status: "complete",
    },
  },
};
let root: string,
  sessions: SessionRepository,
  storage: NodeToolRuntimeStorage,
  tools: BackendToolRuntime,
  archives: RepositoryArchives;
const invoke = vi.fn<ToolMethod["invoke"]>();
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-repository-archive-"));
  sessions = new SessionRepository(root);
  storage = new NodeToolRuntimeStorage(root);
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  invoke.mockReset().mockResolvedValue("before");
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
  tools = new BackendToolRuntime(registry, storage);
  await tools.initialize();
  archives = new RepositoryArchives(sessions, tools);
  await sessions.save({
    operationId: "save-session",
    expectedRevision: null,
    session: document,
  });
});
afterEach(async () => {
  await archives.shutdown();
  await tools.shutdown();
  await sessions.close();
  vi.restoreAllMocks();
  if (!root.startsWith(path.join(os.tmpdir(), "aio-repository-archive-")))
    throw Error("Unexpected fixture root");
  await fs.rm(root, { recursive: true, force: true });
});
function read(filename: string, sql: string, ...args: string[]) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    return db.prepare(sql).get(...args)!;
  } finally {
    db.close();
  }
}
async function complete() {
  const receipt = await tools.submit(command);
  await until(
    () => tools.read(receipt.id),
    (value) => value.snapshot.status === "completed"
  );
  await tools.cancelAndDrain(receipt.id);
  return receipt;
}
// A microtask mutates both live WAL databases after the first VACUUM. A yielded capture would mix generations.
it("captures session content and cold task results at one commit point including committed WAL pages", async () => {
  const receipt = await complete();
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TOOL_HOT_AGE_MS + 1000);
  expect(await tools.list()).toEqual([]);
  clock.mockRestore();
  const sessionDb = await openSessionDatabase(
    path.join(root, "llm-chat/session-repository.sqlite")
  );
  const toolDb = await openSessionDatabase(
    path.join(root, "backend/tool-runtime.sqlite")
  );
  try {
    const prepare = sessions.prepareSnapshot.bind(sessions);
    vi.spyOn(sessions, "prepareSnapshot").mockImplementation(async () => {
      const prepared = await prepare();
      return {
        ...prepared,
        write() {
          prepared.write();
          queueMicrotask(() => {
            sessionDb.exec(
              "UPDATE sessions SET document_json=json_set(document_json,'$.name','after'),index_json=json_set(index_json,'$.name','after')"
            );
            toolDb
              .prepare("UPDATE tool_results SET result_json=? WHERE task_id=?")
              .run(JSON.stringify("after"), receipt.id);
          });
        },
      };
    });
    const snapshot = await archives.export(crypto.randomUUID());
    expect(
      JSON.parse(
        String(
          read(
            snapshot.sessions,
            "SELECT document_json FROM sessions WHERE id=?",
            document.id
          ).document_json
        )
      ).name
    ).toBe("before");
    expect(
      JSON.parse(
        String(
          read(
            snapshot.tools,
            "SELECT result_json FROM tool_results WHERE task_id=?",
            receipt.id
          ).result_json
        )
      )
    ).toBe("before");
    expect(
      read(
        snapshot.tools,
        "SELECT task_id FROM tool_archives WHERE task_id=?",
        receipt.id
      ).task_id
    ).toBe(receipt.id);
    expect(
      read(
        snapshot.tools,
        "SELECT operation_id FROM tool_tasks WHERE id=?",
        receipt.id
      ).operation_id
    ).toBe(command.operationId);
    expect(
      JSON.parse(
        String(
          toolDb
            .prepare("SELECT result_json FROM tool_results WHERE task_id=?")
            .get(receipt.id)?.result_json
        )
      )
    ).toBe("after");
    if (process.platform !== "win32") {
      expect((await fs.stat(snapshot.sessions)).mode & 0o777).toBe(0o600);
      expect((await fs.stat(snapshot.tools)).mode & 0o777).toBe(0o600);
    }
    await Promise.all([
      archives.release(snapshot.id),
      archives.release(snapshot.id),
    ]);
    await expect(fs.stat(snapshot.sessions)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(fs.stat(snapshot.tools)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    sessionDb.close();
    toolDb.close();
  }
});
it("rejects a backup with an unsaved outcome, removes partial files and captures it once saving recovers", async () => {
  let unavailable = false;
  const write = storage.write.bind(storage);
  vi.spyOn(storage, "write").mockImplementation((state, ids) =>
    unavailable ? Promise.reject(Error("disk unavailable")) : write(state, ids)
  );
  invoke.mockImplementation(async () => {
    unavailable = true;
    return "retained outcome";
  });
  const receipt = await tools.submit(command);
  await until(
    () => tools.read(receipt.id),
    (value) => value.snapshot.error?.code === "RESULT_NOT_SAVED"
  );
  await expect(archives.export(crypto.randomUUID())).rejects.toMatchObject({
    code: "TASK_STATE_NOT_SAVED",
  });
  expect(
    await fs.readdir(path.join(root, "llm-chat/session-transfer"))
  ).toEqual([]);
  unavailable = false;
  const snapshot = await archives.export(crypto.randomUUID());
  expect(
    JSON.parse(
      String(
        read(
          snapshot.tools,
          "SELECT result_json FROM tool_results WHERE task_id=?",
          receipt.id
        ).result_json
      )
    )
  ).toBe("retained outcome");
  expect(invoke).toHaveBeenCalledOnce();
});
it("cleans both partial files after the second capture fails and allows a complete retry", async () => {
  await complete();
  const prepare = storage.prepareSnapshot.bind(storage);
  vi.spyOn(storage, "prepareSnapshot").mockImplementationOnce(async () => {
    const prepared = await prepare();
    return {
      ...prepared,
      write() {
        throw Error("snapshot disk full");
      },
    };
  });
  await expect(archives.export(crypto.randomUUID())).rejects.toThrow(
    "snapshot disk full"
  );
  expect(
    await fs.readdir(path.join(root, "llm-chat/session-transfer"))
  ).toEqual([]);
  expect(await fs.readdir(path.join(root, "backend/tool-transfer"))).toEqual(
    []
  );
  const snapshot = await archives.export(crypto.randomUUID());
  expect((await fs.stat(snapshot.sessions)).size).toBeGreaterThan(0);
  expect((await fs.stat(snapshot.tools)).size).toBeGreaterThan(0);
});
it("bounds unreleased captures and releases only owner-issued identities without changing live repositories", async () => {
  await complete();
  const first = await archives.export(crypto.randomUUID()),
    second = await archives.export(crypto.randomUUID());
  await expect(archives.export(crypto.randomUUID())).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_BUSY",
  });
  await expect(
    archives.release("../session-repository.sqlite")
  ).rejects.toMatchObject({ code: "INVALID_REPOSITORY_SNAPSHOT" });
  await archives.release(first.id);
  await archives.release(first.id);
  const next = await archives.export(crypto.randomUUID());
  expect(next.id).not.toBe(second.id);
  expect((await sessions.get(document.id))?.index.name).toBe("before");
  expect((await tools.findTask(command.operationId))?.result).toBe("before");
});
it("waits for an in-flight capture at shutdown and removes its files before closing its databases", async () => {
  const checkpoint = deferred();
  archives = new RepositoryArchives(sessions, tools, () => checkpoint.promise);
  const pending = archives.export(crypto.randomUUID());
  const stop = archives.shutdown();
  checkpoint.resolve();
  const snapshot = await pending;
  await stop;
  await expect(fs.stat(snapshot.sessions)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(fs.stat(snapshot.tools)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(archives.export(crypto.randomUUID())).rejects.toMatchObject({
    code: "RUNTIME_STOPPED",
  });
});

// Retrying a lost response must reuse the same capture and its original release identity.
it("replays in-flight and completed captures by caller identity and can release before the response returns", async () => {
  const checkpoint = deferred();
  archives = new RepositoryArchives(sessions, tools, () => checkpoint.promise);
  const id = crypto.randomUUID();
  const first = archives.export(id);
  expect(archives.export(id)).toBe(first);
  checkpoint.resolve();
  const snapshot = await first;
  expect(await archives.export(id)).toEqual(snapshot);
  await archives.release(id);
  const nextGate = deferred();
  archives = new RepositoryArchives(sessions, tools, () => nextGate.promise);
  const nextId = crypto.randomUUID();
  const pending = archives.export(nextId);
  const released = archives.release(nextId);
  nextGate.resolve();
  const next = await pending;
  await released;
  await expect(fs.stat(next.sessions)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(fs.stat(next.tools)).rejects.toMatchObject({ code: "ENOENT" });
});
it("refuses to overwrite a changed prepared destination and leaves the live session intact", async () => {
  const snapshot = await sessions.prepareSnapshot();
  try {
    if (process.platform !== "win32")
      expect((await fs.stat(snapshot.path)).mode & 0o777).toBe(0o600);
    await fs.writeFile(snapshot.path, "changed destination");
    expect(() => snapshot.write()).toThrow("临时文件已变化");
    expect(await fs.readFile(snapshot.path, "utf8")).toBe(
      "changed destination"
    );
    expect((await sessions.get(document.id))?.index.name).toBe("before");
  } finally {
    await snapshot.dispose();
  }
});

// Expiry must release the admission hook as well as the inner database/file owners.
it("releases request admission after a held restore lease expires and retains the finish error", async () => {
  await archives.shutdown();
  const scope = new RepositoryAccessScope();
  archives = new RepositoryArchives(
    sessions,
    tools,
    undefined,
    undefined,
    undefined,
    50
  );
  let inputHeld = false;
  archives.setInputScope(async (_command, action) => {
    inputHeld = true;
    try {
      return await action();
    } finally {
      inputHeld = false;
    }
  });
  archives.setImportScope((action) => scope.restore(action));
  const relative = path
    .relative(root, await sessions.exportRepository())
    .split(path.sep)
    .join("/");
  const operationId = crypto.randomUUID();
  await archives.import({
    operationId,
    sessions: relative,
    merge: false,
    hold: true,
  });
  expect(inputHeld).toBe(true);
  await expect(scope.run(() => null)).rejects.toMatchObject({
    code: "REPOSITORY_RESTORING",
  });
  await until(
    () => scope.run(() => true).catch(() => false),
    (available) => available
  );
  await until(
    () => inputHeld,
    (value) => !value
  );
  await expect(archives.finishImport(operationId)).rejects.toMatchObject({
    code: "REPOSITORY_LEASE_EXPIRED",
  });
  await expect(
    scope.run(() => sessions.get(document.id))
  ).resolves.toHaveProperty("index.name", "before");
});

it("compacts task storage with complete hot/cold receipts preserved and rejects active work or snapshot leases", async () => {
  invoke.mockResolvedValueOnce("large result".repeat(200000));
  const receipt = await complete();
  const original = (await tools.read(receipt.id)).snapshot;
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TOOL_HOT_AGE_MS + 1000);
  expect(await tools.list()).toEqual([]);
  clock.mockRestore();
  await tools.clearTaskResult(receipt.id);
  const cleared = (await tools.read(receipt.id)).snapshot;
  const usage = await archives.storageUsage();
  expect(
    usage.find((item) => item.key === "tools")!.reusableBytes
  ).toBeGreaterThan(1024 * 1024);
  const snapshot = await archives.export(crypto.randomUUID());
  await expect(archives.compactStorage("tools")).rejects.toMatchObject({
    code: "REPOSITORY_RESTORING",
  });
  await archives.release(snapshot.id);
  const compacted = await archives.compactStorage("tools");
  expect(compacted.after.reusableBytes).toBe(0);
  expect((await tools.read(receipt.id)).snapshot).toEqual(cleared);
  expect((await tools.submit(command)).id).toBe(original.id);
  expect((await sessions.get(document.id))?.detail).toMatchObject({
    id: document.id,
    nodes: document.nodes,
  });
  const held = deferred();
  invoke.mockImplementationOnce(() => held.promise.then(() => null));
  const active = await tools.submit({ ...command, operationId: "active" });
  await until(
    () => tools.read(active.id),
    (value) => value.snapshot.status === "running"
  );
  try {
    await expect(archives.compactStorage("sessions")).rejects.toMatchObject({
      code: "REPOSITORY_TASKS_ACTIVE",
    });
  } finally {
    held.resolve();
    await tools.cancelAndDrain(active.id);
  }
  await expect(archives.compactStorage("sessions")).resolves.toHaveProperty(
    "completedAt"
  );
});
it("holds maintenance admission against archive producers and waits for it before shutdown", async () => {
  const scope = new RepositoryAccessScope();
  archives.setImportScope((action) => scope.restore(action));
  const entered = deferred(),
    release = deferred();
  const usage = storage.storageUsage.bind(storage);
  vi.spyOn(storage, "storageUsage").mockImplementationOnce(async (value) => {
    entered.resolve();
    await release.promise;
    return usage(value);
  });
  const task = archives.compactStorage("tools");
  await entered.promise;
  const stopped = vi.fn();
  try {
    await expect(scope.run(() => null)).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    await expect(archives.export(crypto.randomUUID())).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    await expect(archives.compactStorage("sessions")).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    const stopping = archives.shutdown().then(stopped);
    await Promise.resolve();
    expect(stopped).not.toHaveBeenCalled();
    release.resolve();
    await task;
    await stopping;
  } finally {
    release.resolve();
  }
  expect(stopped).toHaveBeenCalledOnce();
  await expect(archives.compactStorage("tools")).rejects.toMatchObject({
    code: "RUNTIME_STOPPED",
  });
});
