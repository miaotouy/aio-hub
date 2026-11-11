// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SessionRepository } from "../chat/repository";
import { BackendToolRuntime } from "../tools/runtime";
import { BackendToolRegistry } from "../tools/registry";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import { RepositoryArchives } from "./runtime";
import { RepositorySnapshotLeases, REPOSITORY_SNAPSHOT_ROOT } from "./leases";
import type { RepositorySnapshotLease } from "../../shared/runtime/repository-archive";
import type { SessionDocument } from "../../shared/runtime/sessions";

// Protect ownership across backend death, retained release failures, scoped cleanup and bounded resources.
let directory: string;
interface Owner {
  root: string;
  sessions: SessionRepository;
  tools: BackendToolRuntime;
  storage: NodeToolRuntimeStorage;
  archives: RepositoryArchives;
  leases: RepositorySnapshotLeases;
}
const owners: Owner[] = [];
const stores: RepositorySnapshotLeases[] = [];
const document: SessionDocument = {
  id: "session",
  name: "Accepted",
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
      content: "Saved body",
    },
  },
};
async function owner(name: string, leaseMs?: number): Promise<Owner> {
  const root = path.join(directory, name);
  await fs.mkdir(root, { recursive: true });
  const sessions = new SessionRepository(root),
    storage = new NodeToolRuntimeStorage(root),
    tools = new BackendToolRuntime(
      new BackendToolRegistry({ debug() {}, info() {}, warn() {}, error() {} }),
      storage
    );
  await tools.initialize();
  const leases = new RepositorySnapshotLeases(root),
    archives = new RepositoryArchives(
      sessions,
      tools,
      undefined,
      undefined,
      undefined,
      leaseMs,
      leases
    );
  const instance = { root, sessions, tools, storage, leases, archives };
  owners.push(instance);
  return instance;
}
async function store(name: string) {
  const root = path.join(directory, name);
  await fs.mkdir(root, { recursive: true });
  const leases = new RepositorySnapshotLeases(root);
  stores.push(leases);
  await leases.initialize();
  return { root, leases };
}
const missing = (filename: string) =>
  expect(fs.stat(filename)).rejects.toMatchObject({ code: "ENOENT" });
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "aio-snapshot-leases-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const o of owners.splice(0).reverse()) {
    await o.archives.shutdown();
    await o.tools.shutdown();
    await o.sessions.close();
  }
  for (const s of stores.splice(0).reverse()) await s.close();
  if (
    path.dirname(directory) !== os.tmpdir() ||
    !path.basename(directory).startsWith("aio-snapshot-leases-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(directory, { recursive: true, force: true });
});
it("keeps immutable snapshots through retry and records successful release across owner replacement", async () => {
  const o = await owner("data");
  await o.sessions.save({
    operationId: "save",
    expectedRevision: null,
    session: document,
  });
  const snapshot = await o.archives.export(crypto.randomUUID());
  expect(await o.archives.export(snapshot.id)).toEqual(snapshot);
  expect(snapshot.sessions).toContain(
    path.join(REPOSITORY_SNAPSHOT_ROOT, snapshot.id, "sessions.sqlite")
  );
  if (process.platform !== "win32") {
    expect((await fs.stat(path.dirname(snapshot.sessions))).mode & 0o777).toBe(
      0o700
    );
    expect((await fs.stat(snapshot.sessions)).mode & 0o777).toBe(0o600);
  }
  const wrong = { ...snapshot.lease!, owner: crypto.randomUUID() };
  await expect(o.archives.release(snapshot.id, wrong)).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_CHANGED",
  });
  expect((await fs.stat(snapshot.sessions)).size).toBeGreaterThan(0);
  const released = o.archives.release(snapshot.id, snapshot.lease);
  await expect(o.archives.release(snapshot.id, wrong)).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_CHANGED",
  });
  await released;
  await missing(snapshot.sessions);
  await missing(path.dirname(snapshot.sessions));
  await o.archives.shutdown();
  const next = await owner("data");
  expect(await next.archives.release(snapshot.id, snapshot.lease)).toBeNull();
  expect((await next.sessions.get("session"))?.index.name).toBe("Accepted");
});
async function crash(name: string, phase: "captured" | "prepared") {
  const root = path.join(directory, name);
  await fs.mkdir(root, { recursive: true });
  const id = crypto.randomUUID();
  const module = (relative: string) =>
    JSON.stringify(
      pathToFileURL(fileURLToPath(new URL(relative, import.meta.url))).href
    );
  const script = path.join(directory, name + ".mjs");
  await fs.writeFile(
    script,
    [
      `import {SessionRepository} from ${module("../chat/repository.ts")};`,
      `import {BackendToolRuntime} from ${module("../tools/runtime.ts")};`,
      `import {BackendToolRegistry} from ${module("../tools/registry.ts")};`,
      `import {NodeToolRuntimeStorage} from ${module("../tools/node-storage.ts")};`,
      `import {RepositoryArchives} from ${module("./runtime.ts")};`,
      `import {RepositorySnapshotLeases} from ${module("./leases.ts")};`,
      `const root=${JSON.stringify(root)},id=${JSON.stringify(id)};`,
      `const sessions=new SessionRepository(root);await sessions.save({operationId:"save",expectedRevision:null,session:${JSON.stringify(document)}});`,
      `const tools=new BackendToolRuntime(new BackendToolRegistry({debug(){},info(){},warn(){},error(){}}),new NodeToolRuntimeStorage(root));await tools.initialize();`,
      `const archives=new RepositoryArchives(sessions,tools,undefined,undefined,undefined,undefined,new RepositorySnapshotLeases(root));`,
      phase === "prepared"
        ? `tools.captureRepositories=async()=>{console.log(JSON.stringify({id,root}));process.exit(73);};`
        : "",
      `const snapshot=await archives.export(id);console.log(JSON.stringify(snapshot));process.exit(73);`,
    ].join("\n"),
    "utf8"
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (bytes) => {
    stdout += bytes;
  });
  child.stderr.on("data", (bytes) => {
    stderr += bytes;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(code, stdout + stderr).toBe(73);
  return {
    root,
    id,
    snapshot: JSON.parse(stdout.trim()) as {
      sessions?: string;
      tools?: string;
      lease?: RepositorySnapshotLease;
    },
  };
}
it.each(["captured", "prepared"] as const)(
  "reclaims a real Bun owner's %s files and retains interruption on repeated release",
  async (phase) => {
    const dead = await crash("data", phase),
      group = path.join(dead.root, REPOSITORY_SNAPSHOT_ROOT, dead.id);
    expect(await fs.readdir(group)).toContain("sessions.sqlite");
    const incoming = path.join(
      dead.root,
      "backend/repository-transfer/incoming.sqlite"
    );
    await fs.mkdir(path.dirname(incoming), { recursive: true });
    await fs.writeFile(incoming, "host-owned staging");
    const next = await owner("data");
    await next.archives.initialize();
    await missing(group);
    await expect(next.archives.export(dead.id)).rejects.toMatchObject({
      code: "REPOSITORY_SNAPSHOT_INTERRUPTED",
    });
    await expect(next.archives.release(dead.id)).rejects.toMatchObject({
      code: "REPOSITORY_SNAPSHOT_INTERRUPTED",
    });
    await expect(next.archives.release(dead.id)).rejects.toMatchObject({
      code: "REPOSITORY_SNAPSHOT_INTERRUPTED",
    });
    await next.archives.shutdown();
    const restarted = await owner("data");
    await expect(restarted.archives.release(dead.id)).rejects.toMatchObject({
      code: "REPOSITORY_SNAPSHOT_INTERRUPTED",
    });
    expect(await fs.readFile(incoming, "utf8")).toBe("host-owned staging");
    const fresh = await restarted.archives.export(crypto.randomUUID());
    await restarted.archives.release(fresh.id);
    expect((await restarted.sessions.get("session"))?.index.name).toBe(
      "Accepted"
    );
  },
  20000
);
it("interrupts a stale backend owner even when its recorded PID belongs to this live process", async () => {
  const { root, leases } = await store("data");
  const id = crypto.randomUUID();
  const directory = path.join(root, "backend/repository-archives", id);
  await fs.mkdir(directory);
  const info = await fs.lstat(directory, { bigint: true });
  await fs.writeFile(path.join(directory, "sessions.sqlite"), "stale snapshot");
  await fs.writeFile(
    path.join(root, "backend/repository-archives/leases.json"),
    JSON.stringify({
      version: 1,
      leases: {
        [id]: {
          owner: crypto.randomUUID(),
          pid: process.pid,
          expiresAt: Date.now() + 10000,
          state: "captured",
          kind: "full",
          directory: { dev: String(info.dev), ino: String(info.ino) },
        },
      },
    })
  );
  await leases.sweep();
  await expect(leases.release(id)).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_INTERRUPTED",
  });
  await missing(directory);
});
it("keeps expiry failures after the original runtime has shut down", async () => {
  const o = await owner("data", 200);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const snapshot = await o.archives.export(crypto.randomUUID());
  clock.mockReturnValue(now + 350);
  await expect(o.archives.release(snapshot.id)).rejects.toMatchObject({
    code: "REPOSITORY_LEASE_EXPIRED",
  });
  await o.archives.shutdown();
  const next = await owner("data");
  await expect(next.archives.release(snapshot.id)).rejects.toMatchObject({
    code: "REPOSITORY_LEASE_EXPIRED",
  });
  await missing(path.dirname(snapshot.sessions));
});
it("retries denied cleanup while retaining its owner record and leaves unknown entries untouched", async () => {
  const { root, leases } = await store("data"),
    id = crypto.randomUUID();
  await leases.begin(id, 10000);
  const file = path.join(root, leases.relative(id, "sessions"));
  await fs.writeFile(file, "snapshot");
  await leases.captured(id, 10000);
  const unlink = fs.unlink.bind(fs);
  let denied = true;
  vi.spyOn(fs, "unlink").mockImplementation(async (filename) => {
    if (String(filename) === file && denied) {
      denied = false;
      throw Object.assign(Error("busy"), { code: "EBUSY" });
    }
    return unlink(filename);
  });
  await expect(leases.release(id)).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
  });
  expect(await fs.readFile(file, "utf8")).toBe("snapshot");
  await leases.sweep();
  await missing(file);
  await leases.release(id);
  const next = crypto.randomUUID();
  await leases.begin(next, 10000);
  const nextFile = path.join(root, leases.relative(next, "sessions"));
  await fs.writeFile(nextFile, "snapshot");
  const unknown = path.join(path.dirname(nextFile), "keep.txt");
  await fs.writeFile(unknown, "user bytes");
  await expect(leases.release(next)).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
  });
  expect(await fs.readFile(unknown, "utf8")).toBe("user bytes");
  expect(await fs.readFile(nextFile, "utf8")).toBe("snapshot");
  await fs.unlink(unknown);
  await leases.release(next);
  await missing(path.dirname(nextFile));
});
it("rejects redirected snapshot directories and resumes cleanup after the original directory is restored", async () => {
  const { root, leases } = await store("data"),
    id = crypto.randomUUID();
  await leases.begin(id, 10000);
  const file = path.join(root, leases.relative(id, "sessions")),
    group = path.dirname(file),
    saved = group + "-saved",
    outside = path.join(directory, "outside");
  await fs.writeFile(file, "snapshot");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "sessions.sqlite"), "protected");
  const intended = path.resolve(root, REPOSITORY_SNAPSHOT_ROOT);
  expect(path.dirname(path.resolve(group))).toBe(intended);
  expect(path.dirname(path.resolve(saved))).toBe(intended);
  await fs.rename(group, saved);
  await fs.symlink(
    outside,
    group,
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(leases.release(id)).rejects.toMatchObject({
    code: "REPOSITORY_SNAPSHOT_CLEANUP_PENDING",
  });
  expect(await fs.readFile(path.join(outside, "sessions.sqlite"), "utf8")).toBe(
    "protected"
  );
  await fs.unlink(group);
  await fs.rename(saved, group);
  await leases.release(id);
  await missing(group);
});
it("cleans legacy session exports at shutdown while ordinary file edits remain available", async () => {
  const o = await owner("data");
  await o.sessions.save({
    operationId: "save",
    expectedRevision: null,
    session: document,
  });
  const { CanvasFiles } = await import("../canvas/files");
  const files = new CanvasFiles(o.root);
  await files.initialize();
  o.archives.registerFileScope((action) => files.archiveScope(action));
  try {
    const filename = await o.archives.exportSession();
    expect((await fs.stat(filename)).size).toBeGreaterThan(0);
    expect(
      await Promise.race([
        files.exclusive(async () => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 200)),
      ])
    ).toBe(true);
    await o.archives.shutdown();
    await missing(filename);
    await missing(path.dirname(filename));
  } finally {
    await o.archives.shutdown();
    await files.close();
  }
});

