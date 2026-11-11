// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  SESSION_EXPORT_TOOL,
  type SessionPreviewCommand,
  type SessionPreviewResult,
} from "../../shared/runtime/session-exports";
import { parseImportFile } from "../../shared/chat/session-backup";
import { filterSessionExportRoles } from "../../tools/llm-chat/utils/exportRoles";
import { renderSessionMarkdownTree } from "../../shared/chat/session-reading";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { ReplacementOperation } from "../file-operator/transfer-journal";
let home: string,
  root: string,
  external: string,
  runtime: BackgroundRuntimeServices;
const document = (): SessionDocument => ({
  id: "session",
  name: "原会话",
  messageCount: 2,
  createdAt: "2026-11-11T00:00:00Z",
  updatedAt: "2026-11-11T00:00:00Z",
  rootNodeId: "root",
  activeLeafId: "assistant",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: ["user"],
      role: "system",
      content: "",
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: ["assistant"],
      role: "user",
      status: "complete",
      content: "真实用户正文",
      metadata: {
        origin: {
          kind: "agent",
          channel: "sub_agent",
          actorId: "dispatcher",
          actorDisplayName: "调度者",
        },
      },
    },
    assistant: {
      id: "assistant",
      parentId: "user",
      childrenIds: [],
      role: "assistant",
      status: "complete",
      content: "真实助手正文",
      attachments: [
        {
          id: "asset",
          name: "附件名称.txt",
          type: "document",
          mimeType: "text/plain",
        } as never,
      ],
      metadata: {
        profileId: "profile",
        modelId: "model",
        usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
      },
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
const saveDocument = async (doc: SessionDocument) =>
  runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision:
      (await runtime.backend!.sessions.get(doc.id))?.index.repositoryRevision ??
      null,
    session: doc,
  });
const options = async (
  format: SessionPreviewCommand["format"] = "markdown"
): Promise<SessionPreviewCommand> => ({
  session: {
    id: "session",
    expectedRevision: (await runtime.backend!.sessions.get("session"))!.index
      .repositoryRevision!,
  },
  format,
  options: {},
  exportedAt: "2026-11-11T00:00:00.000Z",
  timezone: "Asia/Shanghai",
});
const preview = (input: SessionPreviewCommand) =>
  client().query<SessionPreviewResult>(
    SESSION_EXPORT_TOOL,
    "preview",
    input as unknown as ToolArguments
  );
const submit = (args: object, operationId = crypto.randomUUID()) =>
  client().submit({
    operationId,
    toolId: SESSION_EXPORT_TOOL,
    method: "save",
    args: args as ToolArguments,
  });
const run = async (args: object) =>
  client().waitForTask((await submit(args)).id);
