// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { SessionDocument } from "../../shared/runtime/sessions";
import {
  exportSessionAsBackupJson,
  parseImportFile,
} from "../../shared/chat/session-backup";
import { ReplacementOperation } from "../file-operator/transfer-journal";
let home: string,
  root: string,
  external: string,
  runtime: BackgroundRuntimeServices;
const fixture = (id = "one", name = id): SessionDocument => ({
  id,
  name,
  createdAt: "2026-11-11",
  updatedAt: "2026-11-11",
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
      content: "",
      role: "system",
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      content: "  {{input}}\n\n",
      role: "user",
      status: "complete",
      virtualAttachments: [
        { id: "text", kind: "text", title: "原文", text: "原始附件正文" },
      ],
    },
  },
});
const client = () =>
  createBackendToolsClient({
    call: async (method, payload) => {
      const response = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!response.ok)
        throw Object.assign(Error(response.error?.message), response.error);
      return response.result as never;
    },
  });
const submit = (
  method: string,
  args: ToolArguments,
  operationId = crypto.randomUUID()
) =>
  client().submit({ operationId, toolId: "session-transfers", method, args });
const run = async (method: string, args: ToolArguments) =>
  client().waitForTask((await submit(method, args)).id);
const save = async (document: SessionDocument) => {
  const current = await runtime.backend!.sessions.get(document.id);
  return runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: current?.index.repositoryRevision ?? null,
    session: document,
  });
};
const input = async (document: unknown, name = "input.json") => {
  const file = path.join(external, name);
  await fs.writeFile(file, JSON.stringify(document));
  return file;
};
const selection = async (
  ids: string[],
  destination = path.join(external, "export.zip")
) => ({
  sessions: await Promise.all(
    ids.map(async (id) => ({
      id,
      expectedRevision: (await runtime.backend!.sessions.get(id))!.index
        .repositoryRevision!,
    }))
  ),
  destination,
});
const importArgs = (
  file: string,
  strategy = "keep",
  existing: unknown[] = []
) => ({ path: file, strategy, existing }) as ToolArguments;
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-session-transfers-"))
  );
  root = path.join(home, "app");
  external = path.join(home, "external");
  await fs.mkdir(root);
  await fs.mkdir(external);
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const settings = await runtime.backend!.fileSettings.read();
  await runtime.backend!.fileSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: settings.revision,
    config: {
      ...settings.config,
      allowedDirectories: [external],
      blackListRules: [],
      maxFileSize: 64 * 1024 * 1024,
    },
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (
    path.dirname(home) !== os.tmpdir() ||
    !path.basename(home).startsWith("aio-session-transfers-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
// Public task contracts: portable content, saved-version ownership, atomic imports and retained outcomes.
it("imports a complete JSON backup, preserves content and replays its task after restart without rereading a changed source", async () => {
  const source = fixture();
  const file = await input({
    format: "aiohub-chat-session",
    version: "1.0.0",
    session: {
      index: { ...source, repositoryRevision: 999 },
      detail: { ...source, future: { keep: true } },
    },
  });
  const args = importArgs(file),
    operation = crypto.randomUUID();
  const accepted = await submit("import", args, operation),
    done = await client().waitForTask(accepted.id);
  expect(done).toMatchObject({
    status: "completed",
    result: { ids: ["one"], importedCount: 1 },
  });
  const saved = await runtime.backend!.sessions.get("one");
  expect(saved!.detail.nodes.user).toEqual(source.nodes.user);
  expect(saved!.detail).toMatchObject({ future: { keep: true } });
  expect(saved!.index.repositoryRevision).toBe(1);
  await fs.writeFile(file, "source changed after acceptance");
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  expect((await submit("import", args, operation)).id).toBe(accepted.id);
  expect((await client().waitForTask(accepted.id)).result).toEqual(done.result);
  expect(await fs.readFile(file, "utf8")).toBe(
    "source changed after acceptance"
  );
});
it("resolves keep, skip and explicit overwrite against local saved revisions", async () => {
  await save(fixture("one", "local"));
  const file = await input({
    ...fixture("one", "foreign"),
    repositoryRevision: 999,
  });
  const kept = await run("import", importArgs(file));
  expect(kept).toMatchObject({
    status: "completed",
    result: { importedCount: 1, renamedCount: 1 },
  });
  const copy = (kept.result as { ids: string[] }).ids[0];
  expect(copy).not.toBe("one");
  expect((await runtime.backend!.sessions.get(copy))!.index.name).toBe(
    "foreign (导入副本)"
  );
  expect(await run("import", importArgs(file, "skip"))).toMatchObject({
    status: "completed",
    result: { importedCount: 0, skippedCount: 1 },
  });
  expect(
    await run(
      "import",
      importArgs(file, "overwrite", [{ id: "one", expectedRevision: 1 }])
    )
  ).toMatchObject({
    status: "completed",
    result: { importedCount: 1, overwrittenCount: 1 },
  });
  expect((await runtime.backend!.sessions.get("one"))!.index).toMatchObject({
    name: "foreign",
    repositoryRevision: 2,
  });
});
it("rolls back every member when a later imported overwrite is stale, and rejects invalid tree members before saving", async () => {
  await save(fixture("one", "local"));
  await save(fixture("one", "updated"));
  const zip = new JSZip();
  zip.file("sessions/new.json", JSON.stringify(fixture("new")));
  zip.file("sessions/one.json", JSON.stringify(fixture()));
  const file = path.join(external, "batch.zip");
  await fs.writeFile(file, await zip.generateAsync({ type: "uint8array" }));
  const before = await runtime.backend!.sessions.list();
  const stale = await run(
    "import",
    importArgs(file, "overwrite", [{ id: "one", expectedRevision: 1 }])
  );
  expect(stale.error?.code).toBe("SESSION_REVISION_CONFLICT");
  expect(await runtime.backend!.sessions.list()).toEqual(before);
  expect(await runtime.backend!.sessions.get("new")).toBeNull();
  const broken = fixture("bad");
  broken.nodes.root.childrenIds = ["missing"];
  zip.file("sessions/bad.json", JSON.stringify(broken));
  await fs.writeFile(file, await zip.generateAsync({ type: "uint8array" }));
  expect((await run("import", importArgs(file))).status).toBe("failed");
  expect(await runtime.backend!.sessions.list()).toEqual(before);
});
it("reads native sources with the saved policy and enforces streaming expansion budgets", async () => {
  const file = await input(fixture());
  const settings = await runtime.backend!.fileSettings.read();
  await runtime.backend!.fileSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: settings.revision,
    config: { ...settings.config, allowedDirectories: [root] },
  });
  expect((await run("import", importArgs(file))).status).toBe("failed");
  expect(await runtime.backend!.sessions.get("one")).toBeNull();
  expect(JSON.parse(await fs.readFile(file, "utf8")).id).toBe("one");
  const zip = new JSZip();
  zip.file(
    "sessions/one.json",
    JSON.stringify({ ...fixture(), padding: "x".repeat(10000) })
  );
  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
  });
  expect(bytes.length).toBeLessThan(1024);
  await expect(parseImportFile(bytes, { maxBytes: 1024 })).rejects.toThrow(
    "展开后"
  );
});
it("exports only saved, versioned content and leaves the old output intact for stale selections and concurrent edits", async () => {
  await save(fixture());
  const args = await selection(["one"]);
  await fs.writeFile(args.destination, "old");
  const exported = await run("export", args);
  expect(exported).toMatchObject({
    status: "completed",
    result: { count: 1, path: args.destination },
  });
  const parsed = await parseImportFile(
    new Uint8Array(await fs.readFile(args.destination))
  );
  expect(parsed.sessions[0].detail.nodes.user.content).toBe(
    fixture().nodes.user.content
  );
  expect(parsed.sessions[0].index.repositoryRevision).toBeUndefined();
  await save(fixture("one", "updated"));
  const before = await fs.readFile(args.destination);
  expect((await run("export", args)).error?.code).toBe(
    "SESSION_REVISION_CONFLICT"
  );
  expect(await fs.readFile(args.destination)).toEqual(before);
  const read = runtime.backend!.sessions.exportSessions.bind(
    runtime.backend!.sessions
  );
  vi.spyOn(runtime.backend!.sessions, "exportSessions").mockImplementationOnce(
    async (refs) => {
      const saved = await read(refs);
      await fs.writeFile(args.destination, "external edit");
      return saved;
    }
  );
  expect((await run("export", await selection(["one"]))).status).toBe("failed");
  expect(await fs.readFile(args.destination, "utf8")).toBe("external edit");
});
it("drains cancellation while packing and retains an already committed import outcome", async () => {
  await save(fixture());
  const args = await selection(["one"]);
  await fs.writeFile(args.destination, "old");
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (release = r));
  vi.spyOn(JSZip.prototype, "generateAsync").mockImplementationOnce(
    (async () => {
      entered();
      await gate;
      return new Uint8Array([1]);
    }) as JSZip["generateAsync"]
  );
  const accepted = await submit("export", args);
  await ready;
  await client().cancel(accepted.id);
  release();
  await client().cancelAndDrain(accepted.id);
  expect((await client().waitForTask(accepted.id)).status).toBe("cancelled");
  expect(await fs.readFile(args.destination, "utf8")).toBe("old");
  const commit = runtime.backend!.sessions.importBatch.bind(
    runtime.backend!.sessions
  );
  vi.spyOn(runtime.backend!.sessions, "importBatch").mockImplementationOnce(
    async (command) => {
      const receipt = await commit(command);
      await runtime.backend!.tools.cancel(command.operationId);
      return receipt;
    }
  );
  const saved = await run("import", importArgs(await input(fixture("saved"))));
  expect(saved).toMatchObject({
    status: "cancelled",
    error: { code: "SESSION_IMPORT_SAVED" },
    result: { ids: ["saved"], importedCount: 1 },
  });
  expect(await runtime.backend!.sessions.get("saved")).toBeTruthy();
});
it("reconnects retained export publication journals after restart and preserves edited recovery members", async () => {
  await save(fixture());
  const args = await selection(["one"]);
  await fs.writeFile(args.destination, "old");
  let retained = "";
  const phase = ReplacementOperation.prototype.phase;
  const spy = vi
    .spyOn(ReplacementOperation.prototype, "phase")
    .mockImplementation(function (this: ReplacementOperation, value) {
      phase.call(this, value);
      if (value === "publishing" && !retained) {
        retained = this.record.stage;
        writeFileSync(retained, "external staged edit");
      }
    });
  const done = await run("export", args);
  expect(done.error?.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  spy.mockRestore();
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const recovered = await client().read(done.id);
  expect(recovered.fileRecoveryVersion).toBeTruthy();
  await client().resolveFileRecovery(done.id, recovered.fileRecoveryVersion!);
  expect(await fs.readFile(retained, "utf8")).toBe("external staged edit");
  expect(await fs.readFile(args.destination, "utf8")).toBe("old");
});
it("preflights selected output paths and applies complete JSON history through the ordinary session importer", async () => {
  await save(fixture());
  expect(
    (
      await run(
        "export",
        await selection(["one"], path.join(root, "private.zip"))
      )
    ).status
  ).toBe("failed");
  const document = fixture("history");
  document.history = [
    {
      actionTag: "INITIAL_STATE",
      timestamp: 1,
      context: { targetNodeId: "user" },
      isSnapshot: true,
      snapshot: structuredClone(document.nodes),
    },
  ];
  document.historyIndex = 0;
  const backup = exportSessionAsBackupJson({
    index: document,
    detail: document,
  });
  const file = path.join(external, "history.json");
  await fs.writeFile(file, "\uFEFF" + backup);
  expect(await run("import", importArgs(file))).toMatchObject({
    status: "completed",
    result: { ids: ["history"] },
  });
  const restored = await runtime.backend!.sessions.get("history");
  expect(restored!.detail.history).toEqual(document.history);
  expect(restored!.detail.historyIndex).toBe(0);
  await save(fixture("History"));
  const exported = await run("export", await selection(["history", "History"]));
  expect(exported.status).toBe("completed");
  const archive = await JSZip.loadAsync(
    await fs.readFile(path.join(external, "export.zip"))
  );
  const names = Object.keys(archive.files).filter(
    (name) => name.startsWith("sessions/") && !archive.files[name].dir
  );
  expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(2);
  const parsed = await parseImportFile(
    new Uint8Array(await fs.readFile(path.join(external, "export.zip")))
  );
  expect(
    parsed.sessions.find((session) => session.index.id === "history")!.detail
      .history
  ).toEqual(document.history);
});
