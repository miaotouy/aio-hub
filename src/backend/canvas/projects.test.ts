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

it("keeps a branch draft through restart and publishes both rounds on the current dirty project without committing", async () => {
  const first = owner(),
    {
      receipt: { canvasId },
    } = await create(first.projects),
    base = projectPath(canvasId);
  const target = path.join(base, "main.html");
  await fs.writeFile(target, "blue 32");
  const original = await first.files.read(canvasId, "main.html");
  const edit = {
    canvasId,
    owner: "branch",
    runId: "first",
    path: "main.html",
    expectedRevision: original.revision,
  };
  await first.files.editDraft(edit, () => "blue 44", signal());
  await first.files.editDraft(
    { ...edit, path: "css/new.css", expectedRevision: undefined },
    () => "body{}",
    signal()
  );
  const [initial] = await first.files.finishDrafts("branch", "first");
  expect(initial.paths).toEqual(["css/new.css", "main.html"]);
  await first.files.close();
  await first.projects.close();
  owners.splice(owners.indexOf(first), 1);
  const { files, projects } = owner();
  const f = createToolFixture(createCanvasFileTool(files, projects));
  fixtures.push(f);
  await f.ready;
  const step = {
    canvasId,
    canvasDraftOwner: "branch",
    visualPreviewRunId: "second",
  };
  const agent = (name: string, args: Record<string, string>, settings = step) =>
    f.registry.execute(
      "web-canvas",
      name,
      args,
      {
        signal: signal(),
        taskId: crypto.randomUUID(),
        settings,
        agent: {
          id: "agent",
          revision: 1,
          knowledgeAccess: {
            enabled: false,
            allowedLibraryIds: [],
            allowSearchAll: false,
            allowDocumentRead: false,
            allowResearch: false,
          },
        },
        reportProgress() {},
        async requestApproval() {
          throw new Error("unexpected step approval");
        },
      },
      "agent"
    );
  const current = (await agent("read_canvas_file", { path: "main.html" })) as {
    content: string;
    revision: string;
  };
  expect(current.content).toBe("1 | blue 44");
  expect(
    await agent("read_canvas_file", { path: "main.html", source: "project" })
  ).toMatchObject({ content: "1 | blue 32" });
  expect(await agent("list_canvas_files", {})).toContainEqual(
    expect.objectContaining({
      path: "css",
      children: [expect.objectContaining({ path: "css/new.css" })],
    })
  );
  expect(
    await f.registry.getExtraPromptContext("web-canvas", step, signal())
  ).toContain("css/new.css");
  await expect(
    agent(
      "read_canvas_file",
      { path: "main.html", canvasDraftOwner: "branch" },
      { ...step, canvasDraftOwner: "other" }
    )
  ).rejects.toMatchObject({ code: "CANVAS_DRAFT_BUSY" });
  await expect(files.previewState(canvasId, "other")).rejects.toMatchObject({
    code: "CANVAS_DRAFT_BUSY",
  });
  await expect(
    files.editDraft({ ...edit, owner: "other" }, () => "other", signal())
  ).rejects.toMatchObject({ code: "CANVAS_DRAFT_BUSY" });
  expect(await files.finishDrafts("branch", "second")).toEqual([]);
  expect((await files.state(canvasId)).draft).toEqual(initial);
  await agent("apply_canvas_diff", {
    path: "main.html",
    search: "blue 44",
    replace: "blue 48",
    expectedRevision: current.revision,
  });
  const state = await files.previewState(canvasId, "branch");
  expect(state.preview).toEqual({
    "main.html": "blue 48",
    "css/new.css": "body{}",
  });
  expect((await files.state(canvasId, "project")).preview).toEqual({});
  expect(state.draft).toMatchObject({ id: initial.id, status: "editing" });
  const decision = {
    canvasId,
    draftId: initial.id,
    expectedRevision: state.draft!.revision,
  };
  await expect(
    projects.acceptDraft("early", decision, signal())
  ).rejects.toMatchObject({ code: "CANVAS_DRAFT_EDITING" });
  expect(await files.finishDrafts("branch", "first")).toEqual([]);
  await files.finishDrafts("branch", "second");
  await expect(
    projects.acceptDraft(
      "old",
      { ...decision, expectedRevision: initial.revision },
      signal()
    )
  ).rejects.toMatchObject({ code: "CANVAS_DRAFT_STALE" });
  const review = await f.client.query("web-canvas", "read_canvas_draft", {
    canvasId,
    draftId: initial.id,
  });
  expect(review).toMatchObject({
    status: "ready",
    changes: [
      { before: { content: null }, after: "body{}" },
      { before: original, after: "blue 48" },
    ],
  });
  expect(await fs.readFile(target, "utf8")).toBe("blue 32");
  await fs.writeFile(path.join(base, "lyrics.txt"), "outside");
  await f.client.execute("web-canvas", "accept_canvas_draft", decision);
  expect((await files.state(canvasId)).draft).toBeUndefined();
  expect(await fs.readFile(target, "utf8")).toBe("blue 48");
  expect(await fs.readFile(path.join(base, "css/new.css"), "utf8")).toBe(
    "body{}"
  );
  expect(await fs.readFile(path.join(base, "lyrics.txt"), "utf8")).toBe(
    "outside"
  );
  expect(await git.log({ fs: nodeFs, dir: base })).toHaveLength(1);
});