const saveArgs = async (
  input = undefined as SessionPreviewCommand | undefined
) => {
  const command = input ?? (await options());
  return {
    ...command,
    destination: path.join(external, "export.md"),
    expectedDigest: (await preview(command)).digest,
  };
};
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-session-exports-"))
  );
  root = path.join(home, "app");
  external = path.join(home, "external");
  await fs.mkdir(root);
  await fs.mkdir(external);
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  await saveDocument(document());
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (
    path.dirname(home) !== os.tmpdir() ||
    !path.basename(home).startsWith("aio-session-exports-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
// Protects saved-version exports, portable fidelity, exact preview publication and lifecycle ownership through public RPCs.
it("renders all four formats from saved state, preserves full backup history and filters reading roles without editing the source", async () => {
  const original = document();
  original.nodes.user.virtualAttachments = [
    { id: "text", kind: "text", title: "虚拟正文", text: "保留虚拟附件" },
  ];
  original.history = [
    {
      actionTag: "INITIAL_STATE",
      timestamp: 1,
      context: { targetNodeId: "root" },
      isSnapshot: true,
      snapshot: structuredClone(original.nodes),
    },
  ];
  original.historyIndex = 0;
  await runtime.backend!.sessions.importSession({
    operationId: crypto.randomUUID(),
    expectedRevision: (await options()).session.expectedRevision,
    session: original,
  });
  const input = { ...(await options()), activeLeafId: "user" };
  const md = await preview(input);
  expect(md.content).toContain("导出时间：2026-11-11 08:00:00");
  expect(md.content).toContain("调度者");
  expect(md.content).toContain("保留虚拟附件");
  expect(md.content).toContain("附件名称.txt");
  const filtered = await preview({
    ...input,
    options: { roles: ["assistant"] },
  });
  expect(filtered.content).toContain("真实助手正文");
  expect(filtered.content).not.toContain("真实用户正文");
  const raw = JSON.parse(
    (
      await preview({
        ...input,
        format: "raw",
        options: { roles: ["assistant"] },
      })
    ).content
  );
  expect(Object.keys(raw.detail.nodes)).toEqual(["root", "assistant"]);
  expect(raw.detail.nodes.assistant.parentId).toBe("root");
  expect(raw.index.repositoryRevision).toBeUndefined();
  const json = JSON.parse(
    (await preview({ ...input, format: "json" })).content
  );
  expect(json.exportTime).toBe(input.exportedAt);
  expect(json.totalNodes).toBe(2);
  const backup = await preview({
    ...input,
    format: "backup",
    options: { roles: [] },
  });
  const parsed = await parseImportFile(
    new TextEncoder().encode(backup.content)
  );
  expect(parsed.sessions[0].detail.history).toEqual(original.history);
  expect(JSON.parse(backup.content).exportedAt).toBe(input.exportedAt);
  expect(parsed.sessions[0].detail.activeLeafId).toBe("user");
  expect(
    (await runtime.backend!.sessions.get("session"))!.detail.nodes
  ).toEqual(original.nodes);
});
it("publishes byte-identical preview content and reuses the accepted operation after restart without touching an externally edited target", async () => {
  const input = await options(),
    shown = await preview(input),
    args = {
      ...input,
      expectedDigest: shown.digest,
      destination: path.join(external, "saved.md"),
    },
    operationId = crypto.randomUUID();
  const accepted = await submit(args, operationId),
    done = await client().waitForTask(accepted.id);
  expect(done.status).toBe("completed");
  expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
  expect(done.requestSummary).toBeNull();
  await fs.writeFile(args.destination, "external change");
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  await saveDocument({ ...document(), name: "changed" });
  expect((await submit(args, operationId)).id).toBe(accepted.id);
  expect((await client().waitForTask(accepted.id)).result).toEqual(done.result);
  expect(await fs.readFile(args.destination, "utf8")).toBe("external change");
});
it("rejects stale selections, changed preview digests and changed model display information while preserving old output", async () => {
  const args = await saveArgs();
  await fs.writeFile(args.destination, "old");
  expect(
    (await run({ ...args, expectedDigest: "0".repeat(64) })).error?.code
  ).toBe("SESSION_EXPORT_PREVIEW_CHANGED");
  const loaded = await runtime.configuration!.load();
  vi.spyOn(runtime.configuration!, "load").mockResolvedValue({
    ...loaded,
    profiles: [
      {
        id: "profile",
        name: "新渠道",
        models: [{ id: "model", name: "新模型" }],
      } as never,
    ],
  });
  expect((await run(args)).error?.code).toBe("SESSION_EXPORT_PREVIEW_CHANGED");
  vi.restoreAllMocks();
  await saveDocument({ ...document(), name: "updated" });
  expect((await run(args)).error?.code).toBe("SESSION_REVISION_CONFLICT");
  expect(await fs.readFile(args.destination, "utf8")).toBe("old");
});
it("protects concurrently changed targets and drains a cancelled accepted render before completing cancellation", async () => {
  const args = await saveArgs();
  await fs.writeFile(args.destination, "old");
  const loaded = await runtime.configuration!.load();
  vi.spyOn(runtime.configuration!, "load").mockImplementationOnce(async () => {
    await fs.writeFile(args.destination, "external change");
    return loaded;
  });
  expect((await run(args)).status).toBe("failed");
  expect(await fs.readFile(args.destination, "utf8")).toBe("external change");
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((r) => (entered = r)),
    gate = new Promise<void>((r) => (release = r));
  vi.spyOn(runtime.configuration!, "load").mockImplementationOnce(async () => {
    entered();
    await gate;
    return loaded;
  });
  const accepted = await submit(args);
  await ready;
  await client().cancel(accepted.id);
  let drained = false;
  const draining = client()
    .cancelAndDrain(accepted.id)
    .then(() => (drained = true));
  await new Promise((r) => setTimeout(r, 25));
  expect(drained).toBe(false);
  release();
  await draining;
  expect((await client().waitForTask(accepted.id)).status).toBe("cancelled");
  expect(await fs.readFile(args.destination, "utf8")).toBe("external change");
});
it("rejects invalid options and application-private output, and reconnects retained publication recovery after restart", async () => {
  const input = await options();
  await expect(
    preview({ ...input, timezone: "invalid/timezone" })
  ).rejects.toMatchObject({ code: "SESSION_EXPORT_INVALID" });
  await expect(
    preview({ ...input, options: { roles: ["invalid" as never] } })
  ).rejects.toMatchObject({ code: "SESSION_EXPORT_INVALID" });
  const args = await saveArgs();
  expect(
    (await run({ ...args, destination: path.join(root, "private.md") })).error
      ?.code
  ).toBe("EXPORT_PATH_INVALID");
  await fs.writeFile(args.destination, "old");
  let retained = "";
  const phase = ReplacementOperation.prototype.phase;
  const spy = vi
    .spyOn(ReplacementOperation.prototype, "phase")
    .mockImplementation(function (this: ReplacementOperation, value) {
      phase.call(this, value);
      if (value === "publishing" && !retained) {
        retained = this.record.stage;
        writeFileSync(retained, "external staged change");
      }
    });
  const done = await run(args);
  expect(done.error?.code).toBe("FILE_TRANSFER_RECOVERY_REQUIRED");
  spy.mockRestore();
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const recovered = await client().read(done.id);
  expect(recovered.fileRecoveryVersion).toBeTruthy();
  await client().resolveFileRecovery(done.id, recovered.fileRecoveryVersion!);
  expect(await fs.readFile(retained, "utf8")).toBe("external staged change");
});
it("bounds generated tree output before accumulation and preserves deep tree ordering without recursive traversal", async () => {
  const doc = document();
  const saved = await runtime.backend!.sessions.get("session");
  const ports = {
    formatDateTime: () => "",
    getProfileById: () => undefined,
    now: () => new Date(),
    maxBytes: 128,
  };
  await expect(
    renderSessionMarkdownTree(saved!.index, saved!.detail, {}, ports)
  ).rejects.toThrow("超过");
  doc.nodes = { root: doc.nodes.root };
  doc.nodes.root.childrenIds = ["n0"];
  for (let i = 0; i < 2000; i++)
    doc.nodes["n" + i] = {
      id: "n" + i,
      parentId: i ? "n" + (i - 1) : "root",
      childrenIds: i < 1999 ? ["n" + (i + 1)] : [],
      role: "user",
      status: "complete",
      content: "line-" + i,
    };
  const filtered = filterSessionExportRoles(
    { ...saved!.detail, nodes: doc.nodes },
    ["user"]
  );
  expect(Object.keys(filtered.nodes)).toHaveLength(2001);
  const result = await renderSessionMarkdownTree(
    saved!.index,
    { ...saved!.detail, nodes: doc.nodes },
    {},
    { ...ports, maxBytes: 64 * 1024 * 1024 }
  );
  expect(result.indexOf("line-0")).toBeLessThan(result.indexOf("line-1999"));
});
