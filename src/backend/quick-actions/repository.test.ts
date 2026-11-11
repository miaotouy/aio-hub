// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { QuickActionRepository, QUICK_ACTION_FILE } from "./repository";
import { BackendServices } from "../services";
import { RepositoryFileTransaction } from "../repository-archive/files";
import type { QuickActionSet } from "../../shared/quick-actions/types";
let root: string, repository: QuickActionRepository;
let fileOwners: RepositoryFileTransaction[];
const set = (id = "one"): QuickActionSet => ({
  id,
  name: id,
  actions: [
    { id: "action", label: "Action", content: "{{input}}", autoSend: false },
  ],
  isEnabled: true,
  updatedAt: "2026-11-10T00:00:00Z",
});
const save = (
  repo: QuickActionRepository,
  document: QuickActionSet,
  operationId: string = randomUUID()
) =>
  repo.mutate({
    operationId,
    upserts: [
      { set: document, expectedRevision: document.repositoryRevision ?? null },
    ],
    deletes: [],
  });
async function write(relative: string, content: string) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-quick-actions-"));
  repository = new QuickActionRepository(root);
  fileOwners = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.close();
  for (const owner of fileOwners) await owner.close();
  const resolved = path.resolve(root);
  if (
    !resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
    !path.basename(resolved).startsWith("aio-quick-actions-")
  )
    throw new Error("Unexpected cleanup target");
  await fs.rm(resolved, { recursive: true, force: true });
});
it("projects ordered legacy groups with pure reads and preserves exact migration bytes on save", async () => {
  const index = '{"version":"1.0.0","quickActionSets":[{"id":"two"}]}\n',
    one = JSON.stringify(set()),
    two = JSON.stringify(set("two"));
  await write(QUICK_ACTION_FILE, index);
  await write("llm-chat/quick-actions/one.json", one);
  await write("llm-chat/quick-actions/two.json", two);
  const result = await repository.read();
  expect(result.sets.map((s) => s.id)).toEqual(["two", "one"]);
  expect(result.sets.every((s) => s.repositoryRevision)).toBe(true);
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE), "utf8")).toBe(
    index
  );
  await save(repository, result.sets[0]);
  const backups = await fs.readdir(
    path.join(root, "llm-chat/backups/quick-actions")
  );
  const contents = await Promise.all(
    backups.map((p) =>
      fs.readFile(path.join(root, "llm-chat/backups/quick-actions", p), "utf8")
    )
  );
  expect(contents).toEqual(expect.arrayContaining([index, one, two]));
  expect(
    await fs.readFile(
      path.join(root, "llm-chat/quick-actions/one.json"),
      "utf8"
    )
  ).toBe(one);
  const fresh = new QuickActionRepository(root);
  expect(await fresh.read()).toEqual(result);
  await fresh.close();
});
it("seeds only a new library and keeps an explicitly emptied library empty after restart", async () => {
  const snapshot = await repository.read();
  expect(snapshot.sets.length).toBeGreaterThan(0);
  expect(await fs.readdir(root)).toEqual([]);
  const command = {
    operationId: randomUUID(),
    upserts: [],
    deletes: snapshot.sets.map((s) => ({
      id: s.id,
      expectedRevision: s.repositoryRevision!,
    })),
  };
  const receipt = await repository.mutate(command);
  expect(await repository.mutate(command)).toEqual(receipt);
  expect((await repository.read()).sets).toEqual([]);
  await repository.close();
  repository = new QuickActionRepository(root);
  expect((await repository.read()).sets).toEqual([]);
});
it("serializes separate owners, accepts independent edits and rejects stale drafts and mixed batches atomically", async () => {
  await repository.read();
  const other = new QuickActionRepository(root);
  try {
    await Promise.all([save(repository, set("one")), save(other, set("two"))]);
    const snapshot = await repository.read(),
      one = snapshot.sets.find((s) => s.id === "one")!,
      two = snapshot.sets.find((s) => s.id === "two")!;
    const command = {
      operationId: randomUUID(),
      upserts: [
        {
          set: { ...one, name: "Accepted" },
          expectedRevision: one.repositoryRevision!,
        },
      ],
      deletes: [],
    };
    const receipt = await repository.mutate(command);
    expect(await repository.mutate(command)).toEqual(receipt);
    await expect(other.mutate(command)).rejects.toMatchObject({
      code: "QUICK_ACTION_CONFLICT",
    });
    await expect(
      repository.mutate({
        ...command,
        upserts: [{ ...command.upserts[0], set: { ...one, name: "reused" } }],
      })
    ).rejects.toMatchObject({ code: "QUICK_ACTION_OPERATION_CONFLICT" });
    await expect(save(other, { ...one, name: "stale" })).rejects.toMatchObject({
      code: "QUICK_ACTION_CONFLICT",
    });
    await expect(
      other.mutate({
        operationId: randomUUID(),
        upserts: [
          {
            set: { ...two, name: "Never written" },
            expectedRevision: two.repositoryRevision!,
          },
        ],
        deletes: [{ id: "one", expectedRevision: one.repositoryRevision! }],
      })
    ).rejects.toMatchObject({ code: "QUICK_ACTION_CONFLICT" });
    expect(
      (await repository.read()).sets.find((s) => s.id === "two")?.name
    ).toBe("two");
  } finally {
    await other.close();
  }
});
it("keeps corrupt and incomplete legacy inputs byte intact and retries after repair", async () => {
  const index = '{"quickActionSets":[{"id":"missing"}]}';
  await write(QUICK_ACTION_FILE, index);
  await expect(repository.read()).rejects.toMatchObject({
    code: "QUICK_ACTION_LEGACY_MISSING",
  });
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE), "utf8")).toBe(
    index
  );
  await write("llm-chat/quick-actions/missing.json", "{broken");
  await expect(repository.read()).rejects.toMatchObject({
    code: "QUICK_ACTION_INVALID",
  });
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE), "utf8")).toBe(
    index
  );
  await write(
    "llm-chat/quick-actions/missing.json",
    JSON.stringify(set("missing"))
  );
  expect((await repository.read()).sets[0].id).toBe("missing");
});
it("rejects invalid identities and duplicate actions before changing a saved library", async () => {
  await save(repository, set("existing"));
  const snapshot = await repository.read(),
    before = await fs.readFile(path.join(root, QUICK_ACTION_FILE));
  for (const draft of [
    { ...set(), id: "../outside" },
    { ...set(), actions: [set().actions[0], set().actions[0]] },
    {
      ...set(),
      lineProcessing: undefined,
      actions: [{ ...set().actions[0], lineProcessing: { enabled: "bad" } }],
    },
  ])
    await expect(
      save(repository, draft as QuickActionSet)
    ).rejects.toBeDefined();
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE))).toEqual(before);
  expect(await repository.read()).toEqual(snapshot);
});
it("retries the same command after atomic publication fails without reporting a false receipt", async () => {
  await save(repository, set("existing"));
  const before = await fs.readFile(path.join(root, QUICK_ACTION_FILE));
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    if (String(to).endsWith("quick-actions-index.json"))
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    return rename(from, to);
  });
  const document = set();
  await expect(save(repository, document, "retry-write")).rejects.toThrow(
    "disk full"
  );
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE))).toEqual(before);
  const receipt = await save(repository, document, "retry-write");
  expect(await save(repository, document, "retry-write")).toEqual(receipt);
});
it("validates ordinary-file restores without migrating outside the restore transaction and preserves rollback", async () => {
  await save(repository, set("existing"));
  const before = await fs.readFile(path.join(root, QUICK_ACTION_FILE));
  let committed = false;
  const files = new RepositoryFileTransaction(root, async () => committed);
  fileOwners.push(files);
  await expect(
    files.run(
      "invalid-quick-actions",
      [{ relative: QUICK_ACTION_FILE, content: Buffer.from("{broken") }],
      false,
      async () => {
        await repository.validateArchive([QUICK_ACTION_FILE]);
      }
    )
  ).rejects.toMatchObject({ code: "QUICK_ACTION_INVALID" });
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE))).toEqual(before);
  const legacy = Buffer.from('{"quickActionSets":[{"id":"restored"}]}');
  await files.run(
    "legacy-quick-actions",
    [
      { relative: QUICK_ACTION_FILE, content: legacy },
      {
        relative: "llm-chat/quick-actions/restored.json",
        content: Buffer.from(JSON.stringify(set("restored"))),
      },
    ],
    false,
    async () => {
      await repository.validateArchive([QUICK_ACTION_FILE]);
      expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE))).toEqual(
        legacy
      );
      committed = true;
    }
  );
  expect((await repository.read()).sets.map((s) => s.id)).toEqual(["restored"]);
});
it("merges current and legacy configuration archives by group identity, retaining independent groups and rejecting incomplete inputs", async () => {
  await repository.read();
  await save(repository, set("local"));
  const committed = new Set<string>();
  const files = new RepositoryFileTransaction(root, async (id) =>
      committed.has(id)
    ),
    incoming = set("imported"),
    legacy = Buffer.from('{"quickActionSets":[{"id":"imported"}]}');
  fileOwners.push(files);
  await files.run(
    "merge-legacy-actions",
    [
      { relative: QUICK_ACTION_FILE, content: legacy },
      {
        relative: "llm-chat/quick-actions/imported.json",
        content: Buffer.from(JSON.stringify(incoming)),
      },
    ],
    true,
    async () => {
      await repository.validateArchive([QUICK_ACTION_FILE]);
      committed.add("merge-legacy-actions");
    }
  );
  expect((await repository.read()).sets.map((s) => s.id)).toEqual(
    expect.arrayContaining(["local", "imported"])
  );
  const snapshot = await fs.readFile(path.join(root, QUICK_ACTION_FILE));
  const local = (await repository.read()).sets.find((s) => s.id === "local")!;
  await save(repository, { ...local, name: "new local" });
  await files.run(
    "merge-modern-actions",
    [{ relative: QUICK_ACTION_FILE, content: snapshot }],
    true,
    async () => {
      await repository.validateArchive([QUICK_ACTION_FILE]);
      committed.add("merge-modern-actions");
    }
  );
  expect(
    (await repository.read()).sets.find((s) => s.id === "local")?.name
  ).toBe("local");
  expect(
    (await repository.read()).sets.filter((s) => s.id === "local")
  ).toHaveLength(1);
  const before = await fs.readFile(path.join(root, QUICK_ACTION_FILE));
  await expect(
    files.run(
      "merge-incomplete-actions",
      [
        {
          relative: QUICK_ACTION_FILE,
          content: Buffer.from('{"quickActionSets":[{"id":"missing"}]}'),
        },
      ],
      true,
      async () => repository.validateArchive([QUICK_ACTION_FILE])
    )
  ).rejects.toMatchObject({ code: "QUICK_ACTION_LEGACY_MISSING" });
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE))).toEqual(before);
});
it("waits for an accepted publication on shutdown and rejects new work while it drains", async () => {
  await repository.read();
  const original = fs.rename.bind(fs);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    entered();
    await gate;
    return original(from, to);
  });
  const writing = save(repository, set("closing"));
  await started;
  let closed = false;
  const closing = repository.close().then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  await expect(repository.read()).rejects.toMatchObject({
    code: "QUICK_ACTION_STOPPED",
  });
  release();
  await writing;
  await closing;
  expect(closed).toBe(true);
  const reopened = new QuickActionRepository(root);
  try {
    expect((await reopened.read()).sets.some((s) => s.id === "closing")).toBe(
      true
    );
  } finally {
    await reopened.close();
  }
});
it("routes public writes through archive admission, publishes changes and rejects reads after close", async () => {
  const changed = vi.fn();
  const backend = new BackendServices({
    root,
    publishQuickActionsChanged: changed,
  });
  try {
    await backend.call("quickActions.read", null);
    const receipt = await backend.call("quickActions.mutate", {
      operationId: "public-save",
      upserts: [{ expectedRevision: null, set: set("public") }],
      deletes: [],
    });
    expect(receipt).toMatchObject({ sets: [{ id: "public" }] });
    expect(changed).toHaveBeenCalledOnce();
    const snapshot = (await backend.call("repositories.export", {
      id: randomUUID(),
    })) as { id: string; lease?: unknown };
    try {
      await expect(
        backend.call("quickActions.mutate", {
          operationId: "busy-write",
          upserts: [{ expectedRevision: null, set: set("busy") }],
          deletes: [],
        })
      ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
    } finally {
      await backend.call(
        "repositories.release",
        snapshot.lease
          ? { id: snapshot.id, lease: snapshot.lease }
          : { id: snapshot.id }
      );
    }
    await backend.quickActions.close();
    await expect(backend.call("quickActions.read", null)).rejects.toMatchObject(
      { code: "QUICK_ACTION_STOPPED" }
    );
  } finally {
    await backend.shutdown();
  }
});

it("derives revisions from group content while ignoring legacy receipt metadata and timestamp-only changes", async () => {
  const originalSet = set("old-record");
  const raw = JSON.stringify({
    version: "2.0.0",
    repository: {
      schema: 1,
      generation: "obsolete",
      operations: "damaged",
      records: [{ revision: "obsolete", document: originalSet }],
    },
  });
  await write(QUICK_ACTION_FILE, raw);
  const snapshot = await repository.read();
  expect(await fs.readFile(path.join(root, QUICK_ACTION_FILE), "utf8")).toBe(
    raw
  );
  const changed = { ...snapshot.sets[0], updatedAt: "2026-11-11T00:00:00Z" };
  const receipt = await save(repository, changed);
  expect(receipt.revision).toBe(snapshot.revision);
  expect(receipt.sets[0].revision).toBe(snapshot.sets[0].repositoryRevision);
  expect(
    JSON.parse(await fs.readFile(path.join(root, QUICK_ACTION_FILE), "utf8"))
  ).toEqual({
    version: "3.0.0",
    sets: [{ ...originalSet, updatedAt: changed.updatedAt }],
  });
});
