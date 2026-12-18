// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CanvasFiles } from "./files";
import { createCanvasFileTool } from "./tool";
import { createToolFixture, until } from "../tools/__tests__/fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../shared/agents/types";
import type { CanvasFileSnapshot } from "../../shared/canvas/files";
const id = "cp_20261109_abc123";
let root: string, target: string;
const owners: CanvasFiles[] = [];
const fixtures: ReturnType<typeof createToolFixture>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-canvas-files-"));
  const base = path.join(root, "canvases/projects", id);
  await fs.mkdir(base, { recursive: true });
  await fs.writeFile(
    path.join(base, ".canvas.json"),
    JSON.stringify({ id, name: "Test", entryFile: "index.html" })
  );
  target = path.join(base, "index.html");
  await fs.writeFile(target, "original");
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) {
    await f.runtime.shutdown();
    await f.registry.shutdown();
  }
  for (const owner of owners.splice(0)) await owner.close();
  await fs.rm(root, { recursive: true, force: true });
});
function owner() {
  const value = new CanvasFiles(root);
  owners.push(value);
  return value;
}
async function prepare(
  files: CanvasFiles,
  content = "candidate",
  file?: CanvasFileSnapshot
) {
  const snapshot = file ?? (await files.read(id, "index.html"));
  const operation = crypto.randomUUID();
  return files.prepare(
    {
      id: operation,
      taskId: operation,
      canvasId: id,
      path: snapshot.path,
      expectedRevision: snapshot.revision,
      fingerprint: content,
    },
    () => content
  );
}
const signal = () => new AbortController().signal;
it("previews a durable candidate without changing bytes; denial and cancellation retain external edits", async () => {
  const files = owner();
  const candidate = await prepare(files);
  expect((await files.state(id)).preview).toEqual({
    "index.html": "candidate",
  });
  expect(await fs.readFile(target, "utf8")).toBe("original");
  await fs.writeFile(target, "external");
  await files.settle(candidate.id, "denied");
  expect((await files.state(id)).preview).toEqual({});
  expect((await files.candidate(candidate.id)).after).toBe("candidate");
  const next = await prepare(files, "cancelled change");
  await files.settle(next.id, "cancelled");
  expect(await fs.readFile(target, "utf8")).toBe("external");
});
it("competing candidates and an external same-byte publication conflict against the fixed revision", async () => {
  const files = owner(),
    snapshot = await files.read(id, "index.html");
  const a = await prepare(files, "first", snapshot),
    b = await prepare(files, "second", snapshot);
  const receipt = await files.apply(a.id, signal());
  await expect(files.apply(b.id, signal())).rejects.toMatchObject({
    code: "CANVAS_FILE_CONFLICT",
  });
  const c = await prepare(files, "third", {
    ...receipt.file,
    content: "first",
  });
  const temporary = target + ".external";
  await fs.writeFile(temporary, "first");
  await fs.rename(temporary, target);
  await expect(files.apply(c.id, signal())).rejects.toMatchObject({
    code: "CANVAS_FILE_CONFLICT",
  });
  expect(await fs.readFile(target, "utf8")).toBe("first");
  await files.close();
  expect(await owner().apply(a.id, signal())).toEqual(receipt);
});
it.each(["before", "after", "external"] as const)(
  "classifies a crash %s publication without replaying the write",
  async (position) => {
    const files = owner(),
      candidate = await prepare(files);
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementationOnce(
      async (source, destination) => {
        if (position !== "before") await rename(source, destination);
        if (position === "external")
          await fs.writeFile(target, "external after publication");
        throw new Error("simulated owner exit");
      }
    );
    await expect(files.apply(candidate.id, signal())).rejects.toMatchObject({
      code: "CANVAS_RECOVERY_REQUIRED",
    });
    await files.close();
    vi.restoreAllMocks();
    const restarted = owner();
    await restarted.initialize();
    const recovered = await restarted.candidate(candidate.id);
    expect(recovered.status).toBe(
      position === "before"
        ? "interrupted"
        : position === "after"
          ? "applied"
          : "conflict"
    );
    expect(await fs.readFile(target, "utf8")).toBe(
      position === "before"
        ? "original"
        : position === "after"
          ? "candidate"
          : "external after publication"
    );
    expect(recovered.before.content).toBe("original");
  }
);
it("retains BOM bytes, rejects invalid UTF-8 and redirected paths", async () => {
  const files = owner();
  await fs.writeFile(target, Buffer.from("\ufeff你好\r\n"));
  const before = await files.read(id, "index.html");
  const candidate = await prepare(files, before.content!, before);
  await files.apply(candidate.id, signal());
  expect(await fs.readFile(target)).toEqual(Buffer.from("\ufeff你好\r\n"));
  await fs.writeFile(target, Buffer.from([0xff, 0xfe]));
  await expect(files.read(id, "index.html")).rejects.toMatchObject({
    code: "CANVAS_ENCODING_INVALID",
  });
  await expect(files.read(id, ".git/config")).rejects.toThrow();
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(path.dirname(target), "linked"),
    "junction"
  );
  await expect(files.read(id, "linked/file.txt")).rejects.toThrow(/链接/);
});
it("public task approval publishes once, restores retained candidates, and never falls back to a window selection", async () => {
  const files = owner(),
    f = createToolFixture(createCanvasFileTool(files));
  fixtures.push(f);
  const agent = f.saveAgent({
    toolCallConfig: {
      ...DEFAULT_TOOL_CALL_CONFIG,
      enabled: true,
      mode: "manual",
      defaultToolEnabled: true,
      toolSettings: { "web-canvas": { canvasId: id, reviewMode: "step" } },
    },
  });
  const command = {
    operationId: crypto.randomUUID(),
    toolId: "web-canvas",
    method: "apply_canvas_diff",
    args: { path: "index.html", search: "original", replace: "approved" },
    agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
  };
  const task = await f.client.submitAgent(command);
  const pending = await until(
    async () => (await f.client.read(task.id)).snapshot,
    (value) => value.status === "waitingApproval"
  );
  expect(pending.approval?.details).toMatchObject({
    type: "canvasFileEdit",
    candidateId: task.id,
  });
  expect(
    (
      await f.client.query<{ preview: object }>(
        "web-canvas",
        "canvas_file_state",
        { canvasId: id }
      )
    ).preview
  ).toEqual({ "index.html": "approved" });
  expect(await fs.readFile(target, "utf8")).toBe("original");
  await f.client.resolveApproval({
    taskId: task.id,
    approvalId: pending.approval!.id,
    decision: "approve",
  });
  const done = await f.client.waitForTask(task.id);
  expect(done.status).toBe("completed");
  expect(done.result).toMatchObject({
    candidateId: task.id,
    file: { canvasId: id, path: "index.html" },
  });
  expect(Object.keys((done.result as { file: object }).file).sort()).toEqual([
    "canvasId",
    "path",
    "revision",
  ]);
  expect(await fs.readFile(target, "utf8")).toBe("approved");
  expect((await f.client.submitAgent(command)).id).toBe(task.id);
  const retained = await prepare(files, "restored");
  await files.settle(retained.id, "interrupted");
  const snapshot = await files.read(id, "index.html");
  await f.client.execute("web-canvas", "restore_candidate", {
    candidateId: retained.id,
    expectedRevision: snapshot.revision,
  });
  expect(await fs.readFile(target, "utf8")).toBe("restored");
  expect((await files.candidate(retained.id)).status).toBe("restored");
  expect((await files.state(id)).candidates).toEqual([]);
  await expect(
    f.client.query("web-canvas", "inspect_canvas_file", { path: "index.html" })
  ).rejects.toMatchObject({ code: "CANVAS_BINDING_REQUIRED" });
  await expect(
    f.client.execute("web-canvas", "write_canvas_file", {
      canvasId: id,
      path: "index.html",
      content: "unguarded",
    })
  ).rejects.toMatchObject({ code: "CANVAS_REVISION_REQUIRED" });
});
it.each(["approve", "deny", "cancel"] as const)(
  "keeps external edits made during an Agent approval (%s), retaining the candidate",
  async (decision) => {
    const files = owner(),
      f = createToolFixture(createCanvasFileTool(files));
    fixtures.push(f);
    const agent = f.saveAgent({
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        enabled: true,
        mode: "manual",
        defaultToolEnabled: true,
      },
    });
    const task = await f.client.submitAgent({
      operationId: crypto.randomUUID(),
      toolId: "web-canvas",
      method: "write_canvas_file",
      args: { canvasId: id, path: "index.html", content: "proposed" },
      agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
    });
    const pending = await until(
      async () => (await f.client.read(task.id)).snapshot,
      (value) => value.status === "waitingApproval"
    );
    await fs.writeFile(target, "external pending edit");
    if (decision === "cancel") await f.client.cancel(task.id);
    else
      await f.client.resolveApproval({
        taskId: task.id,
        approvalId: pending.approval!.id,
        decision,
      });
    const done = await f.client.waitForTask(task.id);
    expect(done.status).toBe(decision === "cancel" ? "cancelled" : "failed");
    expect((await files.candidate(task.id)).status).toBe(
      decision === "approve"
        ? "conflict"
        : decision === "deny"
          ? "denied"
          : "cancelled"
    );
    expect(await fs.readFile(target, "utf8")).toBe("external pending edit");
    expect((await files.state(id)).preview).toEqual({});
  }
);
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
it("routes desktop RPC and invalidation through the registered shared owner", async () => {
  const changed = vi.fn();
  const parameters: ConstructorParameters<typeof BackgroundRuntimeServices> = [
    root,
  ];
  parameters[16] = changed;
  const services = new BackgroundRuntimeServices(...parameters);
  const call = (method: string, payload: unknown) =>
    services.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: crypto.randomUUID(),
        method,
        payload,
      },
      {}
    );
  try {
    const initial = await call("tools.query", {
      toolId: "web-canvas",
      method: "inspect_canvas_file",
      args: { canvasId: id, path: "index.html" },
    });
    expect(initial.ok).toBe(true);
    const snapshot = initial.result as CanvasFileSnapshot;
    const accepted = await call("tools.submit", {
      operationId: crypto.randomUUID(),
      toolId: "web-canvas",
      method: "write_canvas_file",
      args: {
        canvasId: id,
        path: "index.html",
        expectedRevision: snapshot.revision,
        content: "desktop rpc",
      },
    });
    expect(accepted.ok).toBe(true);
    const taskId = (accepted.result as { id: string }).id;
    const result = await until(
      () => call("tools.getTask", { taskId }),
      (value) =>
        (value.result as { snapshot: { status: string } }).snapshot.status ===
        "completed"
    );
    expect(result.ok).toBe(true);
    expect(changed).toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe("desktop rpc");
  } finally {
    await services.shutdown();
  }
});

