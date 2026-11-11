// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BackendServices } from "../services";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import type {
  RepositoryOrphanWorkspace,
  RepositoryRecoveryStatus,
} from "../../shared/runtime/repository-archive";
import { ROOT, tree } from "./retained-export";
let root: string, backend: BackendServices | undefined;
const destinations: string[] = [];
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-orphan-recovery-"))
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await backend?.shutdown();
  backend = undefined;
  for (const directory of destinations.splice(0))
    await fs.rm(directory, { recursive: true, force: true });
  await fs.rm(root, { recursive: true, force: true });
});
async function start() {
  backend = new BackendServices({ root });
  await backend.initialize();
}
async function read() {
  return (await backend!.call(
    "repositories.readRecovery",
    null
  )) as RepositoryRecoveryStatus;
}
async function orphan(name = crypto.randomUUID()) {
  const directory = path.join(root, ...ROOT.split("/"), name);
  await fs.mkdir(path.join(directory, "partial/nested"), { recursive: true });
  await fs.writeFile(
    path.join(directory, "partial/nested/note"),
    "original incomplete workspace"
  );
  return { name, directory };
}
async function retain(workspace: RepositoryOrphanWorkspace) {
  return (await backend!.call("repositories.retainWorkspace", {
    name: workspace.name,
    reviewToken: workspace.reviewToken,
  })) as RepositoryRecoveryStatus;
}
async function destination() {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-orphan-copy-"))
  );
  destinations.push(directory);
  return directory;
}
function journal<T>(action: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(
    path.join(root, "backend/repository-restores/journal.sqlite")
  );
  try {
    return action(db);
  } finally {
    db.close();
  }
}
// These contracts protect opaque legacy data, explicit ownership and recoverable cleanup, rather than journal implementation layout.
it("registers an unclaimed workspace, archives opaque bytes and provenance, and preserves late recreations across restart and tidy", async () => {
  const source = await orphan();
  await start();
  const review = (await read()).orphans![0];
  expect(review).toMatchObject({
    name: source.name,
    fileCount: 1,
    totalBytes: 29,
    reviewToken: expect.any(String),
  });
  const accepted = await retain(review),
    site = accepted.retained[0];
  expect(accepted.orphans).toBeUndefined();
  expect(site).toMatchObject({
    kind: "orphan-workspace",
    backupPath: source.directory,
  });
  expect(await retain(review)).toEqual(accepted);
  await backend!.shutdown();
  await start();
  const directory = await destination(),
    operationId = crypto.randomUUID();
  const copied = (await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId,
    directory,
  })) as RepositoryRecoveryStatus;
  const copy = copied.retained[0].export!;
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/partial/nested/note"),
      "utf8"
    )
  ).toBe("original incomplete workspace");
  expect(
    JSON.parse(
      await fs.readFile(
        path.join(copy.destinationPath, "recovery.json"),
        "utf8"
      )
    )
  ).toMatchObject({
    format: "aio-recovery-orphan",
    orphanSource: source.name,
    record: { kind: "orphan-workspace", reviewToken: review.reviewToken },
  });
  const finished = (await backend!.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  })) as RepositoryRecoveryStatus;
  expect(finished).toMatchObject({
    completedCount: 1,
    retainedCount: 0,
    restartRequired: false,
  });
  await expect(fs.stat(source.directory)).rejects.toMatchObject({
    code: "ENOENT",
  });
  const tidy = (await backend!.call("repositories.tidyRecovery", {
    siteId: site.siteId,
  })) as RepositoryRecoveryStatus;
  expect(tidy.completed[0].storage?.phase).toBe("complete");
  await fs.mkdir(source.directory);
  await fs.writeFile(path.join(source.directory, "later"), "later owner");
  await retain(review);
  await backend!.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  });
  await backend!.call("repositories.tidyRecovery", { siteId: site.siteId });
  expect(await fs.readFile(path.join(source.directory, "later"), "utf8")).toBe(
    "later owner"
  );
  expect((await read()).orphans).toBeUndefined();
  expect(
    (
      (await backend!.call("repositories.exportRecovery", {
        siteId: site.siteId,
        operationId,
        directory,
      })) as RepositoryRecoveryStatus
    ).completed[0].export?.verifiedAt
  ).toBeDefined();
});
it("rejects a stale nested-file review and path injection without registering or changing source bytes", async () => {
  const source = await orphan();
  await start();
  const review = (await read()).orphans![0];
  await fs.writeFile(
    path.join(source.directory, "partial/nested/note"),
    "new user content"
  );
  await expect(retain(review)).rejects.toThrow("已变化");
  await expect(
    backend!.call("repositories.retainWorkspace", {
      name: "../escape",
      reviewToken: review.reviewToken,
    })
  ).rejects.toThrow();
  expect((await read()).retainedCount).toBe(0);
  expect(
    await fs.readFile(
      path.join(source.directory, "partial/nested/note"),
      "utf8"
    )
  ).toBe("new user content");
  expect((await retain((await read()).orphans![0])).retainedCount).toBe(1);
});
it("does not follow source or nested junctions, and prevents replacing a registered root before first export", async () => {
  const source = await orphan(),
    outside = await destination();
  await fs.writeFile(path.join(outside, "keep"), "outside bytes");
  const linked = path.join(source.directory, "linked");
  await fs.symlink(
    outside,
    linked,
    process.platform === "win32" ? "junction" : "dir"
  );
  await start();
  const blocked = (await read()).orphans![0];
  expect(blocked.reviewToken).toBeUndefined();
  expect(blocked.problem).toBeTruthy();
  await fs.unlink(linked);
  const site = (await retain((await read()).orphans![0])).retained[0];
  await fs.rename(source.directory, source.directory + "-original");
  await fs.mkdir(source.directory);
  await fs.writeFile(
    path.join(source.directory, "replacement"),
    "later unrelated files"
  );
  await expect(
    backend!.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId: crypto.randomUUID(),
      directory: outside,
    })
  ).rejects.toThrow("身份已变化");
  expect(
    await fs.readFile(path.join(source.directory, "replacement"), "utf8")
  ).toBe("later unrelated files");
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe(
    "outside bytes"
  );
  const junction = path.join(root, ...ROOT.split("/"), crypto.randomUUID());
  await fs.symlink(
    outside,
    junction,
    process.platform === "win32" ? "junction" : "dir"
  );
  const status = await read();
  expect(
    status.orphans!.find((item) => item.directory === junction)?.reviewToken
  ).toBeUndefined();
  await fs.unlink(junction);
});
it("keeps live private owners and unknown journal data, then permits registration after ownership is drained", async () => {
  const source = await orphan(),
    namespace = ROOT + "/" + source.name + "/transfers";
  const owner = new FileReplacementJournals(root, undefined, namespace),
    info = await fs.lstat(root);
  await owner.begin({
    taskId: "orphan-live-owner",
    method: "copy_file",
    source: path.join(root, "input"),
    target: path.join(root, "output"),
    hadTarget: false,
    parent: {
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      atimeMs: info.atimeMs,
      mode: info.mode,
      directory: true,
    },
  });
  await start();
  const filename = path.join(root, namespace, "journal.sqlite"),
    bytes = await fs.readFile(filename);
  const review = (await read()).orphans![0];
  expect(await fs.readFile(filename)).toEqual(bytes);
  try {
    await expect(retain(review)).rejects.toThrow("仍由文件传输持有");
  } finally {
    await owner.close();
  }
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      "CREATE TABLE unclaimed(payload TEXT); INSERT INTO unclaimed VALUES('opaque unknown bytes');"
    );
  } finally {
    db.close();
  }
  await expect(retain((await read()).orphans![0])).rejects.toThrow("额外内容");
  const held = new DatabaseSync(filename);
  try {
    expect(held.prepare("SELECT payload FROM unclaimed").get()!.payload).toBe(
      "opaque unknown bytes"
    );
    held.exec("DROP TABLE unclaimed");
  } finally {
    held.close();
  }
  expect((await retain((await read()).orphans![0])).retainedCount).toBe(1);
});
it("rolls registration back atomically and replays a lost response without a second retained site", async () => {
  await orphan();
  await start();
  const review = (await read()).orphans![0];
  journal((db) =>
    db.exec(
      "CREATE TRIGGER refuse_orphan BEFORE INSERT ON retained_replacements BEGIN SELECT RAISE(ABORT,'registration interrupted'); END;"
    )
  );
  await expect(retain(review)).rejects.toThrow("registration interrupted");
  expect(
    journal(
      (db) =>
        db
          .prepare("SELECT COUNT(*) AS n FROM retained_recovery_decisions")
          .get()!.n
    )
  ).toBe(0);
  expect((await read()).orphanCount).toBe(1);
  journal((db) => db.exec("DROP TRIGGER refuse_orphan"));
  const inspect = vi
    .spyOn(FileReplacementJournals.prototype, "inspectOrphanWorkspaces")
    .mockRejectedValueOnce(Error("response lost"));
  await expect(retain(review)).rejects.toThrow("response lost");
  inspect.mockRestore();
  await backend!.shutdown();
  await start();
  expect((await retain(review)).retainedCount).toBe(1);
  expect(
    journal(
      (db) =>
        db.prepare("SELECT COUNT(*) AS n FROM retained_replacements").get()!.n
    )
  ).toBe(1);
});
it("requires a new copy after a pre-confirmation edit and preserves the moved-aside user file", async () => {
  const source = await orphan();
  await start();
  const site = (await retain((await read()).orphans![0])).retained[0];
  const directory = await destination(),
    operationId = crypto.randomUUID();
  await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId,
    directory,
  });
  await fs.writeFile(path.join(source.directory, "later"), "new user file");
  await expect(
    backend!.call("repositories.finishRecovery", {
      siteId: site.siteId,
      operationId,
    })
  ).rejects.toThrow();
  expect(await fs.readFile(path.join(source.directory, "later"), "utf8")).toBe(
    "new user file"
  );
  await fs.rename(
    path.join(source.directory, "later"),
    path.join(root, "saved-later")
  );
  const nextId = crypto.randomUUID();
  await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId: nextId,
    directory,
  });
  const status = (await backend!.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId: nextId,
  })) as RepositoryRecoveryStatus;
  expect(status.completedCount).toBe(1);
  expect(await fs.readFile(path.join(root, "saved-later"), "utf8")).toBe(
    "new user file"
  );
});
it("bounds the recovery projection and excludes all registered export and planned maintenance roots", async () => {
  const sources = await Promise.all(Array.from({ length: 66 }, () => orphan()));
  await start();
  const first = await read();
  expect(first.orphanCount).toBe(66);
  expect(first.orphans).toHaveLength(64);
  const site = (await retain(first.orphans![0])).retained[0];
  const operationId = crypto.randomUUID(),
    directory = await destination();
  await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId,
    directory,
  });
  const archiveId = crypto.randomUUID();
  journal((db) =>
    db.prepare("INSERT INTO retained_recovery_storage VALUES(?,?)").run(
      site.siteId,
      JSON.stringify({
        phase: "working",
        startedAt: Date.now(),
        completedWorkspaces: 0,
        directory,
        plans: [{ sourceId: operationId, archiveId }],
      })
    )
  );
  await fs.mkdir(path.join(root, ...ROOT.split("/"), archiveId));
  await fs.mkdir(
    path.join(root, ...ROOT.split("/"), ".workspace-stage-" + archiveId)
  );
  const status = await read();
  expect(status.orphanCount).toBe(65);
  expect(status.orphans).toHaveLength(64);
  expect(
    status.orphans!.every((item) =>
      sources.some((source) => source.name === item.name)
    )
  ).toBe(true);
});
it("archives an interrupted released journal opaquely, refuses a new live owner before capture and leaves external targets untouched", async () => {
  const source = await orphan(),
    namespace = ROOT + "/" + source.name + "/transfers";
  const owner = new FileReplacementJournals(root, undefined, namespace),
    info = await fs.lstat(root);
  const target = path.join(root, "external-target");
  await fs.writeFile(target, "unrelated current target");
  const operation = await owner.begin({
    taskId: "unclaimed-interrupted",
    method: "copy_file",
    source: path.join(root, "old-input"),
    target,
    hadTarget: false,
    parent: {
      dev: info.dev,
      ino: info.ino,
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      atimeMs: info.atimeMs,
      mode: info.mode,
      directory: true,
    },
  });
  await owner.close();
  const filename = path.join(root, namespace, "journal.sqlite");
  const change = (released: boolean) => {
    const db = new DatabaseSync(filename);
    try {
      const row = db
        .prepare("SELECT record FROM replacements WHERE id=?")
        .get(operation.record.id)!;
      const record = {
        ...JSON.parse(String(row.record)),
        phase: "publishing",
        released,
      };
      db.prepare("UPDATE replacements SET record=? WHERE id=?").run(
        JSON.stringify(record),
        operation.record.id
      );
    } finally {
      db.close();
    }
  };
  change(true);
  await start();
  const sourceSnapshot = await tree(source.directory);
  const site = (await retain((await read()).orphans![0])).retained[0];
  expect(await tree(source.directory)).toEqual(sourceSnapshot);
  expect(await fs.readFile(target, "utf8")).toBe("unrelated current target");
  change(false);
  const directory = await destination(),
    operationId = crypto.randomUUID();
  await expect(
    backend!.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId,
      directory,
    })
  ).rejects.toThrow("仍由文件传输持有");
  change(true);
  await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId,
    directory,
  });
  await backend!.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  });
  expect(await fs.readFile(target, "utf8")).toBe("unrelated current target");
  const archived = new DatabaseSync(
    path.join(
      directory,
      "AIO-Recovery-" + operationId,
      "backup/transfers/journal.sqlite"
    ),
    { readOnly: true }
  );
  try {
    expect(
      JSON.parse(
        String(
          archived.prepare("SELECT record FROM replacements").get()!.record
        )
      )
    ).toMatchObject({
      id: operation.record.id,
      phase: "publishing",
      taskId: "unclaimed-interrupted",
      target,
    });
  } finally {
    archived.close();
  }
});
