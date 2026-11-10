// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import {
  QUICK_ACTION_TRANSFER_TOOL,
  QUICK_ACTION_IMPORT_MAX_BYTES,
} from "../../shared/runtime/quick-action-transfers";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { QuickActionSet } from "../../shared/quick-actions/types";
import { ReplacementOperation } from "../file-operator/transfer-journal";
let home: string,
  root: string,
  external: string,
  runtime: BackgroundRuntimeServices;
const fixture = (id = "one", name = id): QuickActionSet => ({
  id,
  name,
  isEnabled: true,
  updatedAt: "2026-11-11T00:00:00Z",
  actions: [
    { id: "action", label: "操作", content: "{{input}}", autoSend: false },
  ],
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
  client().submit({
    operationId,
    toolId: QUICK_ACTION_TRANSFER_TOOL,
    method,
    args,
  });
const run = async (method: string, args: ToolArguments) =>
  client().waitForTask((await submit(method, args)).id);
const save = async (set: QuickActionSet) => {
  await runtime.backend!.quickActions.mutate({
    operationId: crypto.randomUUID(),
    upserts: [{ expectedRevision: set.repositoryRevision ?? null, set }],
    deletes: [],
  });
  return (await runtime.backend!.quickActions.read()).sets.find(
    (s) => s.id === set.id
  )!;
};
const selection = (
  sets: QuickActionSet[],
  format = "zip",
  destination = path.join(external, "result." + format)
) => ({
  sets: sets.map((s) => ({
    id: s.id,
    expectedRevision: s.repositoryRevision!,
  })),
  format,
  destination,
});
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-quick-action-transfers-"))
  );
  root = path.join(home, "app");
  external = path.join(home, "external");
  await fs.mkdir(root);
  await fs.mkdir(external);
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (
    path.dirname(home) !== os.tmpdir() ||
    !path.basename(home).startsWith("aio-quick-action-transfers-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
// These exercise interchange, saved-version authority, durable receipts and publication safety through public tasks.
it("imports native opaque configuration and replays the same accepted operation after restart", async () => {
  const source = {
    ...fixture("untrusted-id"),
    repositoryRevision: crypto.randomUUID(),
    future: { keep: true },
  };
  const args = {
      text: "\uFEFF" + JSON.stringify(source),
      filename: "native.json",
    },
    operation = crypto.randomUUID();
  const accepted = await submit("import", args, operation),
    done = await client().waitForTask(accepted.id);
  expect(done.status).toBe("completed");
  const id = (done.result as { id: string }).id;
  const imported = (await runtime.backend!.quickActions.read()).sets.find(
    (s) => s.id === id
  )!;
  expect(imported).toMatchObject({
    name: source.name,
    actions: source.actions,
    future: { keep: true },
  });
  expect(imported.id).not.toBe(source.id);
  expect(imported.repositoryRevision).not.toBe(source.repositoryRevision);
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const replay = await submit("import", args, operation);
  expect(replay.id).toBe(accepted.id);
  expect((await client().waitForTask(replay.id)).result).toEqual(done.result);
  expect(
    (await runtime.backend!.quickActions.read()).sets.filter((s) => s.id === id)
  ).toHaveLength(1);
});
it("converts Tavern replies and rejects invalid or oversized imports without changing saved groups", async () => {
  const task = await run("import", {
    filename: "replies.json",
    text: JSON.stringify({
      qrList: [
        {
          label: "一",
          message: "hello",
          title: "说明",
          preventAutoExecute: true,
        },
        { title: "二", message: "world" },
      ],
    }),
  });
  expect(task.status).toBe("completed");
  const id = (task.result as { id: string }).id,
    set = (await runtime.backend!.quickActions.read()).sets.find(
      (s) => s.id === id
    )!;
  expect(set.name).toBe("replies");
  expect(set.actions).toMatchObject([
    { label: "一", content: "hello", autoSend: false, description: "说明" },
    { label: "二", content: "world", autoSend: true },
  ]);
  expect(new Set(set.actions.map((a) => a.id)).size).toBe(2);
  const before = await runtime.backend!.quickActions.read();
  for (const text of [
    "{broken",
    JSON.stringify({
      ...fixture(),
      actions: [{ id: "a", label: "bad", content: 12, autoSend: false }],
    }),
    " ".repeat(QUICK_ACTION_IMPORT_MAX_BYTES + 1),
  ])
    expect(
      (await run("import", { filename: "invalid.json", text })).status
    ).toBe("failed");
  expect(await runtime.backend!.quickActions.read()).toEqual(before);
});
it("reads path imports through saved file policy and preserves the selected source", async () => {
  const file = path.join(external, "source.json"),
    body = JSON.stringify(fixture());
  await fs.writeFile(file, body);
  const before = await runtime.backend!.quickActions.read();
  expect((await run("import", { path: file })).status).toBe("failed");
  expect(await runtime.backend!.quickActions.read()).toEqual(before);
  const settings = await runtime.backend!.fileSettings.read();
  await runtime.backend!.fileSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: settings.revision,
    config: {
      ...settings.config,
      allowedDirectories: [external],
      blackListRules: [],
    },
  });
  expect((await run("import", { path: file })).status).toBe("completed");
  expect(await fs.readFile(file, "utf8")).toBe(body);
});
it("exports portable saved JSON and rejects stale groups or an application-private destination", async () => {
  const source = await save({
      ...fixture(),
      future: { keep: "value" },
    } as QuickActionSet),
    destination = path.join(external, "one.json");
  await fs.writeFile(destination, "old");
  const task = await run("export", selection([source], "json", destination));
  expect(task).toMatchObject({
    status: "completed",
    result: { count: 1, path: destination },
  });
  const exported = JSON.parse(await fs.readFile(destination, "utf8"));
  const { repositoryRevision: _revision, ...expected } = source;
  expect(exported).toEqual(expected);
  await save({ ...source, name: "new" });
  expect(
    (await run("export", selection([source], "json", destination))).error?.code
  ).toBe("QUICK_ACTION_CONFLICT");
  expect(JSON.parse(await fs.readFile(destination, "utf8"))).toEqual(expected);
  const current = (await runtime.backend!.quickActions.read()).sets.find(
    (s) => s.id === source.id
  )!;
  expect(
    (
      await run(
        "export",
        selection([current], "json", path.join(root, "private.json"))
      )
    ).status
  ).toBe("failed");
});
it("keeps all selected groups in flat case-insensitive collision-safe ZIP members", async () => {
  const names = ["Same", "same", "CON", "../escape", "e\u0301", "é"],
    sets = [];
  for (const [i, name] of names.entries())
    sets.push(await save(fixture("set-" + i, name)));
  const task = await run("export", selection(sets));
  expect(task.status).toBe("completed");
  const zip = await JSZip.loadAsync(
      await fs.readFile(path.join(external, "result.zip"))
    ),
    members = Object.keys(zip.files);
  expect(members).toHaveLength(sets.length);
  expect(new Set(members.map((n) => n.toLowerCase())).size).toBe(sets.length);
  expect(
    members.every(
      (n) => !n.includes("/") && !n.includes("\\") && n.endsWith(".json")
    )
  ).toBe(true);
  const documents = await Promise.all(
    members.map(async (name) =>
      JSON.parse(await zip.file(name)!.async("string"))
    )
  );
  expect(new Set(documents.map((s) => s.id))).toEqual(
    new Set(sets.map((s) => s.id))
  );
});
it("retains a target edited while the export is being prepared", async () => {
  const set = await save(fixture()),
    destination = path.join(external, "one.json");
  await fs.writeFile(destination, "before");
  const read = runtime.backend!.quickActions.read.bind(
    runtime.backend!.quickActions
  );
  vi.spyOn(runtime.backend!.quickActions, "read").mockImplementationOnce(
    async () => {
      const state = await read();
      await fs.writeFile(destination, "external edit");
      return state;
    }
  );
  expect(
    (await run("export", selection([set], "json", destination))).status
  ).toBe("failed");
  expect(await fs.readFile(destination, "utf8")).toBe("external edit");
});
it("drains cancellation during packing before publication and retains an existing target", async () => {
  const set = await save(fixture()),
    destination = path.join(external, "result.zip");
  await fs.writeFile(destination, "before");
  let release!: () => void, entered!: () => void;
  const ready = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (release = r));
  vi.spyOn(JSZip.prototype, "generateAsync").mockImplementationOnce(
    (async () => {
      entered();
      await gate;
      return new Uint8Array([1, 2, 3]);
    }) as JSZip["generateAsync"]
  );
  const accepted = await submit("export", selection([set]));
  await ready;
  await client().cancel(accepted.id);
  release();
  await client().cancelAndDrain(accepted.id);
  expect((await client().waitForTask(accepted.id)).status).toBe("cancelled");
  expect(await fs.readFile(destination, "utf8")).toBe("before");
});
it("reattaches a retained export journal after restart and allows explicit recovery review", async () => {
  const set = await save(fixture()),
    destination = path.join(external, "one.json");
  await fs.writeFile(destination, "before");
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
  const task = await run("export", selection([set], "json", destination));
  expect(task.error?.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  expect(
    (await runtime.backend!.tools.read(task.id)).fileRecoveryVersion
  ).toBeTruthy();
  spy.mockRestore();
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const recovered = await client().read(task.id);
  expect(recovered.fileRecoveryVersion).toBeTruthy();
  await client().resolveFileRecovery(task.id, recovered.fileRecoveryVersion!);
  expect(await fs.readFile(retained, "utf8")).toBe("external staged edit");
  expect(await fs.readFile(destination, "utf8")).toBe("before");
});

it("keeps the saved import outcome when cancellation arrives during repository commit", async () => {
  const mutate = runtime.backend!.quickActions.mutate.bind(
    runtime.backend!.quickActions
  );
  vi.spyOn(runtime.backend!.quickActions, "mutate").mockImplementationOnce(
    async (command) => {
      const receipt = await mutate(command);
      await runtime.backend!.tools.cancel(command.operationId);
      return receipt;
    }
  );
  const task = await run("import", {
    filename: "saved.json",
    text: JSON.stringify(fixture()),
  });
  expect(task).toMatchObject({
    status: "cancelled",
    error: { code: "QUICK_ACTION_IMPORT_SAVED" },
    result: { id: expect.any(String) },
  });
  expect(
    (await runtime.backend!.quickActions.read()).sets.some(
      (set) => set.id === (task.result as { id: string }).id
    )
  ).toBe(true);
});