it("allows an unsuccessful capture to retry the same identity once saving recovers", async () => {
  const o = await owner("data"),
    id = crypto.randomUUID();
  const capture = vi
    .spyOn(o.tools, "captureRepositories")
    .mockRejectedValueOnce(Error("disk unavailable"));
  await expect(o.archives.export(id)).rejects.toThrow("disk unavailable");
  capture.mockRestore();
  const snapshot = await o.archives.export(id);
  expect(snapshot.id).toBe(id);
  await o.archives.release(id);
});

it("allows legacy consumers to remove their files and immediately request another export", async () => {
  const o = await owner("data");
  for (let index = 0; index < 3; index++) {
    const filename = await o.archives.exportSession();
    await fs.unlink(filename);
  }
  await o.leases.sweep();
  const doc = JSON.parse(
    await fs.readFile(
      path.join(o.root, REPOSITORY_SNAPSHOT_ROOT, "leases.json"),
      "utf8"
    )
  );
  expect(
    Object.values(
      doc.leases as Record<string, { state: string; cleaned: boolean }>
    ).every((lease) => lease.state === "released" && lease.cleaned)
  ).toBe(true);
});
it("preserves malformed ownership metadata and its snapshot files for diagnosis", async () => {
  const { root, leases } = await store("data"),
    id = crypto.randomUUID();
  await leases.begin(id, 10000);
  const file = path.join(root, leases.relative(id, "sessions"));
  await fs.writeFile(file, "protected snapshot");
  const metadata = path.join(root, REPOSITORY_SNAPSHOT_ROOT, "leases.json"),
    original = await fs.readFile(metadata, "utf8");
  try {
    await fs.writeFile(metadata, "{broken");
    await expect(leases.sweep()).rejects.toMatchObject({
      code: "INVALID_REPOSITORY_LEASES",
    });
    expect(await fs.readFile(metadata, "utf8")).toBe("{broken");
    expect(await fs.readFile(file, "utf8")).toBe("protected snapshot");
  } finally {
    await fs.writeFile(metadata, original);
  }
  await leases.release(id);
});