it("holds the whole batch on occupied paths, rebases against the inspected original and restores the pre-swap project", async () => {
  const { files, projects } = owner(),
    {
      receipt: { canvasId },
    } = await create(projects),
    base = projectPath(canvasId);
  const input = { canvasId, owner: "a", runId: "run", path: "new.css" };
  const first = await files.editDraft(input, () => "draft", signal());
  await files.editDraft(
    { ...input, path: "other.js" },
    () => "script",
    signal()
  );
  const [summary] = await files.finishDrafts("a", "run");
  const decision = {
    canvasId,
    draftId: summary.id,
    expectedRevision: summary.revision,
  };
  const css = path.join(base, input.path);
  await fs.writeFile(css, "outside");
  expect((await files.state(canvasId)).draft?.conflicts).toEqual([input.path]);
  await expect(
    projects.acceptDraft("conflict", decision, signal())
  ).rejects.toMatchObject({ code: "CANVAS_DRAFT_CONFLICT" });
  expect((await files.read(canvasId, "other.js")).content).toBeNull();
  const rebase = {
    ...input,
    expectedRevision: first.file.revision,
    rebaseRevision: (await files.read(canvasId, input.path)).revision,
    runId: "merge",
  };
  await fs.writeFile(css, "latest");
  await expect(
    files.editDraft(rebase, () => "bad", signal())
  ).rejects.toMatchObject({ code: "CANVAS_FILE_CONFLICT" });
  const latest = await files.read(canvasId, input.path);
  await files.editDraft(
    { ...rebase, rebaseRevision: latest.revision },
    (v) => v + " merged",
    signal()
  );
  const [ready] = await files.finishDrafts("a", "merge");
  expect(ready.conflicts).toEqual([]);
  expect((await files.readDraft(canvasId, ready.id)).changes[0].before).toEqual(
    latest
  );
  const accepted = { ...decision, expectedRevision: ready.revision };
  const receipt = await projects.acceptDraft("publish", accepted, signal());
  expect(await projects.acceptDraft("publish", accepted, signal())).toEqual(
    receipt
  );
  expect(await fs.readFile(css, "utf8")).toBe("latest merged");
  const recovery = (await projects.list()).recovery.find(
    (item) => item.operationId === "publish"
  )!;
  await projects.restore(
    "undo",
    { operationId: "publish", expectedRevision: recovery.revision! },
    signal()
  );
  expect(await fs.readFile(css, "utf8")).toBe("latest");
  expect((await files.read(canvasId, "other.js")).content).toBeNull();
});

it("retains the review across an interrupted swap and permits retry after restoring the old project", async () => {
  const o = owner(),
    {
      receipt: { canvasId },
    } = await create(o.projects);
  const base = projectPath(canvasId);
  await o.files.editDraft(
    { canvasId, owner: "branch", runId: "run", path: "app.js" },
    () => "pending",
    signal()
  );
  const [ready] = await o.files.finishDrafts("branch", "run");
  const decision = {
    canvasId,
    draftId: ready.id,
    expectedRevision: ready.revision,
  };
  const rename = fs.rename.bind(fs);
  const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to) === base && String(from).includes("staging"))
      throw new Error("swap interrupted");
    return rename(from, to);
  });
  await expect(
    o.projects.acceptDraft("partial", decision, signal())
  ).rejects.toMatchObject({ code: "CANVAS_PROJECT_IO" });
  fault.mockRestore();
  await o.files.close();
  await o.projects.close();
  owners.splice(owners.indexOf(o), 1);
  const { files, projects } = owner();
  const recovery = (await projects.list()).recovery[0];
  expect(await projects.receipt("partial")).toBeNull();
  expect(recovery).toMatchObject({
    operationId: "partial",
    status: "interrupted",
    canRestore: true,
  });
  await projects.restore(
    "restore",
    { operationId: "partial", expectedRevision: recovery.revision! },
    signal()
  );
  expect((await files.read(canvasId, "app.js")).content).toBeNull();
  expect((await files.state(canvasId)).draft).toEqual(ready);
  await projects.acceptDraft("retry", decision, signal());
  expect((await files.read(canvasId, "app.js")).content).toBe("pending");
});
