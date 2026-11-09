// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BackendServices } from "../services";
import { SessionRepository } from "../chat/repository";
import { deferred } from "../tools/__tests__/fixture";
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
      content: "Saved",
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
  services = new BackendServices(path.join(root, "target"));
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
it("rejects restore promptly while an accepted configuration save is in flight and allows retry afterward", async () => {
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
    await expect(
      services.call("repositories.import", command)
    ).rejects.toMatchObject({ code: "REPOSITORY_REQUESTS_ACTIVE" });
    expect((await services.sessions.get(document.id))?.index.name).toBe(
      "Local"
    );
  } finally {
    release.resolve();
    await saving;
  }
  await expect(
    services.call("repositories.import", command)
  ).resolves.toMatchObject({ sessionCount: 1 });
  expect((await services.sessions.get(document.id))?.index.name).toBe("Source");
  await expect(
    services.call("fileOperator.readSettings", null)
  ).resolves.toMatchObject({ config: { maxFileSize: 2048 } });
});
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

it.each([false, true])(
  "recovers ordinary files before real backend admission after process death (databaseCommitted=%s)",
  async (databaseCommitted) => {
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
        "const original=SessionRepository.prototype.importRepository;",
        'SessionRepository.prototype.importRepository=async function(...args){if(committed)await original.apply(this,args);writeFileSync(root+"/crash-point",String(committed));process.kill(process.pid,"SIGKILL");};',
        'const backend=new BackendServices(root);await backend.initialize();await backend.call("repositories.import",' +
          JSON.stringify({ ...command, files: staged.files }) +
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
    const old = new Date(Date.now() - 60000);
    await fs.utimes(
      path.join(root, "target/backend/repository-restores.lock"),
      old,
      old
    );
    services = new BackendServices(path.join(root, "target"));
    stopped = undefined;
    // Public calls themselves wait for physical startup compensation.
    const restored = (await services.call("sessions.get", {
      id: document.id,
    })) as { index: { name: string } };
    expect(restored.index.name).toBe(databaseCommitted ? "Source" : "Local");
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
        ";const backend=new BackendServices(root);",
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
