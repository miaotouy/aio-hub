// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../services";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import {
  LEGACY_TRANSFER_ROOTS,
  type RepositoryInputLease,
  type RepositoryLegacyTransfer,
  type RepositoryRecoveryStatus,
  type RepositorySnapshot,
} from "../../shared/runtime/repository-archive";
let root: string, backend: BackendServices | undefined;
const destinations: string[] = [];
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-legacy-transfers-"))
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
const read = () =>
  backend!.call(
    "repositories.readRecovery",
    null
  ) as Promise<RepositoryRecoveryStatus>;
const retain = (source: RepositoryLegacyTransfer) =>
  backend!.call("repositories.retainLegacyTransfer", {
    name: source.name,
    reviewToken: source.reviewToken,
  }) as Promise<RepositoryRecoveryStatus>;
async function legacy(name: keyof typeof LEGACY_TRANSFER_ROOTS) {
  const directory = path.join(root, ...LEGACY_TRANSFER_ROOTS[name].split("/"));
  await fs.mkdir(path.join(directory, "unknown/nested"), { recursive: true });
  await fs.writeFile(
    path.join(directory, "unknown/nested/private.sqlite"),
    "opaque legacy bytes"
  );
  await fs.writeFile(
    path.join(directory, "old-compatible-export.sqlite"),
    "old snapshot bytes"
  );
  return directory;
}
async function destination() {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-legacy-transfer-rescue-"))
  );
  destinations.push(directory);
  return directory;
}
async function restart() {
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
}
// Whole-namespace provenance avoids guessing old producers; persisted admission fences and terminal receipts keep late content safe.
it("retains all three legacy namespaces, saves raw compatibility snapshots and provenance, and preserves later recreated roots across restart and tidy", async () => {
  const originals = await Promise.all(
    Object.keys(LEGACY_TRANSFER_ROOTS).map((name) =>
      legacy(name as keyof typeof LEGACY_TRANSFER_ROOTS)
    )
  );
  const state = await read();
  expect(state.legacyTransferCount).toBe(3);
  expect(
    state.legacyTransfers!.every(
      (source) => source.fileCount === 2 && !!source.reviewToken
    )
  ).toBe(true);
  for (const source of state.legacyTransfers!) {
    const accepted = await retain(source),
      site = accepted.retained.find(
        (site) => site.backupPath === source.directory
      )!;
    expect(site.kind).toBe("legacy-transfer");
    expect(await retain(source)).toEqual(accepted);
    const directory = await destination(),
      operationId = crypto.randomUUID();
    const exported = (await backend!.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId,
      directory,
    })) as RepositoryRecoveryStatus;
    const copy = exported.retained.find(
      (entry) => entry.siteId === site.siteId
    )!.export!;
    expect(
      await fs.readFile(
        path.join(copy.destinationPath, "backup/unknown/nested/private.sqlite"),
        "utf8"
      )
    ).toBe("opaque legacy bytes");
    expect(
      await fs.readFile(
        path.join(copy.destinationPath, "backup/old-compatible-export.sqlite"),
        "utf8"
      )
    ).toBe("old snapshot bytes");
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(copy.destinationPath, "recovery.json"),
          "utf8"
        )
      )
    ).toMatchObject({
      format: "aio-recovery-legacy-transfer",
      legacySource: source.name,
    });
    await backend!.call("repositories.finishRecovery", {
      siteId: site.siteId,
      operationId,
    });
    await expect(fs.stat(source.directory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await fs.mkdir(source.directory);
    await fs.writeFile(path.join(source.directory, "later"), "new later owner");
    await backend!.call("repositories.finishRecovery", {
      siteId: site.siteId,
      operationId,
    });
    await backend!.call("repositories.tidyRecovery", { siteId: site.siteId });
    await retain(source);
    expect(
      await fs.readFile(path.join(source.directory, "later"), "utf8")
    ).toBe("new later owner");
  }
  await restart();
  expect((await read()).legacyTransferCount).toBeUndefined();
  expect((await read()).completedCount).toBe(3);
  for (const directory of originals)
    expect(await fs.readFile(path.join(directory, "later"), "utf8")).toBe(
      "new later owner"
    );
}, 60000);
it("replays a committed old import after handoff while rejecting new legacy imports and allowing current managed input and snapshot exports", async () => {
  const directory = await legacy("domains"),
    id = crypto.randomUUID(),
    relative = LEGACY_TRANSFER_ROOTS.domains + "/" + id + "-files.json";
  await fs.writeFile(path.join(directory, id + "-0.bin"), "old imported bytes");
  await fs.writeFile(
    path.join(directory, id + "-files.json"),
    JSON.stringify([
      {
        relative: "legacy-test/config.txt",
        staged: LEGACY_TRANSFER_ROOTS.domains + "/" + id + "-0.bin",
      },
    ])
  );
  const command = { operationId: id, files: relative, merge: false },
    receipt = await backend!.call("repositories.importFiles", command);
  const review = (await read()).legacyTransfers![0],
    accepted = await retain(review),
    site = accepted.retained[0];
  const exportId = crypto.randomUUID(),
    destinationPath = await destination();
  await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId: exportId,
    directory: destinationPath,
  });
  await backend!.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId: exportId,
  });
  await expect(
    backend!.call("repositories.importFiles", command)
  ).resolves.toEqual(receipt);
  await expect(
    backend!.call("repositories.importFiles", {
      ...command,
      operationId: crypto.randomUUID(),
    })
  ).rejects.toMatchObject({ code: "REPOSITORY_LEGACY_TRANSFER_RETAINED" });
  expect(
    await fs.readFile(path.join(root, "legacy-test/config.txt"), "utf8")
  ).toBe("old imported bytes");
  const lease = (await backend!.call("repositories.beginInput", {
    operationId: crypto.randomUUID(),
    pid: process.pid,
  })) as RepositoryInputLease;
  const input = path.join(root, ...lease.directory.split("/"));
  await fs.writeFile(path.join(input, "0.bin"), "current managed input");
  await fs.writeFile(
    path.join(input, "files.json"),
    JSON.stringify([
      {
        relative: "legacy-test/current.txt",
        staged: lease.directory + "/0.bin",
      },
    ])
  );
  await backend!.call("repositories.sealInput", lease);
  await backend!.call("repositories.importFiles", {
    operationId: lease.operationId,
    files: lease.directory + "/files.json",
    merge: false,
  });
  await backend!.call("repositories.releaseInput", lease);
  expect(
    await fs.readFile(path.join(root, "legacy-test/current.txt"), "utf8")
  ).toBe("current managed input");
  const snapshot = (await backend!.call("repositories.export", {
    id: crypto.randomUUID(),
  })) as RepositorySnapshot;
  expect(snapshot.sessions).toContain("repository-archives");
  await backend!.call("repositories.release", {
    id: snapshot.id,
    lease: snapshot.lease,
  });
  await restart();
  await expect(
    backend!.call("repositories.importFiles", command)
  ).resolves.toEqual(receipt);
});
it.each(["sessions", "tools"] as const)(
  "prevents consuming a claimed %s namespace through the public archive importer",
  async (name) => {
    await legacy(name);
    await retain((await read()).legacyTransfers![0]);
    await expect(
      backend!.call("repositories.import", {
        operationId: crypto.randomUUID(),
        sessions: "llm-chat/session-transfer/unused.sqlite",
        ...(name === "tools"
          ? { tools: "backend/tool-transfer/unused.sqlite" }
          : {}),
        merge: false,
      })
    ).rejects.toMatchObject({ code: "REPOSITORY_LEGACY_TRANSFER_RETAINED" });
  }
);
it("rejects stale nested reviews, arbitrary namespaces and linked roots, then blocks a replaced source and edits after export", async () => {
  const directory = await legacy("domains"),
    old = (await read()).legacyTransfers![0];
  await fs.writeFile(
    path.join(directory, "unknown/nested/private.sqlite"),
    "external nested edit"
  );
  await expect(retain(old)).rejects.toThrow("已变化");
  await expect(
    backend!.call("repositories.retainLegacyTransfer", {
      name: "../other",
      reviewToken: old.reviewToken,
    })
  ).rejects.toThrow("重新确认");
  const outside = await destination();
  await fs.writeFile(path.join(outside, "keep"), "external bytes");
  const link = path.join(directory, "linked");
  await fs.symlink(
    outside,
    link,
    process.platform === "win32" ? "junction" : "dir"
  );
  const blocked = (await read()).legacyTransfers![0];
  expect(blocked.reviewToken).toBeUndefined();
  expect(blocked.problem).toBeDefined();
  await expect(retain(old)).rejects.toThrow();
  await fs.unlink(link);
  const accepted = await retain((await read()).legacyTransfers![0]),
    site = accepted.retained[0];
  const original = directory + "-original";
  await fs.rename(directory, original);
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "later"), "replacement bytes");
  await expect(
    backend!.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId: crypto.randomUUID(),
      directory: outside,
    })
  ).rejects.toThrow("身份已变化");
  await fs.unlink(path.join(directory, "later"));
  await fs.rmdir(directory);
  await fs.rename(original, directory);
  const exportId = crypto.randomUUID();
  await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId: exportId,
    directory: outside,
  });
  await fs.writeFile(path.join(directory, "later"), "added after export");
  await expect(
    backend!.call("repositories.finishRecovery", {
      siteId: site.siteId,
      operationId: exportId,
    })
  ).rejects.toThrow("已有变化");
  expect(await fs.readFile(path.join(directory, "later"), "utf8")).toBe(
    "added after export"
  );
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe(
    "external bytes"
  );
});
it("replays a registered source after a lost response without adopting newly created files", async () => {
  const directory = await legacy("domains"),
    review = (await read()).legacyTransfers![0];
  const original = FileReplacementJournals.prototype.retainLegacyTransfer;
  vi.spyOn(
    FileReplacementJournals.prototype,
    "retainLegacyTransfer"
  ).mockImplementationOnce(async function (
    this: FileReplacementJournals,
    name,
    token,
    guard
  ) {
    await original.call(this, name, token, guard);
    throw Error("simulated legacy response loss");
  });
  await expect(retain(review)).rejects.toThrow("response loss");
  await restart();
  await fs.writeFile(path.join(directory, "later"), "kept after response loss");
  expect((await retain(review)).retainedCount).toBe(1);
  expect((await read()).legacyTransferCount).toBeUndefined();
  expect(await fs.readFile(path.join(directory, "later"), "utf8")).toBe(
    "kept after response loss"
  );
});
it("supports legacy source registration during failed startup without changing the unrelated recovery target", async () => {
  const directory = await legacy("domains");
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
        "legacy-startup",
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
  const accepted = await retain((await read()).legacyTransfers![0]);
  expect(accepted).toMatchObject({ pendingCount: 1, retainedCount: 1 });
  expect(await fs.readFile(target, "utf8")).toBe("external config edit");
  expect(
    await fs.readFile(
      path.join(directory, "unknown/nested/private.sqlite"),
      "utf8"
    )
  ).toBe("opaque legacy bytes");
});
