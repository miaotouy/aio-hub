// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../services";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import {
  REPOSITORY_INPUT_ROOT,
  type RepositoryInputLease,
  type RepositoryOrphanInput,
  type RepositoryRecoveryStatus,
} from "../../shared/runtime/repository-archive";
let root: string, backend: BackendServices | undefined;
const destinations: string[] = [];
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-input-orphans-"))
  );
  backend = new BackendServices({ root });
  await backend.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await backend?.shutdown();
  backend = undefined;
  for (const directory of destinations.splice(0))
    await fs.rm(directory, { recursive: true, force: true });
  await fs.rm(root, { recursive: true, force: true });
});
const inputRoot = () => path.join(root, ...REPOSITORY_INPUT_ROOT.split("/"));
const read = () =>
  backend!.call(
    "repositories.readRecovery",
    null
  ) as Promise<RepositoryRecoveryStatus>;
const retain = (input: RepositoryOrphanInput) =>
  backend!.call("repositories.retainInput", {
    operationId: input.name,
    reviewToken: input.reviewToken,
  }) as Promise<RepositoryRecoveryStatus>;
async function orphan() {
  const name = crypto.randomUUID(),
    directory = path.join(inputRoot(), name);
  await fs.mkdir(path.join(directory, "opaque/nested"), { recursive: true });
  await fs.writeFile(
    path.join(directory, "opaque/nested/journal.sqlite"),
    "opaque private journal bytes"
  );
  return { name, directory };
}
async function destination() {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-input-orphan-rescue-"))
  );
  destinations.push(directory);
  return directory;
}
async function restart() {
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
}
// Public discovery and handoff protect unknown opaque inputs while preserving authoritative claims across loss of the producer ledger.
it("discovers an unregistered input, exports opaque provenance, and keeps recovery claims authoritative after the input ledger is lost", async () => {
  const source = await orphan();
  const live = (await backend!.call("repositories.beginInput", {
    operationId: crypto.randomUUID(),
    pid: process.pid,
  })) as RepositoryInputLease;
  const review = (await read()).inputOrphans![0];
  expect(review).toMatchObject({
    name: source.name,
    fileCount: 1,
    totalBytes: 28,
    reviewToken: expect.any(String),
  });
  expect((await read()).inputOrphanCount).toBe(1);
  const accepted = await retain(review),
    site = accepted.retained[0];
  expect(accepted.inputOrphanCount).toBeUndefined();
  expect(accepted.inputs![0].operationId).toBe(live.operationId);
  expect(await retain(review)).toEqual(accepted);
  await expect(
    backend!.call("repositories.beginInput", {
      operationId: source.name,
      pid: process.pid,
    })
  ).rejects.toThrow("保留记录");
  const directory = await destination(),
    operationId = crypto.randomUUID();
  const saved = (await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId,
    directory,
  })) as RepositoryRecoveryStatus;
  const copy = saved.retained[0].export!;
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/opaque/nested/journal.sqlite"),
      "utf8"
    )
  ).toBe("opaque private journal bytes");
  const provenance = JSON.parse(
    await fs.readFile(path.join(copy.destinationPath, "recovery.json"), "utf8")
  );
  expect(provenance.record).toMatchObject({
    origin: "unregistered",
    sourceName: source.name,
  });
  await backend!.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  });
  await expect(fs.stat(source.directory)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await backend!.shutdown();
  backend = undefined;
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    await fs.rm(path.join(inputRoot(), "journal.sqlite" + suffix), {
      force: true,
    });
  backend = new BackendServices({ root });
  await backend.initialize();
  await expect(
    backend.call("repositories.beginInput", {
      operationId: source.name,
      pid: process.pid,
    })
  ).rejects.toThrow("保留记录");
  await fs.mkdir(source.directory);
  await fs.writeFile(path.join(source.directory, "later"), "later input owner");
  await fs.mkdir(site.stagePath);
  await fs.writeFile(path.join(site.stagePath, "later"), "later stage owner");
  // Other directories from the lost ledger can be discovered, but these original recovery claims stay fenced permanently.
  expect(
    (await read()).inputOrphans?.some((input) =>
      [source.name, path.basename(site.stagePath)].includes(input.name)
    )
  ).toBeFalsy();
  await retain(review);
  await backend.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  });
  await backend.call("repositories.tidyRecovery", { siteId: site.siteId });
  await retain(review);
  expect(await fs.readFile(path.join(source.directory, "later"), "utf8")).toBe(
    "later input owner"
  );
  expect(await fs.readFile(path.join(site.stagePath, "later"), "utf8")).toBe(
    "later stage owner"
  );
});
it("rejects stale nested reviews, path injection and junctions without interpreting or changing opaque input files", async () => {
  const source = await orphan(),
    original = (await read()).inputOrphans![0];
  await fs.writeFile(
    path.join(source.directory, "opaque/nested/journal.sqlite"),
    "external nested edit"
  );
  await expect(retain(original)).rejects.toThrow("已变化");
  await expect(
    backend!.call("repositories.retainInput", {
      operationId: "../escape",
      reviewToken: original.reviewToken,
    })
  ).rejects.toThrow("身份无效");
  const outside = await destination();
  await fs.writeFile(path.join(outside, "keep"), "external target");
  const linked = path.join(source.directory, "linked");
  await fs.symlink(
    outside,
    linked,
    process.platform === "win32" ? "junction" : "dir"
  );
  const unsafe = (await read()).inputOrphans![0];
  expect(unsafe).toMatchObject({ problem: expect.any(String) });
  expect(unsafe.reviewToken).toBeUndefined();
  await expect(retain(original)).rejects.toThrow();
  await fs.unlink(linked);
  expect((await retain((await read()).inputOrphans![0])).retainedCount).toBe(1);
  expect(
    await fs.readFile(
      path.join(source.directory, "opaque/nested/journal.sqlite"),
      "utf8"
    )
  ).toBe("external nested edit");
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe(
    "external target"
  );
});
it.each(["before registration", "after registration"])(
  "continues an orphan handoff interrupted %s and keeps the reserved name out of new native imports",
  async (boundary) => {
    const source = await orphan(),
      review = (await read()).inputOrphans![0];
    const original = FileReplacementJournals.prototype.retainInput;
    vi.spyOn(
      FileReplacementJournals.prototype,
      "retainInput"
    ).mockImplementationOnce(async function (
      this: FileReplacementJournals,
      record,
      guard
    ) {
      if (boundary === "after registration")
        await original.call(this, record, guard);
      throw Error("simulated orphan handoff response loss");
    });
    await expect(retain(review)).rejects.toThrow("response loss");
    await restart();
    const pending = (await read()).inputOrphans![0];
    expect(pending).toMatchObject({
      name: source.name,
      reviewToken: review.reviewToken,
      registrationPending: true,
    });
    await expect(
      backend!.call("repositories.beginInput", {
        operationId: source.name,
        pid: process.pid,
      })
    ).rejects.toThrow("保留记录");
    await fs.writeFile(
      path.join(source.directory, "later"),
      "added during interrupted handoff"
    );
    const accepted = await retain(pending);
    expect(accepted.inputOrphanCount).toBeUndefined();
    expect(accepted.retainedCount).toBe(1);
    expect(
      await fs.readFile(path.join(source.directory, "later"), "utf8")
    ).toBe("added during interrupted handoff");
  }
);
it("bounds the visible orphan projection, reports unsafe names, and leaves every unseen directory intact", async () => {
  const names: string[] = Array.from({ length: 65 }, () => crypto.randomUUID());
  await Promise.all(
    names.map((name) => fs.mkdir(path.join(inputRoot(), name)))
  );
  const state = await read();
  expect(state.inputOrphanCount).toBe(65);
  expect(state.inputOrphans).toHaveLength(64);
  expect(
    (await fs.readdir(inputRoot())).filter((name) => names.includes(name))
  ).toHaveLength(65);
  for (const name of names) await fs.rmdir(path.join(inputRoot(), name));
  await fs.mkdir(path.join(inputRoot(), "unknown-name"));
  const uuidFile = crypto.randomUUID();
  await fs.writeFile(path.join(inputRoot(), uuidFile), "not a directory");
  const unsafe = await read();
  expect(unsafe.inputOrphanCount).toBe(2);
  expect(
    unsafe.inputOrphans!.every((input) => !input.reviewToken && !!input.problem)
  ).toBe(true);
});
it("keeps discovery and explicit orphan handoff available while startup file recovery remains unresolved", async () => {
  const source = await orphan();
  await backend!.shutdown();
  backend = undefined;
  const { RepositoryFileTransaction } = await import("./files");
  const target = path.join(root, "module/config.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "old config");
  const files = new RepositoryFileTransaction(root, async () => false);
  try {
    await expect(
      files.run(
        "orphan-startup",
        [
          {
            relative: "module/config.json",
            content: Buffer.from("new config"),
          },
        ],
        false,
        async () => {
          await fs.writeFile(target, "external config edit");
          throw Error("commit interrupted");
        }
      )
    ).rejects.toMatchObject({ code: "REPOSITORY_FILE_RECOVERY_REQUIRED" });
  } finally {
    await files.close();
  }
  backend = new BackendServices({ root });
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const state = await read();
  expect(state.pendingCount).toBe(1);
  const accepted = await retain(
    state.inputOrphans!.find((input) => input.name === source.name)!
  );
  expect(accepted).toMatchObject({ pendingCount: 1, retainedCount: 1 });
  expect(await fs.readFile(target, "utf8")).toBe("external config edit");
  expect(
    await fs.readFile(
      path.join(source.directory, "opaque/nested/journal.sqlite"),
      "utf8"
    )
  ).toBe("opaque private journal bytes");
});
it("keeps completed input reservations out of orphan discovery and rejects stale registration even after their directory is recreated", async () => {
  const lease = (await backend!.call("repositories.beginInput", {
    operationId: crypto.randomUUID(),
    pid: process.pid,
  })) as RepositoryInputLease;
  const source = path.join(root, ...lease.directory.split("/"));
  await fs.writeFile(path.join(source, "files.json"), "[]");
  await backend!.call("repositories.sealInput", lease);
  await backend!.call("repositories.releaseInput", lease);
  await fs.mkdir(source);
  await fs.writeFile(
    path.join(source, "later"),
    "new owner after original import"
  );
  await restart();
  expect((await read()).inputOrphanCount).toBeUndefined();
  await expect(
    backend!.call("repositories.retainInput", {
      operationId: lease.operationId,
      reviewToken: "a".repeat(64),
    })
  ).rejects.toThrow("持有");
  expect(await fs.readFile(path.join(source, "later"), "utf8")).toBe(
    "new owner after original import"
  );
});
