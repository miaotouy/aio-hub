// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import git from "isomorphic-git";
import nodeFs from "node:fs";
import { CanvasFiles } from "./files";
import { CanvasProjects } from "./projects";
import { createCanvasFileTool } from "./tool";
import { createToolFixture } from "../tools/__tests__/fixture";
let root: string, builtin: string;
const owners: { files: CanvasFiles; projects: CanvasProjects }[] = [];
const fixtures: ReturnType<typeof createToolFixture>[] = [];
const signal = () => new AbortController().signal;
const projectPath = (id: string) => path.join(root, "canvases/projects", id);
async function template(source: string, id = "binary") {
  const bundle = path.join(source, id);
  await fs.mkdir(path.join(bundle, "files/assets"), { recursive: true });
  await fs.writeFile(
    path.join(bundle, "template.json"),
    JSON.stringify({
      id,
      name: "Binary",
      description: "Test",
      version: "1.0.0",
      category: "basic",
      entryFile: "main.html",
      vendor: { value: true },
    })
  );
  await fs.writeFile(
    path.join(bundle, "files/main.html"),
    "<img src='./assets/test.bin'>"
  );
  await fs.writeFile(
    path.join(bundle, "files/assets/test.bin"),
    new Uint8Array([0, 255, 128, 13, 10, 0])
  );
}
function owner() {
  const files = new CanvasFiles(root),
    projects = new CanvasProjects(root, files, builtin);
  const o = { files, projects };
  owners.push(o);
  return o;
}
async function create(projects: CanvasProjects, id = crypto.randomUUID()) {
  const { templates } = await projects.listTemplates(),
    t = templates.find((item) => item.key === "builtin:binary")!;
  const input = {
    name: "A project",
    templateKey: t.key,
    templateRevision: t.revision,
  };
  return { receipt: await projects.create(id, input, signal()), id, input };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-canvas-projects-"));
  builtin = path.join(root, "resources/builtin");
  await template(builtin);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) {
    await f.runtime.shutdown();
    await f.registry.shutdown();
  }
  for (const o of owners.splice(0)) {
    await o.files.close();
    await o.projects.close();
  }
  await fs.rm(root, { recursive: true, force: true });
});
it("creates all binary template files, an initial checkpoint and durable exactly-once project receipts", async () => {
  const o = owner(),
    created = await create(o.projects),
    base = projectPath(created.receipt.canvasId);
  expect(await fs.readFile(path.join(base, "assets/test.bin"))).toEqual(
    Buffer.from([0, 255, 128, 13, 10, 0])
  );
  expect(created.receipt.metadata).toMatchObject({
    entryFile: "main.html",
    fileCount: 2,
    basePath: created.receipt.canvasId,
  });
  expect(await git.log({ fs: nodeFs, dir: base })).toHaveLength(1);
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  const restarted = owner();
  expect(
    await restarted.projects.create(created.id, created.input, signal())
  ).toEqual(created.receipt);
  expect(
    (await restarted.projects.list()).projects.map((item) => item.metadata.id)
  ).toEqual([created.receipt.canvasId]);
  await expect(
    restarted.projects.create(
      created.id,
      { ...created.input, name: "Changed" },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_OPERATION_CONFLICT" });
});
it("empties only confirmed deletions and keeps a restored project and a later deletion", async () => {
  const { projects } = owner();
  async function discard() {
    const {
      receipt: { canvasId },
    } = await create(projects);
    const deletion = crypto.randomUUID();
    await projects.change(
      deletion,
      {
        canvasId,
        action: "delete",
        expectedRevision: (await projects.read(canvasId)).revision,
      },
      signal()
    );
    return { canvasId, deletion };
  }
  const a = await discard(),
    b = await discard(),
    c = await discard();
  const location = (await projects.recoveryLocation(a.deletion))!;
  const bRecord = (await projects.list()).recovery.find(
    (r) => r.operationId === b.deletion
  )!;
  await projects.restore(
    crypto.randomUUID(),
    { operationId: b.deletion, expectedRevision: bRecord.revision! },
    signal()
  );
  expect(await projects.emptyTrash([a.deletion, b.deletion], signal())).toBe(1);
  await expect(fs.stat(location)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await fs.readFile(path.join(projectPath(b.canvasId), "main.html"), "utf8")
  ).toContain("test.bin");
  expect((await projects.list()).recovery.map((r) => r.operationId)).toContain(
    c.deletion
  );
  expect(
    (await projects.list()).recovery.map((r) => r.operationId)
  ).not.toContain(a.deletion);
});
it("distinguishes template sources and rejects same-byte replacements at the selected template version", async () => {
  await template(path.join(root, "canvases/templates/user"));
  const o = owner(),
    templates = (await o.projects.listTemplates()).templates;
  expect(templates.map((item) => item.key)).toEqual([
    "builtin:binary",
    "user:binary",
  ]);
  const t = templates[0],
    filename = path.join(builtin, "binary/files/main.html"),
    bytes = await fs.readFile(filename);
  await fs.writeFile(filename + ".new", bytes);
  await fs.rename(filename + ".new", filename);
  await expect(
    o.projects.create(
      "old-template",
      { name: "Draft", templateKey: t.key, templateRevision: t.revision },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_TEMPLATE_CONFLICT" });
  expect((await o.projects.list()).projects).toEqual([]);
  expect((await o.projects.list()).recovery).toMatchObject([
    { status: "interrupted", canRestore: false },
  ]);
});
it("imports the raw legacy index once, reads actual metadata and preserves extension fields during project operations", async () => {
  const o = owner(),
    created = await create(o.projects),
    id = created.receipt.canvasId;
  // Import is tested with a new database, as it is at the first startup after upgrading.
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  await fs.rm(path.join(root, "backend/canvas-projects.sqlite"), {
    force: true,
  });
  const indexPath = path.join(root, "canvases/projects.json"),
    value = JSON.parse(await fs.readFile(indexPath, "utf8"));
  value.vendor = { keep: 1 };
  value.projects[0].extra = "keep";
  const raw = Buffer.from("\uFEFF" + JSON.stringify(value, null, 3) + "\r\n");
  await fs.writeFile(indexPath, raw);
  const next = owner(),
    snapshot = await next.projects.read(id);
  expect(snapshot.metadata.entryFile).toBe("main.html");
  expect(snapshot.metadata.createdAt).toBe(created.receipt.metadata!.createdAt);
  const backupNames = await fs.readdir(path.join(root, "canvases/backups"));
  expect(backupNames).toHaveLength(1);
  expect(
    await fs.readFile(path.join(root, "canvases/backups", backupNames[0]))
  ).toEqual(raw);
  await next.projects.change(
    "reindex",
    { canvasId: id, expectedRevision: snapshot.revision, action: "reindex" },
    signal()
  );
  expect(JSON.parse(await fs.readFile(indexPath, "utf8"))).toMatchObject({
    vendor: { keep: 1 },
    projects: [
      { extra: "keep", createdAt: created.receipt.metadata!.createdAt },
    ],
  });
});
it("rejects stale selected-project revisions while merging unrelated index updates", async () => {
  const o = owner(),
    a = await create(o.projects),
    snap = await o.projects.read(a.receipt.canvasId);
  await create(o.projects); // Unrelated project creation changes the index but not the selected project.
  const reindexed = await o.projects.change(
    "merge",
    {
      canvasId: snap.canvasId,
      expectedRevision: snap.revision,
      action: "reindex",
    },
    signal()
  );
  expect(reindexed.canvasId).toBe(snap.canvasId);
  const current = await o.projects.read(snap.canvasId),
    head = path.join(projectPath(snap.canvasId), ".git/HEAD");
  const bytes = await fs.readFile(head);
  await fs.writeFile(head + ".new", bytes);
  await fs.rename(head + ".new", head);
  await expect(
    o.projects.change(
      "stale-delete",
      {
        canvasId: snap.canvasId,
        expectedRevision: current.revision,
        action: "delete",
      },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_PROJECT_CONFLICT" });
  expect(await fs.readFile(head)).toEqual(bytes);
  expect((await o.projects.list()).projects).toHaveLength(2);
});
it("moves whole projects including Git to recovery, restores after restart and conflicts old file candidates", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    snap = await o.projects.read(id),
    file = await o.files.read(id, "main.html");
  await o.files.prepare(
    {
      id: "candidate",
      taskId: "candidate",
      canvasId: id,
      path: "main.html",
      fingerprint: "candidate",
      expectedRevision: file.revision,
    },
    () => "candidate body"
  );
  await o.projects.change(
    "delete",
    { canvasId: id, expectedRevision: snap.revision, action: "delete" },
    signal()
  );
  expect((await o.projects.list()).projects).toHaveLength(0);
  await expect(o.files.apply("candidate", signal())).rejects.toBeDefined();
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  const next = owner(),
    recovery = (await next.projects.list()).recovery[0];
  expect(recovery).toMatchObject({
    operationId: "delete",
    canRestore: true,
    status: "deleted",
  });
  const receipt = await next.projects.restore(
    "restore",
    { operationId: "delete", expectedRevision: recovery.revision! },
    signal()
  );
  expect(receipt.canvasId).toBe(id);
  expect(await git.log({ fs: nodeFs, dir: projectPath(id) })).toHaveLength(1);
  expect(
    await next.projects.restore(
      "restore",
      { operationId: "delete", expectedRevision: recovery.revision! },
      signal()
    )
  ).toEqual(receipt);
  expect((await next.projects.list()).recovery).toHaveLength(0);
});
it("keeps the physical scene when index publication fails after deletion; restart never replays the index", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    snapshot = await o.projects.read(id),
    indexPath = path.join(root, "canvases/projects.json"),
    original = await fs.readFile(indexPath);
  const rename = fs.rename.bind(fs),
    fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to) === indexPath)
        throw new Error("simulated index write failure");
      return rename(from, to);
    });
  await expect(
    o.projects.change(
      "interrupted-delete",
      { canvasId: id, expectedRevision: snapshot.revision, action: "delete" },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_PROJECT_IO" });
  fault.mockRestore();
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  const next = owner(),
    catalog = await next.projects.list();
  expect(await fs.readFile(indexPath)).toEqual(original);
  expect(catalog.projects).toMatchObject([{ health: "missing" }]);
  expect(catalog.recovery).toMatchObject([
    { status: "interrupted", canRestore: true },
  ]);
  await next.projects.restore(
    "restore-interrupted",
    {
      operationId: "interrupted-delete",
      expectedRevision: catalog.recovery[0].revision!,
    },
    signal()
  );
  expect((await next.projects.list()).projects).toMatchObject([
    { health: "healthy" },
  ]);
});
it("preserves corrupt index bytes until explicit versioned rebuild and recovers metadata with original creation time", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    indexPath = path.join(root, "canvases/projects.json"),
    raw = Buffer.from([255, 0, 123]);
  await fs.writeFile(indexPath, raw);
  const catalog = await o.projects.list();
  expect(catalog.projects).toMatchObject([{ health: "unindexed" }]);
  expect(catalog.issues).toHaveLength(1);
  await expect(create(o.projects)).rejects.toMatchObject({
    code: "CANVAS_INDEX_INVALID",
  });
  expect(await fs.readFile(indexPath)).toEqual(raw);
  await o.projects.rebuild("rebuild", catalog.revision, signal());
  const backups = await fs.readdir(path.join(root, "canvases/backups"));
  expect(
    await fs.readFile(
      path.join(
        root,
        "canvases/backups",
        backups.find((name) => name.startsWith("index-rebuild"))!
      )
    )
  ).toEqual(raw);
  const meta = path.join(projectPath(id), ".canvas.json"),
    broken = Buffer.from("{broken\r\n");
  await fs.writeFile(meta, broken);
  const snapshot = await o.projects.read(id);
  expect(snapshot.health).toBe("corrupted");
  await expect(
    o.projects.change(
      "missing-entry",
      {
        canvasId: id,
        expectedRevision: snapshot.revision,
        action: "restore_metadata",
      },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_ENTRY_REQUIRED" });
  await o.projects.change(
    "restore-metadata",
    {
      canvasId: id,
      expectedRevision: snapshot.revision,
      action: "restore_metadata",
      entryFile: "main.html",
    },
    signal()
  );
  expect(JSON.parse(await fs.readFile(meta, "utf8"))).toMatchObject({
    createdAt: a.receipt.metadata!.createdAt,
    entryFile: "main.html",
  });
  const names = await fs.readdir(path.join(root, "canvases/backups"));
  expect(
    await fs.readFile(
      path.join(
        root,
        "canvases/backups",
        names.find((name) => name.startsWith("metadata-"))!
      )
    )
  ).toEqual(broken);
});
it("reports changed recovery bytes and rejects replacement or linked templates without publishing a project", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    snapshot = await o.projects.read(id);
  await o.projects.change(
    "delete",
    { canvasId: id, expectedRevision: snapshot.revision, action: "delete" },
    signal()
  );
  const recycle = path.join(root, "canvases/recycle"),
    operation = (await fs.readdir(recycle))[0];
  await fs.writeFile(
    path.join(recycle, operation, id, "main.html"),
    "external recovery edit"
  );
  expect((await o.projects.list()).recovery[0].canRestore).toBe(false);
  await expect(
    o.projects.restore(
      "restore",
      { operationId: "delete", expectedRevision: "old" },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_RECOVERY_CONFLICT" });
  const original = path.join(builtin, "binary/files/assets");
  await fs.rename(original, original + "-real");
  await fs.symlink(original + "-real", original, "junction");
  expect((await o.projects.listTemplates()).templates).toEqual([]);
});
it("exposes project commands through the production tool service with durable user task receipts", async () => {
  const o = owner(),
    f = createToolFixture(createCanvasFileTool(o.files, o.projects));
  fixtures.push(f);
  const templates = await f.client.query<{
      templates: { key: string; revision: string }[];
    }>("web-canvas", "list_canvas_templates", {}),
    t = templates.templates[0];
  const args = {
    name: "From tool",
    templateKey: t.key,
    templateRevision: t.revision,
  };
  const first = await f.client.execute(
    "web-canvas",
    "create_canvas_project",
    args,
    { operationId: "project-op" }
  );
  expect(
    await f.client.execute("web-canvas", "create_canvas_project", args, {
      operationId: "project-op",
    })
  ).toEqual(first);
  expect((await o.projects.list()).projects).toHaveLength(1);
});

it("publishes checkpoint commits once, retains complete pre-operation bytes and restores both Git and working files", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    base = projectPath(id);
  await fs.writeFile(path.join(base, "main.html"), "new text");
  await fs.unlink(path.join(base, "assets/test.bin"));
  await fs.writeFile(path.join(base, "new.bin"), Buffer.from([5, 0, 255]));
  const snapshot = await o.projects.read(id),
    input = {
      canvasId: id,
      expectedRevision: snapshot.revision,
      action: "commit" as const,
      message: "new checkpoint",
    };
  const receipt = await o.projects.checkpoint("commit", input, signal());
  expect(await o.projects.checkpoint("commit", input, signal())).toEqual(
    receipt
  );
  expect(await git.log({ fs: nodeFs, dir: base })).toHaveLength(2);
  expect(await o.projects.gitStatus(id)).toEqual([]);
  expect(await fs.readFile(path.join(base, "new.bin"))).toEqual(
    Buffer.from([5, 0, 255])
  );
  const recovery = (await o.projects.list()).recovery.find(
    (item) => item.operationId === "commit"
  )!;
  expect(recovery).toMatchObject({ status: "checkpoint", canRestore: true });
  await o.projects.restore(
    "restore-commit",
    { operationId: "commit", expectedRevision: recovery.revision! },
    signal()
  );
  expect(await git.log({ fs: nodeFs, dir: base })).toHaveLength(1);
  expect(await fs.readFile(path.join(base, "main.html"), "utf8")).toBe(
    "new text"
  );
  expect(await o.projects.gitStatus(id)).toHaveLength(3);
  expect((await o.projects.list()).recovery).toMatchObject([
    { operationId: "restore-commit", canRestore: true },
  ]);
});
it("discards into a private checkpoint and lets users restore uncommitted text, deletions and new binary files", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    base = projectPath(id);
  await fs.writeFile(path.join(base, "main.html"), "uncommitted");
  await fs.unlink(path.join(base, "assets/test.bin"));
  await fs.writeFile(path.join(base, "new.bin"), Buffer.from([5, 0, 255]));
  const snapshot = await o.projects.read(id);
  await o.projects.checkpoint(
    "discard",
    { canvasId: id, expectedRevision: snapshot.revision, action: "discard" },
    signal()
  );
  expect(await o.projects.gitStatus(id)).toEqual([]);
  expect(await fs.readFile(path.join(base, "main.html"), "utf8")).toContain(
    "<img"
  );
  await expect(fs.readFile(path.join(base, "new.bin"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const recovery = (await o.projects.list()).recovery[0];
  await o.projects.restore(
    "restore-discard",
    { operationId: "discard", expectedRevision: recovery.revision! },
    signal()
  );
  expect(await fs.readFile(path.join(base, "main.html"), "utf8")).toBe(
    "uncommitted"
  );
  expect(await fs.readFile(path.join(base, "new.bin"))).toEqual(
    Buffer.from([5, 0, 255])
  );
  await expect(
    fs.readFile(path.join(base, "assets/test.bin"))
  ).rejects.toMatchObject({ code: "ENOENT" });
});
it("retains both sides of an interrupted directory swap and restores the original without replaying a Git commit", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    base = projectPath(id);
  await fs.writeFile(path.join(base, "main.html"), "keep draft");
  const snapshot = await o.projects.read(id),
    rename = fs.rename.bind(fs),
    fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to) === base && String(from).includes("staging"))
        throw new Error("swap interrupted");
      return rename(from, to);
    });
  await expect(
    o.projects.checkpoint(
      "swap",
      { canvasId: id, expectedRevision: snapshot.revision, action: "commit" },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_PROJECT_IO" });
  fault.mockRestore();
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  const next = owner(),
    recovery = (await next.projects.list()).recovery[0];
  expect(recovery).toMatchObject({ status: "interrupted", canRestore: true });
  await expect(fs.readFile(path.join(base, "main.html"))).rejects.toMatchObject(
    { code: "ENOENT" }
  );
  await next.projects.restore(
    "recover-swap",
    { operationId: "swap", expectedRevision: recovery.revision! },
    signal()
  );
  expect(await fs.readFile(path.join(base, "main.html"), "utf8")).toBe(
    "keep draft"
  );
  expect(await git.log({ fs: nodeFs, dir: base })).toHaveLength(1);
});
it("drains cancellation after the first directory publication and recognizes a published checkpoint after an unconfirmed crash", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    base = projectPath(id);
  await fs.writeFile(path.join(base, "main.html"), "saved draft");
  const snapshot = await o.projects.read(id),
    controller = new AbortController(),
    rename = fs.rename.bind(fs),
    hook = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      const result = await rename(from, to);
      if (String(from) === base) controller.abort();
      return result;
    });
  const input = {
    canvasId: id,
    expectedRevision: snapshot.revision,
    action: "commit" as const,
  };
  const receipt = await o.projects.checkpoint(
    "drain",
    input,
    controller.signal
  );
  hook.mockRestore();
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  const { openSessionDatabase } = await import("../chat/database"),
    db = await openSessionDatabase(
      path.join(root, "backend/canvas-projects.sqlite")
    );
  db.prepare(
    "UPDATE canvas_project_operations SET status='prepared',receipt_json=NULL WHERE id=?"
  ).run("drain");
  db.close();
  const next = owner();
  expect(await next.projects.checkpoint("drain", input, signal())).toEqual(
    receipt
  );
  expect(await git.log({ fs: nodeFs, dir: base })).toHaveLength(2);
});
it("rejects an external Git lock and same-byte working publication against a fixed checkpoint version", async () => {
  const o = owner(),
    a = await create(o.projects),
    id = a.receipt.canvasId,
    base = projectPath(id);
  await fs.writeFile(path.join(base, "main.html"), "draft");
  const snapshot = await o.projects.read(id);
  await fs.writeFile(path.join(base, "main.html.new"), "draft");
  await fs.rename(
    path.join(base, "main.html.new"),
    path.join(base, "main.html")
  );
  await expect(
    o.projects.checkpoint(
      "stale",
      { canvasId: id, expectedRevision: snapshot.revision, action: "discard" },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_PROJECT_CONFLICT" });
  await fs.writeFile(path.join(base, ".git/index.lock"), "external");
  const locked = await o.projects.read(id);
  await expect(
    o.projects.checkpoint(
      "locked",
      { canvasId: id, expectedRevision: locked.revision, action: "commit" },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_GIT_LOCKED" });
  expect(await fs.readFile(path.join(base, "main.html"), "utf8")).toBe("draft");
});

it("recovers an accepted project receipt when task cancellation arrives after physical publication", async () => {
  const o = owner(),
    f = createToolFixture(createCanvasFileTool(o.files, o.projects));
  fixtures.push(f);
  const { createBackendCanvasProjectsClient } =
      await import("../../shared/canvas/project-client"),
    client = createBackendCanvasProjectsClient(f.client);
  const t = (await client.templates()).templates[0],
    args = {
      name: "Late cancel",
      templateKey: t.key,
      templateRevision: t.revision,
    };
  let taskId = "";
  const rename = fs.rename.bind(fs),
    hook = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      const result = await rename(from, to);
      if (
        (String(from).includes("staging") &&
          String(to).includes("projects/cp_")) ||
        (String(from).includes("staging") &&
          String(to).includes("projects\\cp_"))
      ) {
        await f.runtime.cancel(taskId);
      }
      return result;
    });
  taskId = (
    await f.client.submit({
      operationId: "late-cancel",
      toolId: "web-canvas",
      method: "create_canvas_project",
      args,
    })
  ).id;
  const receipt = await client.execute(
    "create_canvas_project",
    args,
    "late-cancel"
  );
  hook.mockRestore();
  expect(receipt.metadata?.name).toBe("Late cancel");
  expect((await f.client.read(taskId)).snapshot.status).toBe("cancelled");
  expect(
    await client.execute("create_canvas_project", args, "late-cancel")
  ).toEqual(receipt);
  expect((await client.list()).projects).toHaveLength(1);
});
