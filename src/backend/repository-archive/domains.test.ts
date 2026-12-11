// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SessionRepository } from "../chat/repository";
import { BackendToolRegistry } from "../tools/registry";
import { BackendToolRuntime } from "../tools/runtime";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import { CanvasFiles } from "../canvas/files";
import { CanvasProjects } from "../canvas/projects";
import { CanvasRuntime } from "../canvas/runtime";
import { WorldbooksRepository } from "../worldbooks/repository";
import { TranscriptionJournal } from "../chat/transcription-journal";
import { RepositoryArchives } from "./runtime";
import {
  REPOSITORY_DOMAIN_PATHS,
  type RepositoryDomainFiles,
} from "../../shared/runtime/repository-archive";
import type { SessionDocument } from "../../shared/runtime/sessions";

// Protect archive-visible content, operation identity, atomic restoration and owner lifetime.
let directory: string;
const owners: Owner[] = [];
const canvasId = "cp_20261109_abc123",
  fingerprint = "a".repeat(64);
const document: SessionDocument = {
  id: "session",
  name: "Saved",
  createdAt: "2026-11-09",
  updatedAt: "2026-11-09",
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
      role: "system",
      status: "complete",
      content: textMessageParts("Saved body"),
    },
  },
};
const content = (text: string) => ({
  entries: {
    "0": {
      uid: 0,
      key: ["key"],
      keysecondary: [],
      content: text,
      constant: true,
      selective: false,
      order: 100,
      position: 0,
      disable: false,
      probability: 100,
      depth: 4,
    },
  },
});
function query(
  root: string,
  file: string,
  sql: string,
  ...values: (string | number | null)[]
) {
  const db = new DatabaseSync(path.join(root, file));
  try {
    return db.prepare(sql).all(...values);
  } finally {
    db.close();
  }
}
async function owner(
  name: string,
  disabled = false,
  leaseMs?: number
): Promise<Owner> {
  const root = path.join(directory, name);
  await fs.mkdir(root, { recursive: true });
  const sessions = new SessionRepository(root),
    tools = new BackendToolRuntime(
      new BackendToolRegistry({ debug() {}, info() {}, warn() {}, error() {} }),
      new NodeToolRuntimeStorage(root)
    );
  await tools.initialize();
  const files = new CanvasFiles(root),
    projects = new CanvasProjects(root, files),
    runtime = new CanvasRuntime(root, files),
    books = new WorldbooksRepository(root),
    journal = new TranscriptionJournal(root);
  if (disabled) {
    await projects.close();
    await runtime.close();
    await files.close();
  }
  const archives = new RepositoryArchives(
    sessions,
    tools,
    undefined,
    undefined,
    undefined,
    leaseMs
  );
  archives.registerFileScope((action) =>
    runtime.archiveScope(() => files.archiveScope(action))
  );
  archives.registerDomains(
    files.repositoryDomain(),
    projects.repositoryDomain(),
    runtime.repositoryDomain(),
    books.repositoryDomain(),
    journal.repositoryDomain((action) => action())
  );
  const instance = {
    root,
    sessions,
    tools,
    files,
    projects,
    runtime,
    books,
    journal,
    archives,
  };
  owners.push(instance);
  return instance;
}
interface Owner {
  root: string;
  sessions: SessionRepository;
  tools: BackendToolRuntime;
  files: CanvasFiles;
  projects: CanvasProjects;
  runtime: CanvasRuntime;
  books: WorldbooksRepository;
  journal: TranscriptionJournal;
  archives: RepositoryArchives;
}
async function book(o: Owner, text: string, operationId = "create-book") {
  const previous = await o.books.read("book").catch(() => undefined);
  return o.books.write({
    operationId,
    changes: [
      {
        id: "book",
        expectedRevision: previous?.revision ?? null,
        metadata: { name: "Book" },
        content: content(text),
      },
    ],
  });
}
async function seed(o: Owner) {
  await o.files.initialize();
  await o.projects.initialize();
  await o.runtime.initialize();
  await o.sessions.save({
    operationId: "save",
    expectedRevision: null,
    session: document,
  });
  await book(o, "source");
  // Initialize all owners through their public snapshot preparation, then seed in-flight archive records.
  const init = await o.archives.export(crypto.randomUUID());
  await o.archives.release(init.id);
  query(
    o.root,
    REPOSITORY_DOMAIN_PATHS.canvasFiles,
    `INSERT INTO canvas_candidates VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    "candidate",
    "candidate",
    canvasId,
    "index.html",
    fingerprint,
    "pending",
    JSON.stringify({
      canvasId,
      path: "index.html",
      revision: "old",
      content: "old",
    }),
    "candidate text",
    Date.now(),
    null,
    null
  );
  query(
    o.root,
    REPOSITORY_DOMAIN_PATHS.canvasProjects,
    `INSERT INTO canvas_project_operations VALUES(?,?,?,?,?,?,?,?)`,
    "project-operation",
    fingerprint,
    "prepared",
    canvasId,
    "Saved project",
    JSON.stringify({
      canvasId,
      name: "Saved project",
      kind: "create",
      indexBefore: "old",
      indexAfter: "",
      receipt: { canvasId, deleted: false },
    }),
    null,
    null
  );
  const projectPath = path.join(o.root, "canvases/projects", canvasId);
  await fs.mkdir(projectPath, { recursive: true });
  await fs.writeFile(
    path.join(projectPath, ".canvas.json"),
    JSON.stringify({
      id: canvasId,
      name: "Saved project",
      entryFile: "index.html",
    })
  );
  await fs.writeFile(path.join(projectPath, "index.html"), "old");
  await o.runtime.begin({
    id: "preview",
    owner: "window",
    generation: 1,
    canvasId,
    revision: (await o.files.state(canvasId)).revision,
  });
  query(
    o.root,
    REPOSITORY_DOMAIN_PATHS.canvasRuntime,
    `INSERT INTO canvas_runtime_errors VALUES(?,?,?,?,?,?)`,
    "error",
    "preview",
    fingerprint,
    JSON.stringify({ level: "error", message: "Saved error" }),
    Date.now(),
    0
  );
  query(
    o.root,
    REPOSITORY_DOMAIN_PATHS.transcription,
    `INSERT INTO transcription_tasks VALUES(?,?,?,?,?)`,
    "job",
    "job-operation",
    "asset",
    "queued",
    JSON.stringify({
      id: "job",
      operationId: "job-operation",
      assetId: "asset",
      status: "queued",
      revision: 0,
      createdAt: Date.now(),
      attempts: 0,
      fingerprint,
      config: { maxConcurrentTasks: 1 },
    })
  );
}
async function transfer(source: Owner, target: Owner) {
  const snapshot = await source.archives.export(crypto.randomUUID()),
    id = crypto.randomUUID();
  const sessions = `llm-chat/session-transfer/${id}.sqlite`,
    tools = `backend/tool-transfer/${id}.sqlite`,
    domains: RepositoryDomainFiles = {};
  try {
    const copies = [
      [snapshot.sessions, sessions],
      [snapshot.tools, tools],
    ];
    for (const [key, file] of Object.entries(snapshot.domains ?? {})) {
      const relative = `backend/repository-transfer/${id}-${key}.sqlite`;
      domains[key as keyof RepositoryDomainFiles] = relative;
      copies.push([file!, relative]);
    }
    for (const [from, to] of copies) {
      await fs.mkdir(path.dirname(path.join(target.root, to)), {
        recursive: true,
      });
      await fs.copyFile(from, path.join(target.root, to));
    }
  } finally {
    await source.archives.release(snapshot.id);
  }
  return { operationId: id, sessions, tools, domains, merge: false };
}
async function closeOwner(o: Owner) {
  await o.archives.shutdown();
  await o.tools.shutdown();
  await o.sessions.close();
  await o.books.shutdown();
  await o.journal.close();
  await o.projects.close();
  await o.runtime.close();
  await o.files.close();
}
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "aio-domain-archive-"));
});
afterEach(async () => {
  for (const o of owners.splice(0).reverse()) {
    await closeOwner(o);
  }
  vi.restoreAllMocks();
  if (
    path.dirname(directory) !== os.tmpdir() ||
    !path.basename(directory).startsWith("aio-domain-archive-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(directory, { recursive: true, force: true });
});
it("restores all domain content, interrupts imported work, retains local receipts and freezes files until finish", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await seed(source);
  await book(target, "local", "local-create");
  const old = await target.books.read("book"),
    command = await transfer(source, target);
  const receipt = await target.archives.import({ ...command, hold: true });
  expect(receipt.sessionCount).toBe(1);
  let edited = false;
  const edit = target.files.exclusive(async () => {
    edited = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(edited).toBe(false);
  await target.archives.finishImport(command.operationId);
  await edit;
  expect(edited).toBe(true);
  const restored = await target.books.read("book");
  expect(restored.content).toEqual(content("source"));
  expect(restored.revision).not.toBe(old.revision);
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.worldbooks,
      "SELECT id FROM worldbook_operations"
    ).map((row) => row.id)
  ).toEqual(expect.arrayContaining(["local-create", "create-book"]));
  expect(await target.files.candidate("candidate")).toMatchObject({
    status: "interrupted",
    after: "candidate text",
  });
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.canvasProjects,
      "SELECT status FROM canvas_project_operations"
    )[0].status
  ).toBe("interrupted");
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.canvasRuntime,
      "SELECT active FROM canvas_preview_sessions"
    )[0].active
  ).toBe(0);
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.canvasRuntime,
      "SELECT payload FROM canvas_runtime_errors"
    )
  ).toHaveLength(1);
  expect(await target.journal.get("job")).toMatchObject({
    status: "interrupted",
    revision: 1,
  });
  for (const file of Object.values(REPOSITORY_DOMAIN_PATHS))
    expect(
      query(target.root, file, "PRAGMA journal_mode")[0].journal_mode
    ).toBe("wal");
  for (const relative of [
    command.sessions,
    command.tools,
    ...Object.values(command.domains),
  ])
    await fs.unlink(path.join(target.root, relative!));
  expect(await target.archives.import({ ...command, hold: true })).toEqual(
    receipt
  );
  await target.archives.finishImport(command.operationId);
});
it("rejects a conflicting imported identity without changing any domain or session", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await seed(source);
  await book(target, "local", "local-create");
  const setup = await target.archives.export(crypto.randomUUID());
  await target.archives.release(setup.id);
  query(
    target.root,
    REPOSITORY_DOMAIN_PATHS.transcription,
    `INSERT INTO transcription_tasks VALUES(?,?,?,?,?)`,
    "job",
    "job-operation",
    "asset",
    "completed",
    JSON.stringify({ fingerprint: "b".repeat(64) })
  );
  const before = await target.books.read("book");
  await expect(
    target.archives.import(await transfer(source, target))
  ).rejects.toMatchObject({ code: "REPOSITORY_OPERATION_CONFLICT" });
  expect(await target.books.read("book")).toEqual(before);
  expect((await target.sessions.list()).sessions).toHaveLength(0);
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.canvasFiles,
      "SELECT * FROM canvas_candidates"
    )
  ).toHaveLength(0);
});
it("captures and restores a disabled canvas without starting its runtime", async () => {
  const source = await owner("source"),
    target = await owner("disabled", true);
  await seed(source);
  await target.archives.import(await transfer(source, target));
  const snapshot = await target.archives.export(crypto.randomUUID());
  expect(
    query(
      path.dirname(snapshot.domains!.canvasFiles!),
      path.basename(snapshot.domains!.canvasFiles!),
      "SELECT status FROM canvas_candidates"
    )[0].status
  ).toBe("interrupted");
  await target.archives.release(snapshot.id);
  await expect(target.files.initialize()).rejects.toMatchObject({
    code: "CANVAS_STOPPED",
  });
  await expect(
    target.runtime.begin({
      id: "later",
      owner: "window",
      generation: 1,
      canvasId,
      revision: "r",
    })
  ).rejects.toMatchObject({ code: "CANVAS_STOPPED" });
});
it("expires abandoned file freezes and reports a failed archive completion", async () => {
  const source = await owner("source"),
    target = await owner("target", false, 50);
  await seed(source);
  const snapshot = await target.archives.export(crypto.randomUUID());
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect(target.archives.release(snapshot.id)).rejects.toMatchObject({
    code: "REPOSITORY_LEASE_EXPIRED",
  });
  await target.files.exclusive(async () => {});
  const command = await transfer(source, target);
  await target.archives.import({ ...command, hold: true });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect(
    target.archives.finishImport(command.operationId)
  ).rejects.toMatchObject({ code: "REPOSITORY_LEASE_EXPIRED" });
  await target.files.exclusive(async () => {});
});

it("captures all registered WAL domains in the same turn as sessions and tools", async () => {
  const source = await owner("source");
  await seed(source);
  const prepare = source.sessions.prepareSnapshot.bind(source.sessions);
  vi.spyOn(source.sessions, "prepareSnapshot").mockImplementation(async () => {
    const prepared = await prepare();
    return {
      ...prepared,
      write() {
        prepared.write();
        queueMicrotask(() => {
          query(
            source.root,
            REPOSITORY_DOMAIN_PATHS.canvasFiles,
            "UPDATE canvas_candidates SET after_text='later'"
          );
          query(
            source.root,
            REPOSITORY_DOMAIN_PATHS.canvasProjects,
            "UPDATE canvas_project_operations SET name='later'"
          );
          query(
            source.root,
            REPOSITORY_DOMAIN_PATHS.canvasRuntime,
            "UPDATE canvas_runtime_errors SET payload=?",
            JSON.stringify({ level: "error", message: "later" })
          );
          query(
            source.root,
            REPOSITORY_DOMAIN_PATHS.worldbooks,
            "UPDATE worldbooks SET metadata_json=json_set(metadata_json,'$.name','later')"
          );
          query(
            source.root,
            REPOSITORY_DOMAIN_PATHS.transcription,
            "UPDATE transcription_tasks SET body_json=json_set(body_json,'$.attempts',99)"
          );
        });
      },
    };
  });
  const snapshot = await source.archives.export(crypto.randomUUID());
  const read = (key: keyof RepositoryDomainFiles, sql: string) =>
    query(
      path.dirname(snapshot.domains![key]!),
      path.basename(snapshot.domains![key]!),
      sql
    )[0];
  expect(
    read("canvasFiles", "SELECT after_text FROM canvas_candidates").after_text
  ).toBe("candidate text");
  expect(
    read("canvasProjects", "SELECT name FROM canvas_project_operations").name
  ).toBe("Saved project");
  expect(
    JSON.parse(
      String(
        read("canvasRuntime", "SELECT payload FROM canvas_runtime_errors")
          .payload
      )
    ).message
  ).toBe("Saved error");
  expect(
    JSON.parse(
      String(
        read("worldbooks", "SELECT metadata_json FROM worldbooks").metadata_json
      )
    ).name
  ).toBe("Book");
  expect(
    JSON.parse(
      String(
        read("transcription", "SELECT body_json FROM transcription_tasks")
          .body_json
      )
    ).attempts
  ).toBe(0);
  await source.archives.release(snapshot.id);
});
it("recovers all seven databases after Bun exits inside the shared transaction", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await seed(source);
  await book(target, "local", "local-create");
  await target.sessions.save({
    operationId: "local-save",
    expectedRevision: null,
    session: { ...document, name: "Local" },
  });
  const init = await target.archives.export(crypto.randomUUID());
  await target.archives.release(init.id);
  const command = await transfer(source, target);
  await closeOwner(target);
  owners.splice(owners.indexOf(target), 1);
  const { spawn } = await import("node:child_process"),
    { fileURLToPath, pathToFileURL } = await import("node:url");
  const module = (relative: string) =>
    JSON.stringify(
      pathToFileURL(fileURLToPath(new URL(relative, import.meta.url))).href
    );
  const script = path.join(directory, "crash-domains.mjs");
  await fs.writeFile(
    script,
    [
      `import {SessionRepository} from ${module("../chat/repository.ts")};`,
      `import {BackendToolRuntime} from ${module("../tools/runtime.ts")};`,
      `import {BackendToolRegistry} from ${module("../tools/registry.ts")};`,
      `import {NodeToolRuntimeStorage} from ${module("../tools/node-storage.ts")};`,
      `import {CanvasFiles} from ${module("../canvas/files.ts")};`,
      `import {CanvasProjects} from ${module("../canvas/projects.ts")};`,
      `import {CanvasRuntime} from ${module("../canvas/runtime.ts")};`,
      `import {WorldbooksRepository} from ${module("../worldbooks/repository.ts")};`,
      `import {TranscriptionJournal} from ${module("../chat/transcription-journal.ts")};`,
      `import {RepositoryArchives} from ${module("./runtime.ts")};`,
      `const root=${JSON.stringify(target.root)},command=${JSON.stringify(command)};`,
      `const sessions=new SessionRepository(root),tools=new BackendToolRuntime(new BackendToolRegistry({debug(){},info(){},warn(){},error(){}}),new NodeToolRuntimeStorage(root));await tools.initialize();`,
      `const files=new CanvasFiles(root),projects=new CanvasProjects(root,files),runtime=new CanvasRuntime(root,files),books=new WorldbooksRepository(root),journal=new TranscriptionJournal(root),archives=new RepositoryArchives(sessions,tools);`,
      `await projects.close();await runtime.close();await files.close();archives.registerFileScope(action=>runtime.archiveScope(()=>files.archiveScope(action)));`,
      `const domain=journal.repositoryDomain(action=>action());`,
      `archives.registerDomains(files.repositoryDomain(),projects.repositoryDomain(),runtime.repositoryDomain(),books.repositoryDomain(),{...domain,withRestore(relative,merge,action){return domain.withRestore(relative,merge,participant=>action({...participant,prepare(db,from,to){const apply=participant.prepare(db,from,to);return ()=>{apply();process.exit(73);};}}));}});`,
      `const snapshot=await archives.export(crypto.randomUUID());await archives.release(snapshot.id);await archives.import(command);`,
    ].join("\n"),
    "utf8"
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (bytes) => {
    output += bytes;
  });
  child.stderr.on("data", (bytes) => {
    output += bytes;
  });
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(exit, output).toBe(73);
  const reopened = await owner("target");
  expect((await reopened.sessions.get("session"))?.index.name).toBe("Local");
  expect((await reopened.books.read("book")).content).toEqual(content("local"));
  expect(
    query(
      reopened.root,
      REPOSITORY_DOMAIN_PATHS.canvasFiles,
      "SELECT * FROM canvas_candidates"
    )
  ).toHaveLength(0);
  expect(
    query(
      reopened.root,
      REPOSITORY_DOMAIN_PATHS.canvasProjects,
      "SELECT * FROM canvas_project_operations"
    )
  ).toHaveLength(0);
  expect(
    query(
      reopened.root,
      REPOSITORY_DOMAIN_PATHS.canvasRuntime,
      "SELECT * FROM canvas_preview_sessions"
    )
  ).toHaveLength(0);
  expect(await reopened.journal.get("job")).toBeUndefined();
  await reopened.archives.import(command);
  expect((await reopened.sessions.get("session"))?.index.name).toBe("Saved");
  expect((await reopened.books.read("book")).content).toEqual(
    content("source")
  );
  expect(await reopened.journal.get("job")).toMatchObject({
    status: "interrupted",
  });
}, 20000);

it("rejects a recovery plan targeting data outside its canvas", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await seed(source);
  await book(target, "local", "local-create");
  const command = await transfer(source, target);
  query(
    target.root,
    command.domains.canvasProjects!,
    "UPDATE canvas_project_operations SET plan_json=?",
    JSON.stringify({
      canvasId,
      name: "Saved project",
      kind: "restore_metadata",
      indexBefore: "old",
      indexAfter: "",
      receipt: { canvasId, deleted: false },
      metadata: {
        path: "backend/tool-runtime.sqlite",
        before: "old",
        after: "bad",
      },
    })
  );
  await expect(target.archives.import(command)).rejects.toMatchObject({
    code: "INVALID_REPOSITORY_ARCHIVE",
  });
  expect((await target.books.read("book")).content).toEqual(content("local"));
  expect((await target.sessions.list()).sessions).toHaveLength(0);
});
it("keeps current worldbook content when merging while importing missing operation history", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await seed(source);
  await book(target, "local", "local-create");
  const before = await target.books.read("book");
  const command = await transfer(source, target);
  await target.archives.import({ ...command, merge: true });
  expect(await target.books.read("book")).toEqual(before);
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.worldbooks,
      "SELECT id FROM worldbook_operations"
    ).map((row) => row.id)
  ).toEqual(expect.arrayContaining(["local-create", "create-book"]));
  expect(await target.journal.get("job")).toMatchObject({
    status: "interrupted",
  });
});

it("archives never-started canvas owners without recovering their pending work", async () => {
  const source = await owner("source"),
    target = await owner("cold");
  await seed(source);
  const { FILES_SCHEMA } = await import("../canvas/archive-database");
  const db = new DatabaseSync(
    path.join(target.root, REPOSITORY_DOMAIN_PATHS.canvasFiles)
  );
  try {
    db.exec(FILES_SCHEMA);
  } finally {
    db.close();
  }
  query(
    target.root,
    REPOSITORY_DOMAIN_PATHS.canvasFiles,
    "INSERT INTO canvas_candidates VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    "cold-candidate",
    "cold-candidate",
    canvasId,
    "index.html",
    fingerprint,
    "pending",
    JSON.stringify({
      canvasId,
      path: "index.html",
      revision: "old",
      content: "old",
    }),
    "local pending",
    Date.now(),
    null,
    null
  );
  const snapshot = await target.archives.export(crypto.randomUUID());
  const archived = snapshot.domains!.canvasFiles!;
  expect(
    query(
      path.dirname(archived),
      path.basename(archived),
      "SELECT status FROM canvas_candidates WHERE id='cold-candidate'"
    )[0].status
  ).toBe("pending");
  await target.archives.release(snapshot.id);
  await target.archives.import(await transfer(source, target));
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.canvasFiles,
      "SELECT status FROM canvas_candidates WHERE id='cold-candidate'"
    )[0].status
  ).toBe("pending");
  expect(
    query(
      target.root,
      REPOSITORY_DOMAIN_PATHS.canvasFiles,
      "SELECT status FROM canvas_candidates WHERE id='candidate'"
    )[0].status
  ).toBe("interrupted");
  await target.files.initialize();
  expect(await target.files.candidate("cold-candidate")).toMatchObject({
    status: "interrupted",
    after: "local pending",
  });
});

it.each([false, true])(
  "compacts every domain on its owner while preserving retained rows and dormant tools (disabled=%s)",
  async (disabled) => {
    const o = await owner("compact-" + disabled);
    await seed(o);
    if (disabled) {
      await o.projects.close();
      await o.runtime.close();
      await o.files.close();
    }
    const paths = [
      "llm-chat/session-repository.sqlite",
      "backend/tool-runtime.sqlite",
      ...Object.values(REPOSITORY_DOMAIN_PATHS),
    ];
    const records = (relative: string) => {
      const db = new DatabaseSync(path.join(o.root, relative));
      try {
        return db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
          )
          .all()
          .map((row) => ({
            name: row.name,
            rows: db
              .prepare(
                'SELECT * FROM "' + String(row.name).replace(/"/g, '""') + '"'
              )
              .all()
              .map((record) => JSON.stringify(record))
              .sort(),
          }));
      } finally {
        db.close();
      }
    };
    for (const relative of paths) {
      const db = new DatabaseSync(path.join(o.root, relative));
      try {
        db.exec("CREATE TABLE compact_scratch(id TEXT PRIMARY KEY,body TEXT)");
        db.prepare("INSERT INTO compact_scratch VALUES('removed',?)").run(
          "garbage".repeat(160000)
        );
        db.exec("PRAGMA wal_checkpoint(TRUNCATE); DROP TABLE compact_scratch");
      } finally {
        db.close();
      }
    }
    const before = paths.map((relative) => ({
      relative,
      records: records(relative),
    }));
    const usage = await o.archives.storageUsage();
    expect(usage).toHaveLength(paths.length);
    for (const item of usage) {
      expect(item.reusableBytes).toBeGreaterThan(1024 * 1024);
      const result = await o.archives.compactStorage(item.key);
      expect(result.after.reusableBytes).toBe(0);
      expect(result.after.fileBytes + result.after.walBytes).toBeLessThan(
        result.before.fileBytes + result.before.walBytes
      );
    }
    expect(
      paths.map((relative) => ({ relative, records: records(relative) }))
    ).toEqual(before);
  },
  30000
);

it.each([false, true])(
  "retains worldbook import identity through archive restoration (merge=%s)",
  async (merge) => {
    const source = await owner("source"),
      target = await owner("target");
    const input = [{ name: "Imported", content: content("imported") }];
    const receipt = await source.books.importMany("agent-import-book", input);
    const command = await transfer(source, target);
    await target.archives.import({ ...command, merge });
    expect(await target.books.importMany("agent-import-book", input)).toEqual(
      receipt
    );
    expect((await target.books.list()).items).toHaveLength(1);
    await expect(
      target.books.importMany("agent-import-book", [
        { name: "changed", content: content("other") },
      ])
    ).rejects.toMatchObject({ code: "WORLDBOOK_OPERATION_CONFLICT" });
  }
);
it("restores older worldbook archives that predate import receipts", async () => {
  const source = await owner("source"),
    target = await owner("target");
  await book(source, "legacy");
  const command = await transfer(source, target);
  query(
    target.root,
    command.domains.worldbooks!,
    "DROP TABLE worldbook_imports"
  );
  await target.archives.import(command);
  expect((await target.books.read("book")).content).toEqual(content("legacy"));
  const imported = await target.books.importMany("after-restore", [
    { name: "New", content: content("new") },
  ]);
  expect(imported.created).toHaveLength(1);
});