it("edits a mounted canvas project and rejects a file routed outside that project", async () => {
  const project = path.dirname(target),
    volume = path.join(root, "canvas-volume");
  await fs.rename(project, volume);
  await fs.symlink(
    volume,
    project,
    process.platform === "win32" ? "junction" : "dir"
  );
  const files = owner(),
    candidate = await prepare(files, "mounted edit");
  await files.apply(candidate.id, signal());
  expect(await fs.readFile(path.join(volume, "index.html"), "utf8")).toBe(
    "mounted edit"
  );
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "private.txt"), "private");
  await fs.symlink(
    outside,
    path.join(volume, "escape"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(files.read(id, "escape/private.txt")).rejects.toThrow(
    "超出所属数据目录"
  );
});

it("rejects stale reads, removes reverted changes and discards an interrupted draft without overwriting external work", async () => {
  const files = owner(),
    path = "index.html";
  const initial = await files.read(id, path);
  const input = {
    canvasId: id,
    owner: "branch",
    runId: "run",
    path,
    expectedRevision: initial.revision,
  };
  await fs.writeFile(target, "changed");
  await expect(
    files.editDraft(input, () => "first", signal())
  ).rejects.toMatchObject({ code: "CANVAS_FILE_CONFLICT" });
  const current = await files.read(id, path);
  const change = await files.editDraft(
    { ...input, expectedRevision: current.revision },
    () => "first",
    signal()
  );
  await files.editDraft(
    { ...input, expectedRevision: change.file.revision },
    () => "changed",
    signal()
  );
  expect((await files.state(id)).draft).toBeUndefined();
  await files.editDraft(
    { ...input, expectedRevision: current.revision },
    () => "second",
    signal()
  );
  await files.close();
  await fs.writeFile(target, "outside");
  const next = owner(),
    draft = (await next.state(id)).draft!;
  expect(draft).toMatchObject({ status: "editing", conflicts: [path] });
  const decision = {
    canvasId: id,
    draftId: draft.id,
    expectedRevision: draft.revision,
  };
  await expect(
    next.discardDraft({ ...decision, draftId: change.draftId! })
  ).rejects.toMatchObject({ code: "CANVAS_DRAFT_STALE" });
  await next.discardDraft(decision);
  expect((await next.state(id)).draft).toBeUndefined();
  expect(await fs.readFile(target, "utf8")).toBe("outside");
});
it("keeps the saved preview revision across draft edits and updates it on disk changes", async () => {
  const files = owner(),
    path = "index.html";
  const input = { canvasId: id, owner: "branch", runId: "run", path };
  const first = await files.editDraft(
    { ...input, expectedRevision: (await files.read(id, path)).revision },
    () => "one",
    signal()
  );
  const original = await files.state(id);
  await files.editDraft(
    { ...input, expectedRevision: first.file.revision },
    () => "two",
    signal()
  );
  const next = await files.state(id);
  expect(next.revision).not.toBe(original.revision);
  expect(next.projectRevision).toBe(original.projectRevision);
  await fs.writeFile(target, "external edit");
  expect((await files.state(id)).projectRevision).not.toBe(
    next.projectRevision
  );
});
