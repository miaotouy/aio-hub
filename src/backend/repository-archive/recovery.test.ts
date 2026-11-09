// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { BackendServices } from "../services";
import { REPOSITORY_RESTORE_ROOT } from "./files";
import type { RepositoryRecoveryStatus } from "../../shared/runtime/repository-archive";
const destinations: string[] = [];
let root: string, backend: BackendServices | undefined;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-repository-recovery-"))
  );
});
afterEach(async () => {
  await backend?.shutdown();
  backend = undefined;
  for (const directory of destinations.splice(0))
    await fs.rm(directory, { recursive: true, force: true });
  await fs.rm(root, { recursive: true, force: true });
});
async function interrupted(count = 1) {
  const script = path.join(root, "prepare.mjs");
  await fs.writeFile(
    script,
    `
    import fs from "node:fs/promises";
    import {RepositoryFileTransaction} from ${JSON.stringify(fileURLToPath(new URL("./files.ts", import.meta.url)))};
    const root=${JSON.stringify(root)};
    await fs.mkdir(root+"/module",{recursive:true});
    const names=${JSON.stringify(Array.from({ length: count }, (_, i) => (i === 0 ? "config" : "companion")))};
    for(const name of names) await fs.writeFile(root+"/module/"+name,"old");
    const files=new RepositoryFileTransaction(root,async()=>false);
    try {
      await files.run("interrupted",names.map(name=>({relative:"module/"+name,content:new TextEncoder().encode("new")})),false,async()=>{
        for(const name of names) await fs.writeFile(root+"/module/"+name,"external edit");throw Error("commit rejected");
      });
      throw Error("expected failed compensation");
    } catch(error) { if(error.code!=="REPOSITORY_FILE_RECOVERY_REQUIRED") throw error; }
    await files.close();
  `
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(code, output).toBe(0);
}
async function call(
  method: "repositories.readRecovery" | "repositories.retryRecovery"
) {
  return (await backend!.call(method, null)) as RepositoryRecoveryStatus;
}
// Recovery RPCs stay reachable after failed initialization; ordinary APIs resume only in a fresh owner.
it("exposes a failed startup, retains an external edit, retries rollback and resumes after restart", async () => {
  await interrupted();
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const status = await call("repositories.readRecovery");
  expect(status).toMatchObject({
    retryAllowed: true,
    restartRequired: false,
    issues: [{ targetPath: path.join(root, "module/config"), retryable: true }],
  });
  expect(await call("repositories.retryRecovery")).toMatchObject({
    retryAllowed: true,
    issues: [{}],
  });
  await fs.rename(
    path.join(root, "module/config"),
    path.join(root, "saved-edit")
  );
  expect(await call("repositories.retryRecovery")).toEqual({
    retryAllowed: false,
    restartRequired: true,
    pendingCount: 0,
    issues: [],
    preserveAllowed: false,
    retainedCount: 0,
    retained: [],
  });
  expect(await fs.readFile(path.join(root, "module/config"), "utf8")).toBe(
    "old"
  );
  expect(await fs.readFile(path.join(root, "saved-edit"), "utf8")).toBe(
    "external edit"
  );
  await expect(backend.call("sessions.list", null)).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  await backend.shutdown();
  backend = new BackendServices(root);
  await backend.initialize();
  await expect(backend.call("sessions.list", null)).resolves.toBeDefined();
  expect(await call("repositories.readRecovery")).toEqual({
    retryAllowed: false,
    restartRequired: false,
    pendingCount: 0,
    issues: [],
    preserveAllowed: false,
    retainedCount: 0,
    retained: [],
  });
});
it("keeps legacy reports for review and allows explicit preservation of their evidence", async () => {
  await interrupted();
  const journal = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  try {
    const row = journal
      .prepare("SELECT id,record FROM replacements LIMIT 1")
      .get()!;
    const record = JSON.parse(String(row.record));
    delete record.recoveryPhase;
    journal
      .prepare("UPDATE replacements SET record=? WHERE id=?")
      .run(JSON.stringify(record), String(row.id));
  } finally {
    journal.close();
  }
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  expect(await call("repositories.readRecovery")).toMatchObject({
    retryAllowed: false,
    issues: [{ retryable: false }],
  });
  expect(await call("repositories.retryRecovery")).toMatchObject({
    retryAllowed: false,
    issues: [{ retryable: false }],
  });
  expect(await fs.readFile(path.join(root, "module/config"), "utf8")).toBe(
    "external edit"
  );
  const status = await call("repositories.readRecovery");
  expect(status.preserveAllowed).toBe(true);
  const preserved = (await backend.call("repositories.preserveRecovery", {
    reviewToken: status.reviewToken,
  })) as RepositoryRecoveryStatus;
  expect(preserved).toMatchObject({
    pendingCount: 0,
    retainedCount: 1,
    restartRequired: true,
  });
  expect(
    await fs.readFile(
      path.join(preserved.retained[0].backupPath, "previous"),
      "utf8"
    )
  ).toBe("old");
});
it("requires a restart before retrying in an initialized backend and validates control arguments", async () => {
  backend = new BackendServices(root);
  await backend.initialize();
  await expect(
    backend.call("repositories.retryRecovery", null)
  ).rejects.toMatchObject({ code: "REPOSITORY_RECOVERY_RESTART_REQUIRED" });
  await expect(
    backend.call("repositories.readRecovery", {})
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(backend.call("sessions.list", null)).resolves.toBeDefined();
});

// Explicit manual resolution adopts a complete reviewed group while keeping physical before-images and provenance.
it("preserves the complete group and its identities across restart, including a lost-response replay", async () => {
  await interrupted(2);
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const status = await call("repositories.readRecovery");
  expect(status).toMatchObject({
    pendingCount: 2,
    preserveAllowed: true,
    retainedCount: 0,
  });
  const token = status.reviewToken!;
  const journal = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  const original = journal
    .prepare("SELECT id,record FROM replacements ORDER BY id")
    .all();
  const entries = journal
    .prepare(
      "SELECT * FROM replacement_entries ORDER BY operation_id,bucket,path"
    )
    .all();
  try {
    const preserved = (await backend.call("repositories.preserveRecovery", {
      reviewToken: token,
    })) as RepositoryRecoveryStatus;
    expect(preserved).toMatchObject({
      pendingCount: 0,
      retainedCount: 2,
      restartRequired: true,
      preserveAllowed: false,
    });
    expect(
      journal
        .prepare("SELECT id,record FROM retained_replacements ORDER BY id")
        .all()
    ).toEqual(original);
    expect(
      journal
        .prepare(
          "SELECT * FROM retained_replacement_entries ORDER BY operation_id,bucket,path"
        )
        .all()
    ).toEqual(entries);
    for (const site of preserved.retained) {
      expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
      expect(
        await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
      ).toBe("old");
    }
  } finally {
    journal.close();
  }
  await expect(backend.call("sessions.list", null)).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  await backend.shutdown();
  backend = new BackendServices(root);
  await backend.initialize();
  await expect(backend.call("sessions.list", null)).resolves.toBeDefined();
  const transfer = crypto.randomUUID();
  for (const [method, payload] of [
    [
      "repositories.importFiles",
      {
        operationId: "interrupted",
        files: `backend/repository-transfer/${transfer}-files.json`,
        merge: false,
      },
    ],
    [
      "repositories.import",
      {
        operationId: "interrupted",
        sessions: `llm-chat/session-transfer/${transfer}.sqlite`,
        merge: false,
      },
    ],
    [
      "sessions.importRepository",
      {
        operationId: "interrupted",
        relative: `llm-chat/session-transfer/${transfer}.sqlite`,
        merge: false,
      },
    ],
  ] as const)
    await expect(backend.call(method, payload)).rejects.toMatchObject({
      code: "REPOSITORY_RECOVERY_MANUALLY_RESOLVED",
    });
  expect(
    await backend.call("repositories.preserveRecovery", { reviewToken: token })
  ).toMatchObject({
    pendingCount: 0,
    retainedCount: 2,
    restartRequired: false,
  });
  for (const site of (await call("repositories.readRecovery")).retained) {
    expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
    expect(
      await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
    ).toBe("old");
  }
});
it("requires a fresh review after the current target changes", async () => {
  await interrupted();
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const review = await call("repositories.readRecovery");
  await fs.writeFile(path.join(root, "module/config"), "changed after review");
  await expect(
    backend.call("repositories.preserveRecovery", {
      reviewToken: review.reviewToken,
    })
  ).rejects.toMatchObject({ code: "REPOSITORY_RECOVERY_REVIEW_CHANGED" });
  const fresh = await call("repositories.readRecovery");
  expect(fresh).toMatchObject({ pendingCount: 1, retainedCount: 0 });
  expect(fresh.reviewToken).not.toBe(review.reviewToken);
  await expect(
    backend.call("repositories.preserveRecovery", {
      reviewToken: fresh.reviewToken,
    })
  ).resolves.toMatchObject({ pendingCount: 0, retainedCount: 1 });
  expect(await fs.readFile(path.join(root, "module/config"), "utf8")).toBe(
    "changed after review"
  );
});
it("rolls back a failed provenance transfer and keeps the original recovery usable after restart", async () => {
  await interrupted();
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const review = await call("repositories.readRecovery");
  const journal = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  try {
    journal.exec(
      "CREATE TRIGGER fail_retention BEFORE INSERT ON retained_replacement_entries BEGIN SELECT RAISE(ABORT,'simulated retention failure'); END;"
    );
    await expect(
      backend.call("repositories.preserveRecovery", {
        reviewToken: review.reviewToken,
      })
    ).rejects.toThrow("simulated retention failure");
    expect(await call("repositories.readRecovery")).toMatchObject({
      pendingCount: 1,
      retainedCount: 0,
      reviewToken: review.reviewToken,
    });
    expect(
      await fs.readFile(
        path.join(review.issues[0].backupPath, "previous"),
        "utf8"
      )
    ).toBe("old");
    journal.exec("DROP TRIGGER fail_retention");
  } finally {
    journal.close();
  }
  await backend.shutdown();
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const fresh = await call("repositories.readRecovery");
  expect(fresh).toMatchObject({ pendingCount: 1, retainedCount: 0 });
  await expect(
    backend.call("repositories.preserveRecovery", {
      reviewToken: fresh.reviewToken,
    })
  ).resolves.toMatchObject({ pendingCount: 0, retainedCount: 1 });
});
it("leaves redirected paths for manual repair and keeps diagnostics reachable", async () => {
  await interrupted();
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const review = await call("repositories.readRecovery");
  await fs.rename(path.join(root, "module"), path.join(root, "saved-module"));
  await fs.mkdir(path.join(root, "other"));
  await fs.writeFile(path.join(root, "other/config"), "redirected content");
  await fs.symlink(
    path.join(root, "other"),
    path.join(root, "module"),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect(await call("repositories.readRecovery")).toMatchObject({
    pendingCount: 1,
    preserveAllowed: false,
  });
  expect((await call("repositories.readRecovery")).reviewToken).toBeUndefined();
  await expect(
    backend.call("repositories.preserveRecovery", {
      reviewToken: review.reviewToken,
    })
  ).rejects.toThrow("重定向链接");
  expect(await fs.readFile(path.join(root, "other/config"), "utf8")).toBe(
    "redirected content"
  );
  expect(
    await fs.readFile(path.join(root, "saved-module/config"), "utf8")
  ).toBe("external edit");
});

async function retainedSite() {
  await interrupted();
  backend = new BackendServices(root);
  await expect(backend.initialize()).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  const review = await call("repositories.readRecovery");
  const status = (await backend.call("repositories.preserveRecovery", {
    reviewToken: review.reviewToken,
  })) as RepositoryRecoveryStatus;
  return status.retained[0];
}
async function exportSite(
  siteId: string,
  directory: string,
  operationId = crypto.randomUUID()
) {
  return (await backend!.call("repositories.exportRecovery", {
    siteId,
    operationId,
    directory,
  })) as RepositoryRecoveryStatus;
}
async function destination() {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-retained-copy-"))
  );
  destinations.push(directory);
  return directory;
}
it("copies retained bytes and provenance, verifies them and keeps current files plus the terminal import fence", async () => {
  const site = await retainedSite();
  await fs.mkdir(path.join(site.stagePath, "empty"), { recursive: true });
  await fs.writeFile(path.join(site.stagePath, "pending"), "staged bytes");
  const status = await exportSite(site.siteId, await destination());
  const copy = status.retained[0].export!;
  expect(copy.verifiedAt).toBeGreaterThanOrEqual(copy.acceptedAt);
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/previous"),
      "utf8"
    )
  ).toBe("old");
  expect(
    await fs.readFile(path.join(copy.destinationPath, "stage/pending"), "utf8")
  ).toBe("staged bytes");
  expect(
    (
      await fs.stat(path.join(copy.destinationPath, "stage/empty"))
    ).isDirectory()
  ).toBe(true);
  const manifest = JSON.parse(
    await fs.readFile(path.join(copy.destinationPath, "recovery.json"), "utf8")
  );
  expect(manifest).toMatchObject({
    format: "aio-recovery-site",
    version: 1,
    targetPath: site.targetPath,
    backupPath: site.backupPath,
    siteId: site.siteId,
    record: { taskId: "interrupted" },
    entries: expect.arrayContaining([
      expect.objectContaining({ bucket: "previous" }),
    ]),
  });
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe("old");
  expect(await fs.readFile(path.join(site.stagePath, "pending"), "utf8")).toBe(
    "staged bytes"
  );
  expect(status).toMatchObject({
    pendingCount: 0,
    retainedCount: 1,
    restartRequired: true,
  });
  await expect(backend!.call("sessions.list", null)).rejects.toMatchObject({
    code: "REPOSITORY_FILE_RECOVERY_REQUIRED",
  });
  await backend!.shutdown();
  backend = new BackendServices(root);
  await backend.initialize();
  expect((await call("repositories.readRecovery")).retained[0].export).toEqual(
    copy
  );
  await expect(
    backend.call("repositories.importFiles", {
      operationId: "interrupted",
      files: "backend/repository-transfer/missing-files.json",
      merge: false,
    })
  ).rejects.toMatchObject({ code: "REPOSITORY_RECOVERY_MANUALLY_RESOLVED" });
});
it("refuses a foreign output and changed request binding, then resumes without overwriting anything", async () => {
  const site = await retainedSite(),
    directory = await destination(),
    operationId = crypto.randomUUID();
  const output = path.join(directory, "AIO-Recovery-" + operationId);
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, "foreign"), "keep me");
  await expect(exportSite(site.siteId, directory, operationId)).rejects.toThrow(
    "副本内容"
  );
  expect(await fs.readFile(path.join(output, "foreign"), "utf8")).toBe(
    "keep me"
  );
  expect(
    (await call("repositories.readRecovery")).retained[0].export
  ).toMatchObject({ operationId, destinationPath: output });
  await expect(
    exportSite(site.siteId, await destination(), operationId)
  ).rejects.toThrow("已受理");
  await fs.rename(output, path.join(directory, "saved-foreign"));
  expect(
    (await exportSite(site.siteId, directory, operationId)).retained[0].export!
      .verifiedAt
  ).toBeDefined();
  expect(
    await fs.readFile(path.join(directory, "saved-foreign/foreign"), "utf8")
  ).toBe("keep me");
});
it("replays a lost export receipt after restart using the exact published copy even if original content changed", async () => {
  const site = await retainedSite(),
    directory = await destination(),
    operationId = crypto.randomUUID();
  const journal = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  try {
    journal.exec(
      "CREATE TRIGGER fail_export_receipt BEFORE UPDATE ON retained_recovery_exports BEGIN SELECT RAISE(ABORT,'lost export receipt'); END;"
    );
    await expect(
      exportSite(site.siteId, directory, operationId)
    ).rejects.toThrow("lost export receipt");
    journal.exec("DROP TRIGGER fail_export_receipt");
  } finally {
    journal.close();
  }
  const output = path.join(directory, "AIO-Recovery-" + operationId);
  const before = await fs.stat(path.join(output, "backup/previous"));
  await fs.writeFile(
    path.join(site.backupPath, "previous"),
    "later source edit"
  );
  await backend!.shutdown();
  backend = new BackendServices(root);
  await backend.initialize();
  const status = await exportSite(site.siteId, directory, operationId);
  expect(status.retained[0].export!.verifiedAt).toBeDefined();
  const after = await fs.stat(path.join(output, "backup/previous"));
  expect([after.dev, after.ino, after.mtimeMs, after.ctimeMs]).toEqual([
    before.dev,
    before.ino,
    before.mtimeMs,
    before.ctimeMs,
  ]);
  expect(await fs.readFile(path.join(output, "backup/previous"), "utf8")).toBe(
    "old"
  );
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe("later source edit");
  await expect(
    exportSite(site.siteId, directory, operationId)
  ).resolves.toMatchObject({ retainedCount: 1 });
});
it.each(["changed bytes", "added file"])(
  "detects %s in a previously verified destination and keeps both sites",
  async (change) => {
    const site = await retainedSite(),
      directory = await destination(),
      operationId = crypto.randomUUID();
    const status = await exportSite(site.siteId, directory, operationId);
    const output = status.retained[0].export!.destinationPath;
    const filename = path.join(
      output,
      change === "changed bytes" ? "backup/previous" : "extra"
    );
    await fs.writeFile(
      filename,
      change === "changed bytes" ? "OLD" : "unregistered"
    );
    await expect(
      exportSite(site.siteId, directory, operationId)
    ).rejects.toThrow("副本内容");
    expect(await fs.readFile(filename, "utf8")).toBe(
      change === "changed bytes" ? "OLD" : "unregistered"
    );
    expect(
      await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
    ).toBe("old");
    expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  }
);
it("rejects redirected source trees and application-private destinations before accepting an export", async () => {
  const site = await retainedSite(),
    directory = await destination();
  await expect(exportSite(site.siteId, root)).rejects.toThrow("独立目录");
  await fs.symlink(
    directory,
    path.join(site.backupPath, "redirect"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(exportSite(site.siteId, directory)).rejects.toThrow("链接");
  expect(
    (await call("repositories.readRecovery")).retained[0].export
  ).toBeUndefined();
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe("old");
  expect(await fs.readdir(directory)).toEqual([]);
});
it("retains an accepted export after preparation fails and refuses changed source bytes on continuation", async () => {
  const site = await retainedSite(),
    directory = await destination(),
    operationId = crypto.randomUUID();
  const original = fs.mkdir.bind(fs);
  const hook = vi.spyOn(fs, "mkdir").mockImplementation(((
    filename: string,
    options: object
  ) => {
    if (String(filename).endsWith(path.sep + "bundle"))
      return Promise.reject(new Error("disk temporarily unavailable"));
    return original(filename, options);
  }) as typeof fs.mkdir);
  try {
    await expect(
      exportSite(site.siteId, directory, operationId)
    ).rejects.toThrow("disk temporarily unavailable");
  } finally {
    hook.mockRestore();
  }
  expect(
    (await call("repositories.readRecovery")).retained[0].export
  ).toMatchObject({ operationId });
  await fs.writeFile(
    path.join(site.backupPath, "previous"),
    "changed after acceptance"
  );
  await backend!.shutdown();
  backend = new BackendServices(root);
  await backend.initialize();
  await expect(exportSite(site.siteId, directory, operationId)).rejects.toThrow(
    "受理后有变化"
  );
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe("changed after acceptance");
  expect(
    (await exportSite(site.siteId, directory)).retained[0].export!.verifiedAt
  ).toBeDefined();
});
it("protects the selected destination identity when the directory is replaced between verifications", async () => {
  const site = await retainedSite(),
    directory = await destination(),
    operationId = crypto.randomUUID();
  const status = await exportSite(site.siteId, directory, operationId);
  const moved = directory + "-saved";
  destinations.push(moved);
  await fs.rename(directory, moved);
  await fs.mkdir(directory);
  await expect(exportSite(site.siteId, directory, operationId)).rejects.toThrow(
    "已受理"
  );
  expect(await fs.readdir(directory)).toEqual([]);
  expect(
    await fs.readFile(
      path.join(
        moved,
        path.basename(status.retained[0].export!.destinationPath),
        "backup/previous"
      ),
      "utf8"
    )
  ).toBe("old");
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe("old");
});
it("drains an admitted physical export before shutdown and preserves its receipt for the next owner", async () => {
  const site = await retainedSite(),
    directory = await destination(),
    operationId = crypto.randomUUID();
  const output = path.join(
    directory,
    "AIO-Recovery-" + operationId,
    "backup/previous"
  );
  let release!: () => void,
    arrived!: () => void,
    held = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reading = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const original = fs.open.bind(fs);
  const hook = vi.spyOn(fs, "open").mockImplementation((async (
    filename: string,
    flags: string,
    mode?: number
  ) => {
    if (!held && String(filename) === output && flags === "r") {
      held = true;
      arrived();
      await gate;
    }
    return original(filename, flags, mode);
  }) as typeof fs.open);
  let copied: RepositoryRecoveryStatus;
  try {
    const work = exportSite(site.siteId, directory, operationId);
    await reading;
    const closing = backend!.shutdown();
    release();
    copied = await work;
    await closing;
  } finally {
    release();
    hook.mockRestore();
  }
  expect(copied!.retained[0].export!.verifiedAt).toBeDefined();
  backend = new BackendServices(root);
  await backend.initialize();
  expect((await call("repositories.readRecovery")).retained[0].export).toEqual(
    copied!.retained[0].export
  );
  expect(await fs.readFile(output, "utf8")).toBe("old");
});
