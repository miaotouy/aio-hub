// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../services";
import { SessionRepository } from "../chat/repository";
import { deferred } from "../tools/__tests__/fixture";
import type { SessionDocument } from "../../shared/runtime/sessions";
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
