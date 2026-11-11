// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackendServices } from "../services";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import type {
  RepositoryInputLease,
  RepositoryInputStatus,
  RepositoryRecoveryStatus,
} from "../../shared/runtime/repository-archive";
let root: string, backend: BackendServices | undefined;
const destinations: string[] = [];
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-input-recovery-"))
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
const retain = (input: RepositoryInputStatus) =>
  backend!.call("repositories.retainInput", {
    operationId: input.operationId,
    reviewToken: input.reviewToken,
  }) as Promise<RepositoryRecoveryStatus>;
async function partial() {
  const lease = (await backend!.call("repositories.beginInput", {
    operationId: crypto.randomUUID(),
    pid: process.pid,
  })) as RepositoryInputLease;
  const directory = path.join(root, ...lease.directory.split("/"));
  await fs.mkdir(path.join(directory, "opaque/nested"), { recursive: true });
  await fs.writeFile(
    path.join(directory, "opaque/nested/partial.sqlite"),
    "unsealed original bytes"
  );
  return { lease, directory };
}
async function release(lease: RepositoryInputLease) {
  await backend!.call("repositories.releaseInput", lease);
  return (await read()).inputs!.find(
    (input) => input.operationId === lease.operationId
  )!;
}
async function destination() {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-input-rescue-"))
  );
  destinations.push(directory);
  return directory;
}
// Public handoff protects incomplete opaque data and keeps terminal receipts harmless across restart, late writes and history cleanup.
it("hands an unsealed input to retained recovery, archives opaque bytes and preserves late recreations across replay and tidy", async () => {
  const source = await partial();
  const input = await release(source.lease);
  expect(input.reviewToken).toEqual(expect.any(String));
  const accepted = await retain(input),
    site = accepted.retained[0];
  expect(accepted.inputCount).toBeUndefined();
  expect(site).toMatchObject({
    kind: "import-input",
    backupPath: source.directory,
  });
  expect(await retain(input)).toEqual(accepted);
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
  const directory = await destination(),
    operationId = crypto.randomUUID();
  const saved = (await backend.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId,
    directory,
  })) as RepositoryRecoveryStatus;
  const copy = saved.retained[0].export!;
  expect(copy.verifiedAt).toBeDefined();
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/opaque/nested/partial.sqlite"),
      "utf8"
    )
  ).toBe("unsealed original bytes");
  const manifest = JSON.parse(
    await fs.readFile(path.join(copy.destinationPath, "recovery.json"), "utf8")
  );
  expect(manifest).toMatchObject({
    format: "aio-recovery-input",
    inputSource: source.lease.operationId,
  });
  const finished = (await backend.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  })) as RepositoryRecoveryStatus;
  expect(finished).toMatchObject({ retainedCount: 0, completedCount: 1 });
  await expect(fs.stat(source.directory)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await fs.mkdir(source.directory);
  await fs.writeFile(path.join(source.directory, "later"), "new owner");
  await backend.call("repositories.releaseInput", source.lease);
  await retain(input);
  await backend.call("repositories.finishRecovery", {
    siteId: site.siteId,
    operationId,
  });
  const tidy = (await backend.call("repositories.tidyRecovery", {
    siteId: site.siteId,
  })) as RepositoryRecoveryStatus;
  expect(tidy.completed[0].storage?.phase).toBe("complete");
  await expect(
    backend.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId,
      directory,
    })
  ).resolves.toMatchObject({ completedCount: 1 });
  expect(await fs.readFile(path.join(source.directory, "later"), "utf8")).toBe(
    "new owner"
  );
});
it("rejects live ownership and stale reviews, then archives edited sealed inputs only after explicit handoff", async () => {
  const operationId = crypto.randomUUID(),
    lease = (await backend!.call("repositories.beginInput", {
      operationId,
      pid: process.pid,
    })) as RepositoryInputLease;
  const directory = path.join(root, ...lease.directory.split("/"));
  expect((await read()).inputs![0].reviewToken).toBeUndefined();
  await expect(
    backend!.call("repositories.retainInput", {
      operationId,
      reviewToken: "a".repeat(64),
    })
  ).rejects.toThrow("持有");
  await fs.writeFile(path.join(directory, "files.json"), "[]");
  await fs.writeFile(path.join(directory, "0.bin"), "accepted bytes");
  await backend!.call("repositories.sealInput", lease);
  await fs.writeFile(path.join(directory, "0.bin"), "external edit");
  await expect(
    backend!.call("repositories.releaseInput", lease)
  ).rejects.toThrow("修改内容");
  const old = (await read()).inputs![0];
  await fs.mkdir(path.join(directory, "later"));
  await fs.writeFile(path.join(directory, "later/keep"), "new nested content");
  await expect(retain(old)).rejects.toThrow("已变化");
  expect((await read()).retainedCount).toBe(0);
  const accepted = await retain((await read()).inputs![0]),
    site = accepted.retained[0];
  const saveAt = await destination(),
    exportId = crypto.randomUUID();
  const copy = (await backend!.call("repositories.exportRecovery", {
    siteId: site.siteId,
    operationId: exportId,
    directory: saveAt,
  })) as RepositoryRecoveryStatus;
  expect(
    await fs.readFile(
      path.join(copy.retained[0].export!.destinationPath, "backup/later/keep"),
      "utf8"
    )
  ).toBe("new nested content");
  await fs.writeFile(path.join(directory, "0.bin"), "edited after export");
  await expect(
    backend!.call("repositories.finishRecovery", {
      siteId: site.siteId,
      operationId: exportId,
    })
  ).rejects.toThrow("已有变化");
  expect(await fs.readFile(path.join(directory, "0.bin"), "utf8")).toBe(
    "edited after export"
  );
});
it.each(["before registration", "after registration"])(
  "replays a handoff interrupted %s without re-enabling automatic cleanup",
  async (boundary) => {
    const source = await partial(),
      input = await release(source.lease);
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
      throw new Error("simulated registration response loss");
    });
    await expect(retain(input)).rejects.toThrow("response loss");
    await backend!.shutdown();
    backend = new BackendServices({ root });
    await backend.initialize();
    expect(
      await fs.readFile(
        path.join(source.directory, "opaque/nested/partial.sqlite"),
        "utf8"
      )
    ).toBe("unsealed original bytes");
    const pending = (await read()).inputs![0];
    expect(pending).toMatchObject({
      phase: "retained",
      reviewToken: input.reviewToken,
    });
    await fs.writeFile(
      path.join(source.directory, "keep"),
      "written during interrupted handoff"
    );
    await backend.call("repositories.releaseInput", source.lease);
    const accepted = await retain(pending);
    expect(accepted.inputCount).toBeUndefined();
    expect(accepted.retainedCount).toBe(1);
    expect(await fs.readFile(path.join(source.directory, "keep"), "utf8")).toBe(
      "written during interrupted handoff"
    );
  }
);
it("does not follow nested links or export a replaced registered directory", async () => {
  const source = await partial(),
    outside = await destination();
  await fs.writeFile(path.join(outside, "keep"), "external bytes");
  const input = await release(source.lease);
  await fs.symlink(
    outside,
    path.join(source.directory, "linked"),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect((await read()).inputs![0]).toMatchObject({
    reviewProblem: expect.any(String),
  });
  await expect(retain(input)).rejects.toThrow();
  await fs.unlink(path.join(source.directory, "linked"));
  const accepted = await retain((await read()).inputs![0]),
    site = accepted.retained[0];
  const original = source.directory + "-original";
  await fs.rename(source.directory, original);
  await fs.mkdir(source.directory);
  await fs.writeFile(path.join(source.directory, "later"), "replacement owner");
  await expect(
    backend!.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId: crypto.randomUUID(),
      directory: outside,
    })
  ).rejects.toThrow("身份已变化");
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe(
    "external bytes"
  );
  expect(
    await fs.readFile(
      path.join(original, "opaque/nested/partial.sqlite"),
      "utf8"
    )
  ).toBe("unsealed original bytes");
  expect(await fs.readFile(path.join(source.directory, "later"), "utf8")).toBe(
    "replacement owner"
  );
});
it("keeps explicit input handoff and export reachable while unrelated file startup recovery is unresolved", async () => {
  const source = await partial();
  await backend!.shutdown();
  backend = undefined;
  const { RepositoryFileTransaction } = await import("./files");
  const target = path.join(root, "module/config.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "old config");
  const transaction = new RepositoryFileTransaction(root, async () => false);
  try {
    await expect(
      transaction.run(
        "interrupted-startup",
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
    await transaction.close();
  }
  backend = new BackendServices({ root });
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const input = await release(source.lease),
    saved = await retain(input);
  const site = saved.retained.find((site) => site.kind === "import-input")!;
  expect(saved.pendingCount).toBe(1);
  const directory = await destination();
  await expect(
    backend.call("repositories.exportRecovery", {
      siteId: site.siteId,
      operationId: crypto.randomUUID(),
      directory,
    })
  ).resolves.toMatchObject({ pendingCount: 1 });
  expect(await fs.readFile(target, "utf8")).toBe("external config edit");
});
