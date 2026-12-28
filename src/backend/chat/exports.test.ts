// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import {
  BRANCH_EXPORT_TOOL,
  type BranchPreviewCommand,
  type BranchPreviewResult,
} from "../../shared/runtime/branch-exports";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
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
import { filterSessionExportRoles } from "../../shared/chat/export-roles";
import { renderSessionMarkdownTree } from "../../shared/chat/session-reading";
import { createDefaultUserProfileConfig } from "../../shared/user-profiles/types";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { SessionDocument } from "../../shared/runtime/sessions";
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
      content: [],
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: ["assistant"],
      role: "user",
      status: "complete",
      content: textMessageParts("真实用户正文"),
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
      content: textMessageParts("真实助手正文"),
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
  const shown = await preview(command);
  return {
    previewId: shown.previewId,
    destination: path.join(external, "export.md"),
    expectedDigest: shown.digest,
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
      previewId: shown.previewId,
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
it("saves frozen bytes after session and model display names change, and rejects mismatched preview identity", async () => {
  const input = await options(),
    shown = await preview(input);
  const args = {
    previewId: shown.previewId,
    expectedDigest: shown.digest,
    destination: path.join(external, "export.md"),
  };
  await fs.writeFile(args.destination, "old");
  await expect(
    submit({ ...args, expectedDigest: "0".repeat(64) })
  ).rejects.toMatchObject({ code: "SESSION_EXPORT_PREVIEW_EXPIRED" });
  await saveDocument({ ...document(), name: "updated" });
  vi.spyOn(runtime.configuration!, "load").mockRejectedValue(
    Error("display lookup must stay out of save")
  );
  const snapshots = vi.spyOn(runtime.backend!.sessions, "exportSessions");
  expect((await run(args)).status).toBe("completed");
  expect(snapshots).not.toHaveBeenCalled();
  expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
});
it("rejects invalid options and application-private output, retaining old bytes and cleaning staging after publication failure", async () => {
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
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
    if (String(target) === args.destination)
      throw Object.assign(Error("sharing violation"), { code: "EBUSY" });
    return rename(source, target);
  });
  expect((await run(args)).status).toBe("failed");
  expect(await fs.readFile(args.destination, "utf8")).toBe("old");
  expect(await fs.readdir(external)).toEqual(["export.md"]);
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
      content: textMessageParts("line-" + i),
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

const branchOptions = async (
  format: BranchPreviewCommand["format"] = "markdown"
): Promise<BranchPreviewCommand> => ({
  ...(await options()),
  format,
  requestId: crypto.randomUUID(),
  nodeId: "assistant",
  options: { includeAttachments: false },
});
const branchPreview = (input: BranchPreviewCommand) =>
  client().query<BranchPreviewResult>(
    BRANCH_EXPORT_TOOL,
    "preview",
    input as unknown as ToolArguments
  );
const branchSubmit = (args: object, operationId = crypto.randomUUID()) =>
  client().submit({
    operationId,
    toolId: BRANCH_EXPORT_TOOL,
    method: "save",
    args: args as ToolArguments,
  });
const branchArgs = (preview: BranchPreviewResult) => ({
  previewId: preview.previewId,
  expectedDigest: preview.digest,
  destination: path.join(external, "branch.md"),
});
it("converts reading exports, saves the exact TXT preview and preserves raw exchange content", async () => {
  const doc = document();
  const source =
    '<div style="padding:12px"><h2>卡片标题</h2><p>可读正文 &amp; 说明</p></div>\n\n```html\n<span>代码字面量</span>\n```';
  doc.nodes.assistant.content = textMessageParts(source);
  await saveDocument(doc);
  for (const kind of ["session", "branch"] as const) {
    const command =
      kind === "session" ? await options() : await branchOptions();
    const show = (input: typeof command) =>
      kind === "session"
        ? preview(input)
        : branchPreview(input as BranchPreviewCommand);
    const md = await show({
      ...command,
      options: { ...command.options, convertHtmlToMarkdown: true },
    });
    expect(md.content).toContain("## 卡片标题");
    expect(md.content).toContain("```html\n");
    const txt = await show({ ...command, format: "text" });
    expect(txt.content).toMatch(/^\s*卡片标题$/m);
    expect(txt.content).toContain("可读正文 & 说明");
    expect(txt.content).toContain("<span>代码字面量</span>");
    const args = {
      previewId: txt.previewId,
      expectedDigest: txt.digest,
      destination: path.join(external, kind + ".txt"),
    };
    const accepted =
      kind === "session" ? await submit(args) : await branchSubmit(args);
    expect((await client().waitForTask(accepted.id)).status).toBe("completed");
    expect(await fs.readFile(args.destination, "utf8")).toBe(txt.content);
    const raw = await show({
      ...command,
      format: "raw",
      options: { convertHtmlToMarkdown: true },
    });
    expect(JSON.parse(raw.content).detail.nodes.assistant.content).toEqual(
      textMessageParts(source)
    );
  }
});
it("validates step modes and renders the same native summary over both preview RPCs", async () => {
  const doc = document();
  doc.nodes.assistant.content = [];
  delete doc.nodes.assistant.attachments;
  doc.nodes.assistant.metadata = {
    toolCallFormat: "native",
    toolCallsRequested: [
      {
        requestId: "a",
        toolName: "Lookup",
        args: { query: "sample-query" },
        status: "completed",
      },
    ],
  };
  await saveDocument(doc);
  const input = await options();
  const branch = await branchOptions();
  for (const result of [
    await preview({ ...input, options: { stepMode: "summary" } }),
    await branchPreview({ ...branch, options: { stepMode: "summary" } }),
  ]) {
    expect(result.content).toContain("〔Lookup〕");
    expect(result.content).not.toContain("sample-query");
  }
  const bad = { stepMode: "unknown" as never };
  await expect(preview({ ...input, options: bad })).rejects.toMatchObject({
    code: "SESSION_EXPORT_INVALID",
  });
  await expect(
    branchPreview({ ...branch, requestId: crypto.randomUUID(), options: bad })
  ).rejects.toMatchObject({ code: "BRANCH_EXPORT_INVALID" });
});
it("previews dialogue alone without loading presets, attachment text or pipeline messages", async () => {
  const reading = {
    bodyOnly: true,
    includeSpeaker: false,
    stepMode: "fold" as const,
  };
  const session = await preview({ ...(await options()), options: reading });
  const branch = await branchPreview({
    ...(await branchOptions("text")),
    options: { ...reading, includePreset: true, useContextPipeline: true },
  });
  expect(session.content).toBe("真实用户正文\n\n真实助手正文");
  expect(branch.content).toBe(session.content);
});
it("keeps nonadjacent picks in source order through both preview RPCs and reconnects the saved tree", async () => {
  const doc = document();
  doc.nodes.assistant.childrenIds = ["last"];
  doc.nodes.last = {
    ...doc.nodes.assistant,
    id: "last",
    parentId: "assistant",
    childrenIds: [],
    content: textMessageParts("最后一条回复"),
  };
  doc.activeLeafId = "last";
  await saveDocument(doc);
  const picks = { nodeIds: ["last", "user"], includeAttachments: false };
  for (const format of ["markdown", "text", "json", "raw"] as const) {
    const session = await preview({
      ...(await options(format)),
      options: picks,
    });
    const branch = await branchPreview({
      ...(await branchOptions(format)),
      nodeId: "last",
      options: picks,
    });
    for (const { content } of [session, branch]) {
      expect(content).toContain("真实用户正文");
      expect(content).toContain("最后一条回复");
      expect(content).not.toContain("真实助手正文");
      if (format === "raw") {
        const { nodes } = JSON.parse(content).detail;
        expect(nodes.last.parentId).toBe("user");
        expect(nodes.user.childrenIds).toEqual(["last"]);
      } else if (format !== "json") {
        expect(content.indexOf("真实用户正文")).toBeLessThan(
          content.indexOf("最后一条回复")
        );
      }
    }
  }
  const full = await preview({ ...(await options("backup")), options: picks });
  expect(full.content).toContain("真实助手正文");
});

it("accepts reasoning selection over RPC for session and branch formats and preserves complete backups", async () => {
  const doc = document();
  doc.nodes.assistant.content.unshift({
    id: "thought",
    type: "reasoning",
    text: "Export-only private thought",
  });
  await saveDocument(doc);
  for (const format of ["markdown", "json", "raw", "backup"] as const) {
    const input = await options(format);
    input.options.includeReasoning = false;
    const result = await preview(input);
    expect(result.content).toContain("真实助手正文");
    expect(result.content.includes("Export-only private thought")).toBe(
      format === "backup"
    );
    if (format !== "backup") {
      const branch = await branchOptions(format);
      branch.options.includeReasoning = false;
      const shown = await branchPreview(branch);
      expect(shown.content).toContain("真实助手正文");
      expect(shown.content).not.toContain("Export-only private thought");
    }
  }
  expect(
    (await runtime.backend!.sessions.get("session"))!.detail.nodes.assistant
      .content
  ).toEqual(doc.nodes.assistant.content);
});
// Protects the public preview/save handoff: exact bytes, accepted lifetime, saved versions and durable receipt replay.
it("exports saved branches in all formats, pins accepted previews across release, and replays the original receipt after restart", async () => {
  const before = await runtime.backend!.sessions.get("session");
  for (const format of ["markdown", "json", "raw"] as const) {
    const input = await branchOptions(format),
      shown = await branchPreview(input);
    expect(shown.content).toContain("真实助手正文");
    expect(shown.content).toContain("真实用户正文");
    const args = branchArgs(shown),
      operationId = crypto.randomUUID();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const open = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (path.basename(String(args[0])).startsWith(".aiohub-export-"))
        await gate;
      return open(...args);
    });
    const accepted = await branchSubmit(args, operationId);
    try {
      await client().query(BRANCH_EXPORT_TOOL, "release", {
        requestId: input.requestId,
      });
      release();
      const task = await client().waitForTask(accepted.id);
      expect(task).toMatchObject({
        status: "completed",
        requestSummary: null,
        result: {
          path: args.destination,
          bytes: Buffer.byteLength(shown.content),
        },
      });
      expect(JSON.stringify(task)).not.toContain("真实用户正文");
      expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
      await runtime.shutdown();
      runtime = new BackgroundRuntimeServices(root);
      await runtime.backend!.initialize();
      expect((await branchSubmit(args, operationId)).id).toBe(accepted.id);
      expect((await client().read(accepted.id)).snapshot.status).toBe(
        "completed"
      );
    } finally {
      release();
      spy.mockRestore();
    }
  }
  expect(await runtime.backend!.sessions.get("session")).toEqual(before);
});
it("saves frozen branches after source edits and rejects released previews", async () => {
  const input = await branchOptions(),
    shown = await branchPreview(input),
    args = branchArgs(shown);
  await saveDocument({ ...document(), name: "changed" });
  const snapshot = vi.spyOn(runtime.backend!.sessions, "exportSessions");
  expect(
    (await client().waitForTask((await branchSubmit(args)).id)).status
  ).toBe("completed");
  expect(snapshot).not.toHaveBeenCalled();
  expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
  await client().query(BRANCH_EXPORT_TOOL, "release", {
    requestId: input.requestId,
  });
  await expect(branchSubmit(args)).rejects.toMatchObject({
    code: "BRANCH_EXPORT_PREVIEW_EXPIRED",
  });
  const next = await branchOptions();
  await expect(
    branchPreview({
      ...next,
      options: { ...next.options, processedMessages: [] } as never,
    })
  ).rejects.toMatchObject({ code: "BRANCH_EXPORT_INVALID" });
  await expect(
    branchPreview({ ...next, nodeId: "removed" })
  ).rejects.toMatchObject({ code: "SESSION_NODE_NOT_FOUND" });
});
it("drains canceled branch staging and makes the same preview reusable with a new operation identity", async () => {
  const shown = await branchPreview(await branchOptions()),
    args = branchArgs(shown);
  await fs.writeFile(args.destination, "original");
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (entered = r));
  const open = fs.open.bind(fs);
  let held = false;
  const spy = vi.spyOn(fs, "open").mockImplementation(async (...input) => {
    if (
      !held &&
      path.basename(String(input[0])).startsWith(".aiohub-export-")
    ) {
      held = true;
      entered();
      await gate;
    }
    return open(...input);
  });
  const accepted = await branchSubmit(args);
  await ready;
  const draining = client().cancelAndDrain(accepted.id);
  try {
    await client().cancel(accepted.id);
  } finally {
    release();
  }
  await draining;
  expect((await client().read(accepted.id)).snapshot.status).toBe("cancelled");
  expect(await fs.readFile(args.destination, "utf8")).toBe("original");
  spy.mockRestore();
  expect(
    (await client().waitForTask((await branchSubmit(args)).id)).status
  ).toBe("completed");
  expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
});
it("expires unaccepted previews and releases a failed admission for a fresh operation identity", async () => {
  const expired = await branchPreview(await branchOptions());
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + 11 * 60 * 1000);
  try {
    await expect(branchSubmit(branchArgs(expired))).rejects.toMatchObject({
      code: "BRANCH_EXPORT_PREVIEW_EXPIRED",
    });
  } finally {
    clock.mockRestore();
  }
  const shown = await branchPreview(await branchOptions()),
    args = branchArgs(shown);
  const storage = (
    runtime.backend!.tools as unknown as {
      storage: { write: (...args: unknown[]) => Promise<unknown> };
    }
  ).storage;
  vi.spyOn(storage, "write").mockRejectedValueOnce(
    Error("disk full before acceptance")
  );
  await expect(branchSubmit(args)).rejects.toThrow(
    "disk full before acceptance"
  );
  vi.restoreAllMocks();
  expect(
    (await client().waitForTask((await branchSubmit(args)).id)).status
  ).toBe("completed");
  expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
});

