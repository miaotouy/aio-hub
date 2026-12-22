// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sanitizeImportedAgent } from "../agents/import-config";
import { BackendServices } from "../services";
import { SessionRepository } from "../chat/repository";
import { deferred, until } from "../tools/__tests__/fixture";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { RepositorySnapshot } from "../../shared/runtime/repository-archive";
import type { RepositoryRestoreCommand } from "../../shared/runtime/repository-archive";
let root: string, services: BackendServices, command: RepositoryRestoreCommand;
let stopped: Promise<void> | undefined;
const document: SessionDocument = {
  id: "session",
  name: "Source",
  createdAt: "2026-11-10",
  updatedAt: "2026-11-10",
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
      content: textMessageParts("Saved"),
      role: "system",
      status: "complete",
    },
  },
};
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-repository-admission-"))
  );
  stopped = undefined;
  services = new BackendServices({ root: path.join(root, "target") });
  await services.initialize();
  const source = new SessionRepository(path.join(root, "source"));
  try {
    await source.save({
      operationId: "save-source",
      expectedRevision: null,
      session: document,
    });
    const snapshot = await source.exportRepository();
    const relative =
      "llm-chat/session-transfer/" + crypto.randomUUID() + ".sqlite";
    const filename = path.join(root, "target", relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.copyFile(snapshot, filename);
    command = {
      operationId: crypto.randomUUID(),
      sessions: relative,
      merge: false,
    };
  } finally {
    await source.close();
  }
  await services.sessions.save({
    operationId: "save-target",
    expectedRevision: null,
    session: { ...document, name: "Local" },
  });
});
afterEach(async () => {
  await (stopped ?? services.shutdown());
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function saveCommand() {
  const state = await services.fileSettings.read();
  return {
    operationId: crypto.randomUUID(),
    expectedRevision: state.revision,
    config: { ...state.config, maxFileSize: 2048 },
  };
}
// Public RPC behavior: config writes, held restore, reconciliation, replay and shutdown share one boundary.
it.each(["repositories.import", "repositories.importFiles"])(
  "rejects %s while a configuration save is in flight and allows retry afterward",
  async (method) => {
    const inputCommand =
      method === "repositories.import"
        ? command
        : {
            operationId: command.operationId,
            files: (await stageFiles({ "module/config.json": "accepted" }))
              .files,
            merge: false,
          };
    const entered = deferred(),
      release = deferred(),
      input = await saveCommand();
    const save = services.fileSettings.save.bind(services.fileSettings);
    vi.spyOn(services.fileSettings, "save").mockImplementationOnce(
      async (value) => {
        entered.resolve();
        await release.promise;
        return save(value);
      }
    );
    const saving = services.call("fileOperator.saveSettings", input);
    await entered.promise;
    try {
      await expect(services.call(method, inputCommand)).rejects.toMatchObject({
        code: "REPOSITORY_REQUESTS_ACTIVE",
      });
      expect((await services.sessions.get(document.id))?.index.name).toBe(
        "Local"
      );
    } finally {
      release.resolve();
      await saving;
    }
    await expect(services.call(method, inputCommand)).resolves.toMatchObject({
      sessionCount: method === "repositories.import" ? 1 : 0,
    });
    expect((await services.sessions.get(document.id))?.index.name).toBe(
      method === "repositories.import" ? "Source" : "Local"
    );
    await expect(
      services.call("fileOperator.readSettings", null)
    ).resolves.toMatchObject({ config: { maxFileSize: 2048 } });
  }
);
it("holds all domain RPCs until host finish, while archive control remains available", async () => {
  const input = await saveCommand(),
    save = vi.spyOn(services.fileSettings, "save");
  await services.call("repositories.import", { ...command, hold: true });
  try {
    for (const [method, payload] of [
      ["fileOperator.readSettings", null],
      ["fileOperator.saveSettings", input],
      ["distillerySettings.read", null],
      ["agents.list", null],
      ["sessions.get", { id: document.id }],
    ] as const) {
      await expect(services.call(method, payload)).rejects.toMatchObject({
        code: "REPOSITORY_RESTORING",
      });
    }
    expect(save).not.toHaveBeenCalled();
    await expect(
      services.call("repositories.import", {
        ...command,
        operationId: crypto.randomUUID(),
      })
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
    await expect(
      services.call("repositories.export", { id: crypto.randomUUID() })
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
  } finally {
    await services.call("repositories.finishImport", {
      operationId: command.operationId,
    });
  }
  await expect(
    services.call("fileOperator.saveSettings", input)
  ).resolves.toHaveProperty("revision");
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toMatchObject({ config: { maxFileSize: 2048 } });
});
it.each([false, true])(
  "holds admission through late reconciliation and releases after its outcome (failure=%s)",
  async (fail) => {
    const entered = deferred(),
      release = deferred(),
      reconcile = services.chatSessions.reconcile.bind(services.chatSessions);
    const error = Error("late reconciliation failed");
    vi.spyOn(services.chatSessions, "reconcile").mockImplementationOnce(
      async () => {
        entered.resolve();
        await release.promise;
        if (fail) throw error;
        await reconcile();
      }
    );
    await services.call("repositories.import", { ...command, hold: true });
    const finishing = services.call("repositories.finishImport", {
      operationId: command.operationId,
    });
    const outcome = fail
      ? expect(finishing).rejects.toBe(error)
      : expect(finishing).resolves.toBeNull();
    await entered.promise;
    try {
      await expect(
        services.call("fileOperator.readSettings", null)
      ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
    } finally {
      release.resolve();
      await outcome;
    }
    await expect(
      services.call("fileOperator.readSettings", null)
    ).resolves.toHaveProperty("revision");
    // A durable receipt retry still reconciles, but must release admission before returning.
    await expect(
      services.call("repositories.import", command)
    ).resolves.toMatchObject({ sessionCount: 1 });
    await expect(
      services.call("fileOperator.readSettings", null)
    ).resolves.toHaveProperty("revision");
  }
);
it("keeps legacy session imports inside the same restore scope and usable after completion", async () => {
  await expect(
    services.call("sessions.importRepository", {
      operationId: command.operationId,
      relative: command.sessions,
      merge: false,
    })
  ).resolves.toMatchObject({ sessionCount: 1 });
  expect((await services.sessions.get(document.id))?.index.name).toBe("Source");
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
});
it("releases admission after an invalid staged database fails restoration", async () => {
  await fs.writeFile(
    path.join(root, "target", command.sessions),
    "damaged database"
  );
  await expect(
    services.call("repositories.import", command)
  ).rejects.toBeDefined();
  expect((await services.sessions.get(document.id))?.index.name).toBe("Local");
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
});
it("stops new requests and waits accepted configuration saves before closing repositories", async () => {
  const entered = deferred(),
    release = deferred(),
    closingRegistry = deferred(),
    input = await saveCommand();
  const save = services.fileSettings.save.bind(services.fileSettings),
    registryShutdown = services.registry.shutdown.bind(services.registry);
  vi.spyOn(services.fileSettings, "save").mockImplementationOnce(
    async (value) => {
      entered.resolve();
      await release.promise;
      return save(value);
    }
  );
  vi.spyOn(services.registry, "shutdown").mockImplementationOnce(async () => {
    await registryShutdown();
    closingRegistry.resolve();
  });
  const close = vi.spyOn(services.sessions, "close");
  const saving = services.call("fileOperator.saveSettings", input);
  await entered.promise;
  stopped = services.shutdown();
  try {
    await closingRegistry.promise;
    await expect(
      services.call("fileOperator.readSettings", null)
    ).rejects.toMatchObject({ code: "RUNTIME_STOPPED" });
    expect(close).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await saving;
    await stopped;
  }
  expect(close).toHaveBeenCalledOnce();
});

it("keeps held-import reconciliation owned while shutdown rejects new requests", async () => {
  const entered = deferred(),
    release = deferred();
  const reconcile = services.chatSessions.reconcile.bind(services.chatSessions);
  vi.spyOn(services.chatSessions, "reconcile").mockImplementationOnce(
    async () => {
      entered.resolve();
      await release.promise;
      await reconcile();
    }
  );
  const close = vi.spyOn(services.sessions, "close");
  await services.call("repositories.import", { ...command, hold: true });
  stopped = services.shutdown();
  await entered.promise;
  try {
    await expect(
      services.call("fileOperator.readSettings", null)
    ).rejects.toMatchObject({ code: "RUNTIME_STOPPED" });
    expect(close).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await stopped;
  }
  expect(close).toHaveBeenCalledOnce();
});

it("retains host admission when replaying a durable held receipt after staging files are removed", async () => {
  const receipt = await services.call("repositories.import", command);
  await fs.rm(path.join(root, "target", command.sessions));
  await expect(
    services.call("repositories.import", { ...command, hold: true })
  ).resolves.toEqual(receipt);
  try {
    await expect(
      services.call("fileOperator.readSettings", null)
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
  } finally {
    await services.call("repositories.finishImport", {
      operationId: command.operationId,
    });
  }
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
});

it("keeps restored role namespaces reserved before the next package import in the same window", async () => {
  await services.agents.list();
  const agent = sanitizeImportedAgent({
    id: "restored",
    name: "小雪",
    shortId: "restore2",
    modelId: "model",
    profileId: "profile",
    createdAt: "2026-12-22",
  });
  const staged = await stageFiles({
    "agent-manager/repository/restored.json": JSON.stringify({
      schema: 1,
      id: agent.id,
      revision: 1,
      operations: {},
      document: agent,
      projection: { before: null, after: null },
    }),
  });
  await services.call("repositories.importFiles", {
    operationId: crypto.randomUUID(),
    files: staged.files,
    merge: false,
  });
  expect((await services.agents.get(agent.id))?.shortId).toBe("restore2");
  const reserved = await services.agents.reserveImportShortIds(
    new Map([["new-role", "restore2"]])
  );
  try {
    expect(reserved.shortIds.get("new-role")).toMatch(/^[a-z0-9]{8}$/);
    expect(reserved.shortIds.get("new-role")).not.toBe("restore2");
  } finally {
    reserved.release();
  }
});

async function stageFiles(entries: Record<string, string>) {
  const prefix = "backend/repository-transfer/" + crypto.randomUUID() + "-";
  const files = prefix + "files.json";
  const manifest: { relative: string; staged: string }[] = [];
  for (const [relative, content] of Object.entries(entries)) {
    const staged = prefix + manifest.length + ".bin";
    const filename = path.join(root, "target", staged);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, content);
    manifest.push({ relative, staged });
  }
  await fs.writeFile(
    path.join(root, "target", files),
    JSON.stringify(manifest)
  );
  return { files, manifest };
}
it("commits ordinary files with the real session receipt and replays persisted counts after staging is removed", async () => {
  const staged = await stageFiles({
    "module/config.json": '{"restored":true}',
    "new/deep/body.txt": "restored body",
  });
  const input = { ...command, files: staged.files };
  await expect(services.call("repositories.import", input)).resolves.toEqual({
    sessionCount: 1,
    taskCount: 0,
    fileCount: 2,
    mergedCount: 0,
  });
  expect((await services.sessions.get(document.id))?.index.name).toBe("Source");
  expect(
    await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
  ).toBe('{"restored":true}');
  for (const relative of [
    command.sessions,
    staged.files,
    ...staged.manifest.map((entry) => entry.staged),
  ])
    await fs.rm(path.join(root, "target", relative));
  await expect(services.call("repositories.import", input)).resolves.toEqual({
    sessionCount: 1,
    taskCount: 0,
    fileCount: 2,
    mergedCount: 0,
  });
});
it("restores ordinary before-images when a real staged database fails validation", async () => {
  await fs.mkdir(path.join(root, "target/module"), { recursive: true });
  await fs.writeFile(
    path.join(root, "target/module/config.json"),
    "original bytes"
  );
  const staged = await stageFiles({
    "module/config.json": "incoming bytes",
    "new/deep/body.txt": "incoming body",
  });
  await fs.writeFile(
    path.join(root, "target", command.sessions),
    "damaged database"
  );
  await expect(
    services.call("repositories.import", { ...command, files: staged.files })
  ).rejects.toBeDefined();
  expect((await services.sessions.get(document.id))?.index.name).toBe("Local");
  expect(
    await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
  ).toBe("original bytes");
  await expect(fs.stat(path.join(root, "target/new"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
});
it("binds the ordinary-file manifest to the durable import identity", async () => {
  const staged = await stageFiles({ "module/config.json": "accepted" });
  await services.call("repositories.import", {
    ...command,
    files: staged.files,
  });
  const other = await stageFiles({ "module/config.json": "different" });
  await expect(
    services.call("repositories.import", { ...command, files: other.files })
  ).rejects.toMatchObject({ code: "SESSION_OPERATION_CONFLICT" });
  expect(
    await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
  ).toBe("accepted");
});

it.each([
  { databaseCommitted: false, fileOnly: false },
  { databaseCommitted: true, fileOnly: false },
  { databaseCommitted: false, fileOnly: true },
  { databaseCommitted: true, fileOnly: true },
])(
  "recovers files before backend admission after process death ($databaseCommitted, fileOnly=$fileOnly)",
  async ({ databaseCommitted, fileOnly }) => {
    const staged = await stageFiles({
      "module/config.json": "incoming",
      "new/deep/body.txt": "incoming body",
    });
    await fs.mkdir(path.join(root, "target/module"), { recursive: true });
    await fs.writeFile(path.join(root, "target/module/config.json"), "local");
    stopped = services.shutdown();
    await stopped;
    const script = path.join(root, "backend-crash.mjs");
    const modulePath = (relative: string) =>
      fileURLToPath(new URL(relative, import.meta.url));
    await fs.writeFile(
      script,
      [
        'import {writeFileSync} from "node:fs";',
        "import {BackendServices} from " +
          JSON.stringify(modulePath("../services.ts")) +
          ";",
        "import {SessionRepository} from " +
          JSON.stringify(modulePath("../chat/repository.ts")) +
          ";",
        "const root=" +
          JSON.stringify(path.join(root, "target")) +
          ", committed=" +
          JSON.stringify(databaseCommitted) +
          ";",
        "const method=" +
          JSON.stringify(fileOnly ? "commitFileImport" : "importRepository") +
          ";const original=SessionRepository.prototype[method];",
        'SessionRepository.prototype[method]=async function(...args){if(committed)await original.apply(this,args);writeFileSync(root+"/crash-point",String(committed));process.kill(process.pid,"SIGKILL");};',
        "const backend=new BackendServices({ root });await backend.initialize();await backend.call(" +
          JSON.stringify(
            fileOnly ? "repositories.importFiles" : "repositories.import"
          ) +
          "," +
          JSON.stringify(
            fileOnly
              ? {
                  operationId: command.operationId,
                  files: staged.files,
                  merge: false,
                }
              : { ...command, files: staged.files }
          ) +
          ');throw Error("Missed crash");',
      ].join("\n")
    );
    const child = spawn("bun", [script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", () => resolve());
    });
    expect(
      await fs.readFile(path.join(root, "target/crash-point"), "utf8"),
      output
    ).toBe(String(databaseCommitted));
    services = new BackendServices({ root: path.join(root, "target") });
    stopped = undefined;
    // Public calls themselves wait for physical startup compensation.
    const restored = (await services.call("sessions.get", {
      id: document.id,
    })) as { index: { name: string } };
    expect(restored.index.name).toBe(
      databaseCommitted && !fileOnly ? "Source" : "Local"
    );
    expect(
      await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
    ).toBe(databaseCommitted ? "incoming" : "local");
    if (databaseCommitted)
      expect(
        await fs.readFile(path.join(root, "target/new/deep/body.txt"), "utf8")
      ).toBe("incoming body");
    else
      await expect(
        fs.stat(path.join(root, "target/new"))
      ).rejects.toMatchObject({ code: "ENOENT" });
  },
  20000
);

it("restores files with both live databases under Bun without retaining a witness read lock", async () => {
  const staged = await stageFiles({ "module/config.json": "accepted" });
  const snapshot = (await services.call("repositories.export", {
    id: crypto.randomUUID(),
  })) as RepositorySnapshot;
  const tools = "backend/tool-transfer/" + crypto.randomUUID() + ".sqlite";
  await fs.mkdir(path.dirname(path.join(root, "target", tools)), {
    recursive: true,
  });
  await fs.copyFile(snapshot.tools, path.join(root, "target", tools));
  await services.call("repositories.release", {
    id: snapshot.id,
    lease: snapshot.lease,
  });
  stopped = services.shutdown();
  await stopped;
  const script = path.join(root, "bun-import.mjs");
  await fs.writeFile(
    script,
    [
      "import {BackendServices} from " +
        JSON.stringify(
          fileURLToPath(new URL("../services.ts", import.meta.url))
        ) +
        ";",
      'import {writeFileSync} from "node:fs";',
      "const root=" +
        JSON.stringify(path.join(root, "target")) +
        ";const backend=new BackendServices({ root });",
      'try{await backend.initialize();const receipt=await backend.call("repositories.import",' +
        JSON.stringify({ ...command, tools, files: staged.files }) +
        ');writeFileSync(root+"/receipt.json",JSON.stringify(receipt));}finally{await backend.shutdown();}',
    ].join("\n")
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(code, output).toBe(0);
  expect(
    JSON.parse(
      await fs.readFile(path.join(root, "target/receipt.json"), "utf8")
    )
  ).toEqual({ sessionCount: 1, taskCount: 0, fileCount: 1, mergedCount: 0 });
  expect(
    await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
  ).toBe("accepted");
}, 20000);

// File-only ZIPs share admission and crash recovery without replacing live databases.
it("preserves sessions and tool tasks while merging files, with durable replay after staging removal and restart", async () => {
  await services.registry.register({
    id: "restore-fixture",
    name: "Restore fixture",
    methods: [
      {
        metadata: { name: "run", parameters: [], returnType: "string" },
        invoke: () => "saved result",
      },
    ],
  });
  const task = await services.tools.submit({
    operationId: "accepted-task",
    toolId: "restore-fixture",
    method: "run",
    args: {},
  });
  await until(
    () => services.tools.read(task.id),
    (value) => value.snapshot.status === "completed"
  );
  await services.tools.cancelAndDrain(task.id);
  const before = await services.sessions.get(document.id),
    tasks = await services.tools.list();
  await fs.mkdir(path.join(root, "target/module"), { recursive: true });
  await fs.writeFile(
    path.join(root, "target/module/config.json"),
    '{"keep":true,"nested":{"local":1}}'
  );
  const staged = await stageFiles({
    "module/config.json": '{"nested":{"imported":2}}',
    "new/body.txt": "accepted",
  });
  const input = {
    operationId: command.operationId,
    files: staged.files,
    merge: true,
  };
  const receipt = {
    sessionCount: 0,
    taskCount: 0,
    fileCount: 2,
    mergedCount: 1,
  };
  await expect(
    services.call("repositories.importFiles", input)
  ).resolves.toEqual(receipt);
  expect(await services.sessions.get(document.id)).toEqual(before);
  expect(await services.tools.list()).toEqual(tasks);
  expect(
    JSON.parse(
      await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
    )
  ).toEqual({ keep: true, nested: { local: 1, imported: 2 } });
  for (const relative of [
    staged.files,
    ...staged.manifest.map((entry) => entry.staged),
  ])
    await fs.rm(path.join(root, "target", relative));
  await expect(
    services.call("repositories.importFiles", input)
  ).resolves.toEqual(receipt);
  await expect(
    services.call("repositories.importFiles", { ...input, merge: false })
  ).rejects.toMatchObject({ code: "SESSION_OPERATION_CONFLICT" });
  await expect(
    services.call("repositories.import", command)
  ).rejects.toMatchObject({ code: "SESSION_OPERATION_CONFLICT" });
  stopped = services.shutdown();
  await stopped;
  services = new BackendServices({ root: path.join(root, "target") });
  stopped = undefined;
  await expect(
    services.call("repositories.importFiles", input)
  ).resolves.toEqual(receipt);
  expect(await services.sessions.get(document.id)).toEqual(before);
  expect(await services.tools.list()).toEqual(tasks);
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
});
it.each(["publication", "receipt"])(
  "rolls back pure-file imports after %s failure and accepts the same command retry",
  async (phase) => {
    await fs.mkdir(path.join(root, "target/module/blocked"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, "target/module/config.json"),
      "original"
    );
    const staged = await stageFiles({
      "module/config.json": "incoming",
      "new/deep/body.txt": "incoming body",
      "module/blocked": "replacement",
    });
    const input = {
      operationId: command.operationId,
      files: staged.files,
      merge: false,
    };
    if (phase === "receipt") {
      await fs.rmdir(path.join(root, "target/module/blocked"));
      vi.spyOn(services.sessions, "commitFileImport").mockRejectedValueOnce(
        Error("receipt unavailable")
      );
    }
    await expect(
      services.call("repositories.importFiles", input)
    ).rejects.toBeDefined();
    expect(
      await fs.readFile(path.join(root, "target/module/config.json"), "utf8")
    ).toBe("original");
    await expect(fs.stat(path.join(root, "target/new"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await services.sessions.get(document.id))?.index.name).toBe(
      "Local"
    );
    await expect(
      services.call("fileOperator.readSettings", null)
    ).resolves.toHaveProperty("revision");
    if (phase === "publication")
      await fs.rmdir(path.join(root, "target/module/blocked"));
    await expect(
      services.call("repositories.importFiles", input)
    ).resolves.toEqual({
      sessionCount: 0,
      taskCount: 0,
      fileCount: 3,
      mergedCount: 0,
    });
  }
);
it("keeps file-only admission through commit and reconciliation and drains finish and shutdown", async () => {
  const staged = await stageFiles({ "module/config.json": "accepted" });
  const input = {
    operationId: command.operationId,
    files: staged.files,
    merge: false,
  };
  const snapshot = await services.repositoryArchives.export(
    crypto.randomUUID()
  );
  await expect(
    services.call("repositories.importFiles", input)
  ).rejects.toMatchObject({ code: "REPOSITORY_SNAPSHOT_BUSY" });
  await services.repositoryArchives.release(snapshot.id, snapshot.lease);
  const entered = deferred(),
    release = deferred(),
    reconciled = deferred(),
    complete = deferred();
  const commit = services.sessions.commitFileImport.bind(services.sessions);
  vi.spyOn(services.sessions, "commitFileImport").mockImplementationOnce(
    async (...args) => {
      entered.resolve();
      await release.promise;
      return commit(...args);
    }
  );
  const reconcile = services.chatSessions.reconcile.bind(services.chatSessions);
  vi.spyOn(services.chatSessions, "reconcile").mockImplementationOnce(
    async () => {
      reconciled.resolve();
      await complete.promise;
      await reconcile();
    }
  );
  const restoring = services.call("repositories.importFiles", input),
    replay = services.call("repositories.importFiles", input);
  await entered.promise;
  const finishing = services.call("repositories.finishImport", {
    operationId: input.operationId,
  });
  let finished = false;
  void finishing.then(() => {
    finished = true;
  });
  const close = vi.spyOn(services.sessions, "close");
  try {
    for (const [method, payload] of [
      ["sessions.get", { id: document.id }],
      ["fileOperator.readSettings", null],
      ["repositories.import", command],
    ] as const)
      await expect(services.call(method, payload)).rejects.toMatchObject({
        code: "REPOSITORY_RESTORING",
      });
    release.resolve();
    await reconciled.promise;
    expect(finished).toBe(false);
    await expect(
      services.call("fileOperator.readSettings", null)
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
    stopped = services.shutdown();
    expect(close).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    complete.resolve();
  }
  const [receipt, replayed] = await Promise.all([restoring, replay]);
  expect(replayed).toEqual(receipt);
  await finishing;
  await stopped;
  expect(close).toHaveBeenCalledOnce();
});
it.each(["release", "shutdown"])(
  "holds startup and VCP saves behind a snapshot until %s",
  async (finish) => {
    const startup = (await services.startup.read()).tasks[0],
      vcp = await services.vcpSettings.read("connection");
    const snapshot = await services.repositoryArchives.export(
      crypto.randomUUID()
    );
    const settled: string[] = [];
    const saving = [
      services
        .call("startup.setEnabled", {
          id: startup.id,
          operationId: crypto.randomUUID(),
          expectedRevision: startup.revision,
          enabled: true,
        })
        .then((value) => {
          settled.push("startup");
          return value;
        }),
      services
        .call("vcpSettings.save", {
          scope: "connection",
          operationId: crypto.randomUUID(),
          expectedRevision: vcp.revision,
          config: { ...vcp.config, maxHistory: 321 },
        })
        .then((value) => {
          settled.push("vcp");
          return value;
        }),
    ];
    try {
      await new Promise((done) => setImmediate(done));
      expect(settled).toEqual([]);
      expect(
        JSON.parse(
          await fs.readFile(
            path.join(root, "target/backend/startup/tasks.json"),
            "utf8"
          )
        ).tasks[startup.id].enabled
      ).toBe(false);
    } finally {
      if (finish === "release")
        await services.repositoryArchives.release(snapshot.id, snapshot.lease);
      else {
        stopped = services.shutdown();
        await stopped;
      }
      await Promise.all(saving);
    }
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(root, "target/backend/startup/tasks.json"),
          "utf8"
        )
      ).tasks[startup.id].enabled
    ).toBe(true);
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(root, "target/vcp-connector/config.json"),
          "utf8"
        )
      ).maxHistory
    ).toBe(321);
  }
);

async function seedArchivedPlugin() {
  const target = path.join(root, "target");
  const manifest = {
    id: "archive-fixture",
    name: "Archive fixture",
    version: "1",
    type: "javascript",
    host: { appVersion: "*", apiVersion: 3 },
    main: "index.js",
    settingsSchema: {
      version: "1",
      properties: {
        count: {
          id: "count",
          label: "Count",
          component: "ElInputNumber",
          modelPath: "count",
          defaultValue: 1,
        },
      },
    },
  };
  const files = {
    "plugins/archive-fixture/manifest.json": JSON.stringify(manifest),
    "plugins-config/archive-fixture/config.json": JSON.stringify({
      version: "1",
      count: 2,
    }),
    "plugin-manager/plugin-states.json": JSON.stringify({
      enabledStates: { "archive-fixture": false },
    }),
  };
  for (const [relative, content] of Object.entries(files)) {
    const filename = path.join(target, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, content);
  }
  await services.pluginRuntime.refresh();
  return { manifest, files };
}
// Published plugin files must validate as one group before any durable repository receipt.
it.each([
  [
    "plugin-manager/plugin-states.json",
    JSON.stringify({ enabledStates: { "archive-fixture": "enabled" } }),
  ],
  [
    "plugins-config/archive-fixture/config.json",
    JSON.stringify({ count: "private-invalid-number" }),
  ],
  ["plugins-config/offline/config.json", "{broken"],
  [
    "plugins/archive-fixture/manifest.json",
    JSON.stringify({ id: "archive-fixture", type: "unsupported" }),
  ],
])(
  "compensates the entire file group when an imported plugin document is invalid: %s",
  async (relative, body) => {
    const { files } = await seedArchivedPlugin();
    const staged = await stageFiles({
      "module/config.json": "should-rollback",
      [relative]: body,
    });
    const input = { ...command, files: staged.files };
    await expect(
      services.call("repositories.import", input)
    ).rejects.toBeDefined();
    for (const [file, content] of Object.entries(files))
      expect(await fs.readFile(path.join(root, "target", file), "utf8")).toBe(
        content
      );
    await expect(
      fs.stat(path.join(root, "target/module/config.json"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect((await services.sessions.get(document.id))?.index.name).toBe(
      "Local"
    );
    expect(
      (await services.plugins.readSettings("archive-fixture")).values.count
    ).toBe(2);
    expect(services.pluginRuntime.snapshot().entries).toContainEqual(
      expect.objectContaining({ id: "archive-fixture", status: "disabled" })
    );
    const repaired = await stageFiles({
      "module/config.json": "retry",
      [relative]: files[relative as keyof typeof files] ?? "{}",
    });
    await expect(
      services.call("repositories.import", { ...input, files: repaired.files })
    ).resolves.toMatchObject({ sessionCount: 1, fileCount: 2 });
  }
);
it.each([false, true])(
  "repairs corrupt plugin files and reloads the manifest, settings and policy after import (database=%s)",
  async (database) => {
    const { manifest } = await seedArchivedPlugin();
    await fs.writeFile(
      path.join(root, "target/plugins-config/archive-fixture/config.json"),
      "{broken"
    );
    await services.pluginRuntime.refresh();
    const staged = await stageFiles({
      "plugins/archive-fixture/manifest.json": JSON.stringify({
        ...manifest,
        name: "Restored plugin",
        version: "2",
      }),
      "plugins-config/archive-fixture/config.json": JSON.stringify({
        version: "1",
        count: 8,
      }),
      "plugin-manager/plugin-states.json": JSON.stringify({
        enabledStates: { "archive-fixture": false, offline: false },
      }),
    });
    const input = {
      operationId: command.operationId,
      files: staged.files,
      merge: false,
    };
    await expect(
      services.call(
        database ? "repositories.import" : "repositories.importFiles",
        database ? { ...command, ...input } : input
      )
    ).resolves.toMatchObject({ fileCount: 3 });
    expect(
      (await services.plugins.readSettings("archive-fixture")).values.count
    ).toBe(8);
    expect(
      (await services.plugins.readCatalog()).entries[0].manifest.name
    ).toBe("Restored plugin");
    expect((await services.plugins.readStates()).enabledStates.offline).toBe(
      false
    );
    expect(services.pluginRuntime.snapshot().entries).toContainEqual(
      expect.objectContaining({ id: "archive-fixture", status: "disabled" })
    );
    const state = await services.plugins.readSettings("archive-fixture");
    await services.plugins.saveSettings({
      id: state.id,
      operationId: crypto.randomUUID(),
      expectedRevision: state.revision,
      schemaRevision: state.schemaRevision,
      values: { count: 9 },
    });
    expect((await services.plugins.readSettings(state.id)).values.count).toBe(
      9
    );
  }
);

it("validates retained settings against an imported plugin schema before committing the file group", async () => {
  const { manifest, files } = await seedArchivedPlugin();
  const relative = "plugins/archive-fixture/manifest.json";
  const staged = await stageFiles({
    [relative]: JSON.stringify({
      ...manifest,
      settingsSchema: {
        version: "2",
        properties: {
          count: {
            id: "count",
            label: "Count",
            component: "ElInput",
            modelPath: "count",
            defaultValue: "new",
          },
        },
      },
    }),
    "module/config.json": "should-rollback",
  });
  await expect(
    services.call("repositories.importFiles", {
      operationId: command.operationId,
      files: staged.files,
      merge: false,
    })
  ).rejects.toBeDefined();
  expect(await fs.readFile(path.join(root, "target", relative), "utf8")).toBe(
    files[relative]
  );
  expect(
    (await services.plugins.readSettings("archive-fixture")).values.count
  ).toBe(2);
  await expect(
    fs.stat(path.join(root, "target/module/config.json"))
  ).rejects.toMatchObject({ code: "ENOENT" });
});

async function seedArchivedDistillery() {
  const files = {
    "web-distillery/settings.json": JSON.stringify({
      defaultCleanMode: false,
      network: { timeout: 15000 },
    }),
    "web-distillery/recipes.json": JSON.stringify({
      recipes: [
        {
          id: "archive-recipe",
          name: "Captured recipe",
          domain: "example.test",
          extractSelectors: ["article"],
        },
      ],
    }),
    "web-distillery/cookie-profiles.json": JSON.stringify({
      encrypted: false,
      profiles: [
        {
          id: "archive-identity",
          name: "Captured identity",
          domain: "example.test",
          cookies: [
            {
              name: "session",
              value: "fixture-only",
              domain: "example.test",
              path: "/",
            },
          ],
          isActive: true,
          createdAt: "",
          updatedAt: "",
        },
      ],
    }),
  };
  for (const [relative, content] of Object.entries(files)) {
    const filename = path.join(root, "target", relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, content);
  }
  return files;
}
it("holds settings, recipes and delayed identity usage writes through a repository snapshot", async () => {
  const original = await seedArchivedDistillery();
  const settings = await services.distillerySettings.read(),
    recipe = (await services.distilleryRecipes.get("archive-recipe"))!;
  const snapshot = await services.repositoryArchives.export(
    crypto.randomUUID()
  );
  let saved = false;
  const saving = Promise.all([
    services.call("distillerySettings.save", {
      operationId: crypto.randomUUID(),
      expectedRevision: settings.revision,
      config: { ...settings.config, defaultCleanMode: true },
    }),
    services.call("distilleryRecipes.mutate", {
      type: "save",
      operationId: crypto.randomUUID(),
      expectedRevision: recipe.revision,
      recipe: { ...recipe.recipe, name: "Queued recipe" },
    }),
    services.call("distilleryCookies.touch", { id: "archive-identity" }),
  ]).then(() => {
    saved = true;
  });
  try {
    await new Promise((done) => setTimeout(done, 40));
    expect(saved).toBe(false);
    for (const [relative, content] of Object.entries(original))
      expect(
        await fs.readFile(path.join(root, "target", relative), "utf8")
      ).toBe(content);
  } finally {
    await services.repositoryArchives.release(snapshot.id, snapshot.lease);
  }
  await saving;
  expect(
    (await services.distillerySettings.read()).config.defaultCleanMode
  ).toBe(true);
  expect(
    (await services.distilleryRecipes.get("archive-recipe"))?.recipe.name
  ).toBe("Queued recipe");
  expect(
    (await services.distilleryCookies.get("archive-identity"))?.profile
      .lastUsedAt
  ).toEqual(expect.any(String));
});
it.each([
  ["web-distillery/settings.json", '{"network":{"timeout":-1}}'],
  [
    "web-distillery/recipes.json",
    '{"recipes":[{"id":"archive-recipe","name":"","domain":"example.test"}]}',
  ],
  [
    "web-distillery/cookie-profiles.json",
    '{"profiles":[{"id":"archive-identity","name":"Invalid","domain":"example.test","cookies":[{"name":"session","value":42}]}]}',
  ],
])(
  "compensates the whole repository file group before a receipt when a webpage document is invalid: %s",
  async (relative, content) => {
    const files = await seedArchivedDistillery();
    const staged = await stageFiles({
      [relative]: content,
      "module/config.json": "should-rollback",
    });
    await expect(
      services.call("repositories.import", { ...command, files: staged.files })
    ).rejects.toBeDefined();
    for (const [file, body] of Object.entries(files))
      expect(await fs.readFile(path.join(root, "target", file), "utf8")).toBe(
        body
      );
    await expect(
      fs.stat(path.join(root, "target/module/config.json"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect((await services.sessions.get(document.id))?.index.name).toBe(
      "Local"
    );
    const repaired = await stageFiles({
      [relative]: files[relative as keyof typeof files],
      "module/config.json": "retry",
    });
    await expect(
      services.call("repositories.import", {
        ...command,
        files: repaired.files,
      })
    ).resolves.toMatchObject({ sessionCount: 1, fileCount: 2 });
  }
);
it.each([false, true])(
  "repairs corrupt webpage documents and uses restored revisions for the next edit (database=%s)",
  async (database) => {
    const files = await seedArchivedDistillery();
    for (const relative of Object.keys(files))
      await fs.writeFile(path.join(root, "target", relative), "{corrupt");
    const incoming = {
      "web-distillery/settings.json": '{"defaultCleanMode":true}',
      "web-distillery/recipes.json":
        '{"recipes":[{"id":"archive-recipe","name":"Restored recipe","domain":"example.test"}]}',
      "web-distillery/cookie-profiles.json": files[
        "web-distillery/cookie-profiles.json"
      ].replace("Captured identity", "Restored identity"),
    };
    const staged = await stageFiles(incoming),
      input = {
        operationId: command.operationId,
        files: staged.files,
        merge: false,
      };
    await expect(
      services.call(
        database ? "repositories.import" : "repositories.importFiles",
        database ? { ...command, ...input } : input
      )
    ).resolves.toMatchObject({ fileCount: 3 });
    expect(
      (await services.distillerySettings.read()).config.defaultCleanMode
    ).toBe(true);
    expect(
      (await services.distilleryRecipes.get("archive-recipe"))?.recipe.name
    ).toBe("Restored recipe");
    expect(
      (await services.distilleryCookies.get("archive-identity"))?.profile.name
    ).toBe("Restored identity");
    const recipe = (await services.distilleryRecipes.get("archive-recipe"))!;
    const update = {
      type: "save",
      operationId: crypto.randomUUID(),
      expectedRevision: recipe.revision,
      recipe: { ...recipe.recipe, name: "Edited after restore" },
    };
    await services.distilleryRecipes.mutate(update);
    await services.distilleryCookies.touch("archive-identity");
    expect(
      (await services.distilleryRecipes.get("archive-recipe"))?.recipe.name
    ).toBe("Edited after restore");
    await expect(
      services.distilleryRecipes.mutate(update)
    ).resolves.toHaveProperty("revision");
  }
);

it("exposes storage usage and protects compaction from active public writes, restoring admission after failure", async () => {
  const usage = (await services.call(
    "repositories.readStorage",
    null
  )) as import("../../shared/runtime/repository-storage").RepositoryStorageEntry[];
  expect(usage.map((item) => item.key).sort()).toEqual([
    "canvasFiles",
    "canvasProjects",
    "canvasRuntime",
    "sessions",
    "tools",
  ]);
  await expect(
    services.call("repositories.compactStorage", { key: "../database" })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(
    services.call("repositories.readStorage", {})
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  const entered = deferred(),
    release = deferred();
  const input = await saveCommand(),
    save = services.fileSettings.save.bind(services.fileSettings);
  vi.spyOn(services.fileSettings, "save").mockImplementationOnce(
    async (value) => {
      entered.resolve();
      await release.promise;
      return save(value);
    }
  );
  const saving = services.call("fileOperator.saveSettings", input);
  await entered.promise;
  try {
    await expect(
      services.call("repositories.compactStorage", { key: "sessions" })
    ).rejects.toMatchObject({ code: "REPOSITORY_REQUESTS_ACTIVE" });
  } finally {
    release.resolve();
    await saving;
  }
  vi.spyOn(services.sessions, "storageUsage").mockRejectedValueOnce(
    Object.assign(Error("database maintenance failed"), {
      code: "REPOSITORY_STORAGE_FAILED",
    })
  );
  await expect(
    services.call("repositories.compactStorage", { key: "sessions" })
  ).rejects.toMatchObject({ code: "REPOSITORY_STORAGE_FAILED" });
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
  await expect(
    services.call("repositories.compactStorage", { key: "sessions" })
  ).resolves.toMatchObject({
    key: "sessions",
    completedAt: expect.any(Number),
  });
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toHaveProperty("revision");
});