it("keeps a native crash ticket invalid after old receipts are compacted", async () => {
  const dead = await crash("data", "captured"),
    next = await owner("data");
  await next.archives.initialize();
  const filename = path.join(
      next.root,
      REPOSITORY_SNAPSHOT_ROOT,
      "leases.json"
    ),
    doc = JSON.parse(await fs.readFile(filename, "utf8")),
    prior = doc.leases[dead.id];
  for (let index = 0; index < 129; index++)
    doc.leases[crypto.randomUUID()] = {
      ...prior,
      state: "released",
      cleaned: true,
    };
  await fs.writeFile(filename, JSON.stringify(doc));
  await next.leases.sweep();
  const compacted = JSON.parse(await fs.readFile(filename, "utf8"));
  expect(Object.keys(compacted.leases)).toHaveLength(128);
  expect(compacted.leases[dead.id]).toBeUndefined();
  await expect(
    next.archives.release(dead.id, dead.snapshot.lease)
  ).rejects.toMatchObject({ code: "REPOSITORY_SNAPSHOT_INTERRUPTED" });
});

// A brief Windows replacement denial must not abort a valid export or lose its durable release receipt.
it("exports and releases across transient ledger replacement contention", async () => {
  const o = await owner("data");
  const rename = fs.rename.bind(fs);
  let denied = true;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (denied && String(to).endsWith("leases.json")) {
      denied = false;
      throw Object.assign(Error("temporarily shared"), { code: "EPERM" });
    }
    return rename(from, to);
  });
  const snapshot = await o.archives.export(crypto.randomUUID());
  expect((await fs.stat(snapshot.sessions)).size).toBeGreaterThan(0);
  await o.archives.release(snapshot.id, snapshot.lease);
  await o.archives.shutdown();
  const next = await owner("data");
  expect(await next.archives.release(snapshot.id, snapshot.lease)).toBeNull();
  await missing(path.dirname(snapshot.sessions));
});