it("releases the preview when cancellation happens before invocation and allows a new save identity", async () => {
  const shown = await branchPreview(await branchOptions()),
    args = branchArgs(shown);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const registry = runtime.backend!.registry;
  const execute = registry.execute.bind(registry);
  const spy = vi
    .spyOn(registry, "execute")
    .mockImplementationOnce(async (...input) => {
      entered();
      await gate;
      return execute(...input);
    });
  const accepted = await branchSubmit(args);
  await reached;
  try {
    await client().cancel(accepted.id);
  } finally {
    release();
  }
  await client().cancelAndDrain(accepted.id);
  expect((await client().read(accepted.id)).snapshot.status).toBe("cancelled");
  await expect(fs.stat(args.destination)).rejects.toMatchObject({
    code: "ENOENT",
  });
  spy.mockRestore();
  expect(
    (await client().waitForTask((await branchSubmit(args)).id)).status
  ).toBe("completed");
  expect(await fs.readFile(args.destination, "utf8")).toBe(shown.content);
});

it.each(["restart", "rollback"] as const)(
  "keeps branch previews usable after %s",
  async (mode) => {
    const backend = runtime.backend!;
    const setEnabled = async (enabled: boolean) => {
      const current = await backend.tools.getSettings();
      return backend.tools.saveSettings({
        ...current,
        tools: {
          ...current.tools,
          [BRANCH_EXPORT_TOOL]: { enabled, settings: {} },
        },
      });
    };
    const before = await branchPreview(await branchOptions());
    expect(before.content).toContain("真实用户正文");
    if (mode === "restart") {
      await setEnabled(false);
      await setEnabled(true);
    } else {
      const original = await backend.tools.getSettings();
      const storage = (
        backend.tools as unknown as {
          storage: { write: (...args: unknown[]) => Promise<unknown> };
        }
      ).storage;
      const write = vi
        .spyOn(storage, "write")
        .mockRejectedValueOnce(Error("disk unavailable"));
      await expect(setEnabled(false)).rejects.toThrow("disk unavailable");
      write.mockRestore();
      expect(await backend.tools.getSettings()).toEqual(original);
    }
    const shown = await branchPreview(await branchOptions());
    const accepted = await branchSubmit(branchArgs(shown));
    expect((await client().waitForTask(accepted.id)).status).toBe("completed");
    expect(await fs.readFile(path.join(external, "branch.md"), "utf8")).toBe(
      shown.content
    );
  }
);

