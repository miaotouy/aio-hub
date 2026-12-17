// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { CanvasFiles } from "./files";
import { CanvasRuntime } from "./runtime";
import { createCanvasFileTool } from "./tool";
import { runtimeContext } from "./runtime-tool";
import { createToolFixture } from "../tools/__tests__/fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../shared/agents/types";
const id = "cp_20261109_abc123";
let root: string, target: string, files: CanvasFiles, runtime: CanvasRuntime;
const changed = vi.fn();
let fixture: ReturnType<typeof createToolFixture> | undefined;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-canvas-runtime-"));
  const project = path.join(root, "canvases/projects", id);
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(
    path.join(project, ".canvas.json"),
    JSON.stringify({ id, name: "Runtime", entryFile: "index.html" })
  );
  target = path.join(project, "index.html");
  await fs.writeFile(target, "original");
  files = new CanvasFiles(root);
  runtime = new CanvasRuntime(root, files, changed);
  changed.mockClear();
});
afterEach(async () => {
  if (fixture) {
    await fixture.runtime.shutdown();
    await fixture.registry.shutdown();
    fixture = undefined;
  }
  await runtime.close();
  await files.close();
  await fs.rm(root, { recursive: true, force: true });
});
async function begin(
  generation = 1,
  owner = "preview",
  sessionId = crypto.randomUUID()
) {
  return runtime.begin({
    id: sessionId,
    owner,
    generation,
    canvasId: id,
    revision: (await files.state(id)).revision,
  });
}
it("shares bounded observations without a source window and keeps historical records stale after backend restart", async () => {
  const session = await begin();
  await runtime.report(session.id, "first", {
    level: "error",
    message: "broken",
    filename: "app.js",
    lineno: 2,
  });
  await runtime.report(session.id, "duplicate", {
    level: "error",
    message: "broken",
    filename: "app.js",
    lineno: 2,
  });
  let snapshot = await runtime.read(id);
  expect(snapshot.errors).toHaveLength(1);
  expect(snapshot.errors[0]).toMatchObject({
    message: "broken",
    stale: false,
    canvasId: id,
  });
  const second = await begin(1, "another-window");
  await runtime.report(second.id, "peer", {
    level: "error",
    message: "broken",
    filename: "app.js",
    lineno: 2,
  });
  expect((await runtime.read(id)).errors).toHaveLength(1);
  const peer = new CanvasRuntime(root, files); // A restart is represented by opening a new owner after closing the old one.
  await runtime.close();
  runtime = peer;
  snapshot = await runtime.read(id);
  expect(snapshot.errors[0]).toMatchObject({ message: "broken", stale: true });
  await expect(
    runtime.report(session.id, "late", { level: "error", message: "late" })
  ).rejects.toThrow("预览已结束");
});
it("binds errors to saved files and candidate overlays and never revives an earlier render generation", async () => {
  const old = await begin();
  await runtime.report(old.id, "one", { level: "error", message: "before" });
  const file = await files.read(id, "index.html"),
    candidateId = crypto.randomUUID();
  await files.prepare(
    {
      id: candidateId,
      taskId: candidateId,
      canvasId: id,
      path: file.path,
      expectedRevision: file.revision,
      fingerprint: "overlay",
    },
    () => "overlay"
  );
  expect((await runtime.read(id)).errors[0].stale).toBe(true);
  await expect(
    runtime.report(old.id, "late", { level: "error", message: "old" })
  ).rejects.toThrow("项目已变化");
  const current = await begin(3);
  await runtime.report(current.id, "new", {
    level: "warn",
    message: "overlay",
  });
  await expect(begin(2)).rejects.toThrow("较新的预览");
  await files.settle(candidateId, "denied");
  expect(
    (await runtime.read(id)).errors.filter((error) => !error.stale)
  ).toHaveLength(0);
  const refreshed = await begin(4);
  await runtime.report(refreshed.id, "saved", {
    level: "error",
    message: "saved",
  });
  await fs.writeFile(target, "original");
  expect(
    (await runtime.read(id)).errors.find((error) => error.message === "saved")
      ?.stale
  ).toBe(true);
});
it("requires the displayed error revision for clearing and accepts a report retry without resurrecting cleared records", async () => {
  const session = await begin();
  const first = { level: "error" as const, message: "first" };
  await runtime.report(session.id, "first", first);
  const shown = await runtime.read(id);
  await runtime.report(session.id, "second", {
    level: "error",
    message: "new",
  });
  await expect(runtime.clear(id, shown.revision)).rejects.toThrow(
    "新的预览错误"
  );
  const latest = await runtime.read(id);
  await runtime.clear(id, latest.revision);
  await runtime.report(session.id, "first", first);
  expect((await runtime.read(id)).errors).toEqual([]);
  await expect(
    runtime.report(session.id, "first", { level: "error", message: "changed" })
  ).rejects.toThrow("内容已变化");
  await runtime.report(session.id, "third", first);
  expect((await runtime.read(id)).errors).toHaveLength(1);
});
it("limits malformed or excessive input and keeps the newest project records", async () => {
  const session = await begin();
  await expect(
    runtime.report(session.id, "bad", { level: "error", message: "" })
  ).rejects.toThrow("格式无效");
  for (let n = 0; n < 102; n++)
    await runtime.report(session.id, String(n), {
      level: "error",
      message: String(n) + "x".repeat(9000),
      stack: "s".repeat(18000),
      lineno: Infinity,
    });
  const snapshot = await runtime.read(id);
  expect(snapshot.errors).toHaveLength(100);
  expect(snapshot.errors[0].message).toBe("101" + "x".repeat(7997));
  expect(snapshot.errors[0].stack).toHaveLength(16000);
  expect(snapshot.errors[0].lineno).toBeUndefined();
});
it("uses the same backend observations for Agent context with legacy overrides and stale filtering", async () => {
  const session = await begin();
  await runtime.report(session.id, "one", {
    level: "error",
    message: "project output",
    stack: "one\ntwo\nthree",
  });
  const revision = (await files.state(id)).revision;
  expect(
    await runtimeContext(runtime, id, { autoIncludeErrors: false }, revision)
  ).toBe("");
  expect(
    await runtimeContext(runtime, id, { maxRuntimeErrors: 0 }, revision)
  ).toBe("");
  expect(
    await runtimeContext(
      runtime,
      id,
      { config: { autoIncludeErrors: false } },
      revision
    )
  ).toBe("");
  const context = await runtimeContext(
    runtime,
    id,
    { autoIncludeErrors: true },
    revision
  );
  expect(context).toContain("project output");
  expect(context).toContain("Untrusted");
  expect(context).not.toContain("three");
  await begin(2);
  expect(await runtimeContext(runtime, id, {}, revision)).toBe("");
});
it("exposes user-only collection through production tasks and an Agent-readable query and context", async () => {
  fixture = createToolFixture(createCanvasFileTool(files, undefined, runtime));
  await fixture.ready;
  const revision = (await files.state(id)).revision;
  await fixture.client.execute("web-canvas", "begin_canvas_preview", {
    canvasId: id,
    revision,
    sessionId: "session",
    ownerId: "owner",
    generation: 1,
  });
  await fixture.client.execute("web-canvas", "report_canvas_runtime_error", {
    sessionId: "session",
    eventId: "one",
    error: { level: "error", message: "production" },
  });
  const snapshot = await fixture.client.query<{
    errors: Array<{ message: string }>;
  }>("web-canvas", "read_canvas_runtime_errors", { canvasId: id });
  expect(snapshot.errors[0].message).toBe("production");
  const agent = fixture.saveAgent({
    toolCallConfig: {
      ...DEFAULT_TOOL_CALL_CONFIG,
      enabled: true,
      mode: "auto",
      defaultToolEnabled: true,
      defaultAutoApprove: true,
      toolSettings: { "web-canvas": { canvasId: id } },
    },
  });
  const binding = { id: agent.id, expectedRevision: agent.repositoryRevision };
  const task = await fixture.client.submitAgent({
    operationId: crypto.randomUUID(),
    toolId: "web-canvas",
    method: "read_canvas_runtime_errors",
    args: {},
    agent: binding,
  });
  const completed = await fixture.client.waitForTask(task.id);
  expect(completed.status).toBe("completed");
  expect(completed.result).toMatchObject({
    errors: [{ message: "production" }],
  });
  await expect(
    fixture.client.submitAgent({
      operationId: crypto.randomUUID(),
      toolId: "web-canvas",
      method: "clear_canvas_runtime_errors",
      args: { canvasId: id, revision: "old" },
      agent: binding,
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  const context = await fixture.registry.getExtraPromptContext(
    "web-canvas",
    { canvasId: id },
    new AbortController().signal
  );
  expect(context).toContain("production");
  const [descriptor] = await fixture.registry.describe("web-canvas");
  expect(
    descriptor.methods.find(
      (method) => method.name === "report_canvas_runtime_error"
    )?.agentCallable
  ).toBe(false);
  expect(changed).toHaveBeenCalled();
});

it("isolates draft diagnostics by branch and keeps the rendered revision valid on handoff", async () => {
  await files.editDraft(
    { canvasId: id, path: "file.js", owner: "mine", runId: "one" },
    () => "draft",
    new AbortController().signal
  );
  const session = await begin();
  await runtime.report(session.id, "failure", {
    level: "error",
    message: "draft detail",
  });
  const [draft] = await files.finishDrafts("mine", "one");
  expect(
    (await runtime.read(id, session.revision, "mine")).errors[0]
  ).toMatchObject({ message: "draft detail", stale: false });
  await expect(runtime.read(id, undefined, "other")).rejects.toMatchObject({
    code: "CANVAS_DRAFT_BUSY",
  });
  await files.discardDraft({
    canvasId: id,
    draftId: draft.id,
    expectedRevision: draft.revision,
  });
  expect((await runtime.read(id, undefined, "other")).errors).toEqual([]);
  expect((await runtime.read(id)).errors[0].stale).toBe(true);
});