it("exports through a user-selected directory junction", async () => {
  const volume = path.join(home, "export-volume");
  await fs.rename(external, volume);
  await fs.symlink(
    volume,
    external,
    process.platform === "win32" ? "junction" : "dir"
  );
  const args = await saveArgs();
  const done = await run(args);
  expect(done.status).toBe("completed");
  expect(await fs.readFile(path.join(volume, "export.md"), "utf8")).toBe(
    (await preview(await options())).content
  );
});

it("exports identical self links by speaker and pinned entry, even when author labels are disabled", async () => {
  const ref = "agent-asset://self/setting/标准立绘";
  const doc = document();
  const author = (id: string) => ({
    id,
    name: id,
    assetGroups: [{ id: "setting" }],
    assets: [
      {
        id: "标准立绘",
        entryId: `${id}-original`,
        path: "assets/p.png",
        filename: "p.png",
        group: "setting",
        type: "image" as const,
      },
    ],
  });
  const external = { ...author("external"), shortId: "k7m3x9pa" };
  const foreignRef = `agent-asset://${external.shortId}/setting/标准立绘`;
  const first = {
      ...author("first"),
      assetLibraries: [{ agentId: external.id, groupIds: ["setting"] }],
    },
    second = author("second");
  vi.spyOn(runtime.backend!.agents, "get").mockImplementation(
    async (id) =>
      (id === external.id
        ? external
        : id === first.id
          ? first
          : second) as import("../../shared/agents/types").ChatAgent
  );
  doc.nodes.user = {
    ...doc.nodes.user,
    role: "assistant",
    metadata: { agentId: first.id },
    content: textMessageParts(`![甲](${ref}) ![丙](${foreignRef})`),
  };
  doc.nodes.assistant = {
    ...doc.nodes.assistant,
    metadata: { agentId: second.id },
    content: textMessageParts(`<img src="${ref}">`),
  };
  await saveDocument(doc);
  first.assets.push({ ...first.assets[0], entryId: "replacement" });
  first.assets[0].id = "原图";
  external.assets[0].id = "重命名";
  // 覆盖导入重建条目后，阅读版定位到现存图片，JSON 仍保留原始消息。
  second.assets[0].entryId = "second-reimported";
  const input = await branchOptions();
  input.options.includeAgentInfo = false;
  const branch = await branchPreview(input);
  for (const result of [branch, await preview(await options())]) {
    expect(result.content).toContain(
      "![丙](agent-asset-entry://external/external-original)"
    );
    expect(result.content).toContain(
      "![甲](agent-asset-entry://first/first-original)"
    );
    expect(result.content).toContain(
      '<img src="agent-asset-entry://second/second-reimported">'
    );
  }
  const json = JSON.parse(
    (await branchPreview(await branchOptions("json"))).content
  );
  expect(
    json.messages.map(
      (m: { assetBindings: Record<string, { entryId: string }> }) =>
        m.assetBindings[ref].entryId
    )
  ).toEqual(["first-original", "second-original"]);
  const args = branchArgs(branch);
  const receipt = await branchSubmit(args);
  expect((await client().waitForTask(receipt.id)).status).toBe("completed");
  expect(await fs.readFile(args.destination, "utf8")).toBe(branch.content);
});

it("resolves relative User images from the saved profile in branch and session reading exports", async () => {
  const id = "test-user-library";
  const filename = "常服.png";
  await runtime.backend!.userProfiles.save({
    profile: {
      ...createDefaultUserProfileConfig(),
      id,
      name: "User",
      createdAt: "2026-11-11T00:00:00Z",
    },
    expectedRevision: null,
    operationId: "create-user-library",
  });
  const directory = path.join(root, "llm-chat", "materials", `profile-${id}`);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, filename), "image fixture");
  const reference = `aio-asset:/default/${filename}`;
  const doc = document();
  doc.nodes.user.metadata = { agentId: "agent-a", userProfileId: id };
  doc.nodes.user.content = textMessageParts(
    `![常服](${reference}) <img src="${reference}">`
  );
  await saveDocument(doc);

  const branch = await branchPreview(await branchOptions());
  const session = await preview(await options());
  for (const result of [branch, session]) {
    const locators = result.content.match(
      /agent-asset-entry:\/\/profile%3Atest-user-library\/[\w-]+/g
    );
    expect(locators).toHaveLength(2);
    expect(locators![0]).toBe(locators![1]);
  }
});
