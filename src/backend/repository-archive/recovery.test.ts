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
  backend = new BackendServices({ root });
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
    completedCount: 0,
    completed: [],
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
  backend = new BackendServices({ root });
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
    completedCount: 0,
    completed: [],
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  operationId: string = crypto.randomUUID()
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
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
  backend = new BackendServices({ root });
  await backend.initialize();
  expect((await call("repositories.readRecovery")).retained[0].export).toEqual(
    copied!.retained[0].export
  );
  expect(await fs.readFile(output, "utf8")).toBe("old");
});

async function copiedSite() {
  const site = await retainedSite();
  const directory = await destination();
  const status = await exportSite(site.siteId, directory);
  const copy = status.retained[0].export!;
  const bundle = path.join(
    root,
    REPOSITORY_RESTORE_ROOT,
    "exports",
    copy.operationId,
    "bundle"
  );
  return { site, copy, bundle };
}
async function finishSite(siteId: string, operationId: string) {
  return (await backend!.call("repositories.finishRecovery", {
    siteId,
    operationId,
  })) as RepositoryRecoveryStatus;
}
it("explicitly transfers a verified site, clears only original and working bytes and keeps completed provenance across restart", async () => {
  const site = await retainedSite();
  await fs.mkdir(path.join(site.stagePath, "empty"), { recursive: true });
  await fs.writeFile(path.join(site.stagePath, "pending"), "pending bytes");
  const directory = await destination();
  const copy = (await exportSite(site.siteId, directory)).retained[0].export!;
  const bundle = path.join(
    root,
    REPOSITORY_RESTORE_ROOT,
    "exports",
    copy.operationId,
    "bundle"
  );
  const manifest = await fs.readFile(
    path.join(copy.destinationPath, "recovery.json"),
    "utf8"
  );
  const status = await finishSite(site.siteId, copy.operationId);
  expect(status).toMatchObject({
    retainedCount: 0,
    retained: [],
    completedCount: 1,
    restartRequired: true,
    completed: [
      {
        siteId: site.siteId,
        cleanup: {
          phase: "complete",
          operationId: copy.operationId,
          completedAt: expect.any(Number),
        },
      },
    ],
  });
  expect(status.completed[0].cleanup?.rescuePath).toBeUndefined();
  await expect(fs.lstat(site.backupPath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(fs.lstat(site.stagePath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(fs.lstat(bundle)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/previous"),
      "utf8"
    )
  ).toBe("old");
  expect(
    await fs.readFile(path.join(copy.destinationPath, "stage/pending"), "utf8")
  ).toBe("pending bytes");
  expect(
    (
      await fs.stat(path.join(copy.destinationPath, "stage/empty"))
    ).isDirectory()
  ).toBe(true);
  expect(
    await fs.readFile(path.join(copy.destinationPath, "recovery.json"), "utf8")
  ).toBe(manifest);
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
  expect((await call("repositories.readRecovery")).completed).toEqual(
    status.completed
  );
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
  // A lost final response cannot grant permission to consume later user files.
  await fs.mkdir(site.backupPath);
  await fs.writeFile(path.join(site.backupPath, "later"), "later user data");
  await fs.rename(
    path.dirname(site.targetPath),
    path.join(root, "saved-completed-parent")
  );
  const redirected = await destination();
  await fs.symlink(
    redirected,
    path.dirname(site.targetPath),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect(
    (await exportSite(site.siteId, directory, copy.operationId)).completedCount
  ).toBe(1);
  expect(await fs.readdir(redirected)).toEqual([]);
  await fs.rename(copy.destinationPath, path.join(directory, "moved-copy"));
  expect(
    (await finishSite(site.siteId, copy.operationId)).completed[0].cleanup
  ).toEqual(status.completed[0].cleanup);
  expect(
    await fs.readFile(
      path.join(
        root,
        "saved-completed-parent",
        path.basename(site.backupPath),
        "later"
      ),
      "utf8"
    )
  ).toBe("later user data");
  await expect(exportSite(site.siteId, directory)).rejects.toThrow("最终确认");
});
it.each([
  "source bytes",
  "source replacement",
  "unknown source",
  "destination bytes",
  "private bytes",
])("refuses %s before accepting any cleanup", async (kind) => {
  const { site, copy, bundle } = await copiedSite();
  if (kind === "source bytes")
    await fs.writeFile(
      path.join(site.backupPath, "previous"),
      "edited original"
    );
  if (kind === "source replacement") {
    await fs.rename(
      path.join(site.backupPath, "previous"),
      path.join(root, "saved-original")
    );
    await fs.writeFile(path.join(site.backupPath, "previous"), "old");
  }
  if (kind === "unknown source")
    await fs.writeFile(path.join(site.backupPath, "unregistered"), "new data");
  if (kind === "destination bytes")
    await fs.writeFile(
      path.join(copy.destinationPath, "backup/previous"),
      "modified copy"
    );
  if (kind === "private bytes")
    await fs.writeFile(path.join(bundle, "backup/previous"), "modified cache");
  await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
    kind.startsWith("source") || kind === "unknown source"
      ? "已有变化"
      : "副本内容"
  );
  const status = await call("repositories.readRecovery");
  expect(status).toMatchObject({ retainedCount: 1, completedCount: 0 });
  expect(status.retained[0].cleanup).toBeUndefined();
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe(kind === "source bytes" ? "edited original" : "old");
  expect(await fs.readFile(path.join(bundle, "backup/previous"), "utf8")).toBe(
    kind === "private bytes" ? "modified cache" : "old"
  );
});
it("requires a durable accepted cleanup record before removing original content", async () => {
  const { site, copy, bundle } = await copiedSite();
  const journal = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  try {
    journal.exec(
      "CREATE TRIGGER reject_cleanup BEFORE INSERT ON retained_recovery_cleanup BEGIN SELECT RAISE(ABORT,'cleanup acceptance failed'); END;"
    );
    await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
      "cleanup acceptance failed"
    );
    expect(
      await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
    ).toBe("old");
    expect(
      await fs.readFile(path.join(bundle, "backup/previous"), "utf8")
    ).toBe("old");
    expect(
      (await call("repositories.readRecovery")).retained[0].cleanup
    ).toBeUndefined();
    journal.exec("DROP TRIGGER reject_cleanup");
  } finally {
    journal.close();
  }
  expect((await finishSite(site.siteId, copy.operationId)).completedCount).toBe(
    1
  );
});
it("resumes partly consumed original content after restart and protects the complete rescue plus request binding", async () => {
  const site = await retainedSite();
  await fs.writeFile(
    path.join(site.backupPath, "z-extra"),
    "extra retained bytes"
  );
  const directory = await destination();
  const copy = (await exportSite(site.siteId, directory)).retained[0].export!;
  const original = fs.unlink.bind(fs);
  const hook = vi.spyOn(fs, "unlink").mockImplementation((async (filename) => {
    if (String(filename) === path.join(site.backupPath, "previous"))
      throw new Error("source temporarily busy");
    return original(filename);
  }) as typeof fs.unlink);
  try {
    await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
      "source temporarily busy"
    );
  } finally {
    hook.mockRestore();
  }
  const pending = (await call("repositories.readRecovery")).retained[0];
  expect(pending.cleanup).toMatchObject({
    phase: "sources",
    operationId: copy.operationId,
  });
  await expect(
    fs.lstat(path.join(site.backupPath, "z-extra"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await fs.readFile(
      path.join(pending.cleanup!.rescuePath!, "backup/z-extra"),
      "utf8"
    )
  ).toBe("extra retained bytes");
  await expect(finishSite(site.siteId, crypto.randomUUID())).rejects.toThrow(
    "原确认"
  );
  await expect(exportSite(site.siteId, directory)).rejects.toThrow("最终确认");
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
  expect((await finishSite(site.siteId, copy.operationId)).completedCount).toBe(
    1
  );
  expect(
    await fs.readFile(path.join(copy.destinationPath, "backup/z-extra"), "utf8")
  ).toBe("extra retained bytes");
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
});
it("resumes partly consumed working bytes, retaining external edits to the remaining rescue until they are moved aside", async () => {
  const { site, copy, bundle } = await copiedSite();
  const original = fs.unlink.bind(fs);
  const previous = path.join(bundle, "backup/previous");
  const hook = vi.spyOn(fs, "unlink").mockImplementation((async (filename) => {
    if (String(filename) === previous)
      throw new Error("cache temporarily busy");
    return original(filename);
  }) as typeof fs.unlink);
  try {
    await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
      "cache temporarily busy"
    );
  } finally {
    hook.mockRestore();
  }
  expect(
    (await call("repositories.readRecovery")).retained[0].cleanup
  ).toMatchObject({ phase: "cache", rescuePath: bundle });
  await expect(fs.lstat(site.backupPath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    fs.lstat(path.join(bundle, "recovery.json"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  await fs.writeFile(previous, "externally changed rescue");
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
  await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
    "新增、替换或修改"
  );
  expect(await fs.readFile(previous, "utf8")).toBe("externally changed rescue");
  await fs.rename(previous, path.join(root, "saved-rescue-edit"));
  expect((await finishSite(site.siteId, copy.operationId)).completedCount).toBe(
    1
  );
  expect(await fs.readFile(path.join(root, "saved-rescue-edit"), "utf8")).toBe(
    "externally changed rescue"
  );
});
it.each(["cache", "complete"])(
  "recovers a lost %s checkpoint after physical cleanup and a new backend owner",
  async (phase) => {
    const { site, copy } = await copiedSite();
    const journal = new DatabaseSync(
      path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
    );
    try {
      journal.exec(
        `CREATE TRIGGER fail_cleanup_checkpoint BEFORE UPDATE ON retained_recovery_cleanup WHEN json_extract(NEW.record,'$.phase')='${phase}' BEGIN SELECT RAISE(ABORT,'lost cleanup checkpoint'); END;`
      );
      await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
        "lost cleanup checkpoint"
      );
      journal.exec("DROP TRIGGER fail_cleanup_checkpoint");
    } finally {
      journal.close();
    }
    const pending = (await call("repositories.readRecovery")).retained[0];
    expect(pending.cleanup!.phase).toBe(
      phase === "cache" ? "sources" : "cache"
    );
    if (phase === "complete") {
      await fs.writeFile(site.stagePath, "later staging bytes");
      await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
        "仍有内容"
      );
      expect(await fs.readFile(site.stagePath, "utf8")).toBe(
        "later staging bytes"
      );
      await fs.rename(site.stagePath, path.join(root, "saved-later-staging"));
    }
    await expect(fs.lstat(site.backupPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await backend!.shutdown();
    backend = new BackendServices({ root });
    await backend.initialize();
    expect(
      (await finishSite(site.siteId, copy.operationId)).completedCount
    ).toBe(1);
    expect(
      await fs.readFile(
        path.join(copy.destinationPath, "backup/previous"),
        "utf8"
      )
    ).toBe("old");
  }
);
it("keeps a complete rescue when the destination changes during original cleanup, then resumes after repair", async () => {
  const { site, copy, bundle } = await copiedSite();
  const previous = path.join(site.backupPath, "previous"),
    output = path.join(copy.destinationPath, "backup/previous");
  const original = fs.unlink.bind(fs);
  let changed = false;
  const hook = vi.spyOn(fs, "unlink").mockImplementation((async (filename) => {
    if (String(filename) === previous && !changed) {
      changed = true;
      await fs.writeFile(output, "changed during cleanup");
    }
    return original(filename);
  }) as typeof fs.unlink);
  try {
    await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
      "副本内容"
    );
  } finally {
    hook.mockRestore();
  }
  expect(await fs.readFile(path.join(bundle, "backup/previous"), "utf8")).toBe(
    "old"
  );
  expect(await fs.readFile(output, "utf8")).toBe("changed during cleanup");
  expect(
    (await call("repositories.readRecovery")).retained[0].cleanup!.rescuePath
  ).toBe(bundle);
  await fs.writeFile(output, "old");
  expect((await finishSite(site.siteId, copy.operationId)).completedCount).toBe(
    1
  );
});
it("protects a replaced original parent during continuation and resumes only after restoring its original identity", async () => {
  const { site, copy } = await copiedSite();
  const original = fs.unlink.bind(fs);
  const hook = vi.spyOn(fs, "unlink").mockImplementation((async (filename) => {
    if (String(filename) === path.join(site.backupPath, "previous"))
      throw new Error("hold original");
    return original(filename);
  }) as typeof fs.unlink);
  try {
    await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
      "hold original"
    );
  } finally {
    hook.mockRestore();
  }
  const directory = path.dirname(site.targetPath),
    savedDirectory = path.join(root, "original-parent");
  await fs.rename(directory, savedDirectory);
  await fs.mkdir(site.backupPath, { recursive: true });
  await fs.writeFile(
    path.join(site.backupPath, "previous"),
    "new parent user data"
  );
  await expect(finishSite(site.siteId, copy.operationId)).rejects.toThrow(
    "父目录身份"
  );
  expect(
    await fs.readFile(path.join(site.backupPath, "previous"), "utf8")
  ).toBe("new parent user data");
  await fs.rename(directory, path.join(root, "saved-new-parent"));
  await fs.rename(savedDirectory, directory);
  expect((await finishSite(site.siteId, copy.operationId)).completedCount).toBe(
    1
  );
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
});
it("takes over the durable cache checkpoint after a real Bun process exits during cleanup", async () => {
  const { site, copy, bundle } = await copiedSite();
  await backend!.shutdown();
  backend = undefined;
  const script = path.join(root, "crash-cleanup.mjs");
  await fs.writeFile(
    script,
    `
    import fs from "node:fs/promises";
    import path from "node:path";
    import {BackendServices} from ${JSON.stringify(fileURLToPath(new URL("../services.ts", import.meta.url)))};
    const backend = new BackendServices({ root: ${JSON.stringify(root)} });
    await backend.initialize();
    const original = fs.unlink.bind(fs);
    fs.unlink = async filename => {
      if (String(filename) === ${JSON.stringify(path.join(bundle, "backup/previous"))}) {
        console.log("AIO_CACHE_CLEANUP_CHECKPOINT");
        await new Promise(() => setInterval(() => {}, 1000));
      }
      return original(filename);
    };
    await backend.call("repositories.finishRecovery", ${JSON.stringify({ siteId: site.siteId, operationId: copy.operationId })});
    throw Error("expected exit at physical cache cleanup");
  `
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    killed = false;
  child.stdout.on("data", (data) => {
    output += data;
    if (!killed && output.includes("AIO_CACHE_CLEANUP_CHECKPOINT"))
      killed = child.kill("SIGKILL");
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(killed, output).toBe(true);
  expect(code, output).not.toBe(0);
  expect(await fs.readFile(path.join(bundle, "backup/previous"), "utf8")).toBe(
    "old"
  );
  await expect(
    fs.lstat(path.join(bundle, "recovery.json"))
  ).rejects.toMatchObject({ code: "ENOENT" });
  // The owner has exited. Age only its known lock directory instead of waiting through the stale interval.
  const stale = new Date(Date.now() - 60000);
  await fs.utimes(
    path.join(root, REPOSITORY_RESTORE_ROOT + ".lock"),
    stale,
    stale
  );
  backend = new BackendServices({ root });
  await backend.initialize();
  expect(
    (await call("repositories.readRecovery")).retained[0].cleanup
  ).toMatchObject({ phase: "cache", operationId: copy.operationId });
  expect((await finishSite(site.siteId, copy.operationId)).completedCount).toBe(
    1
  );
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/previous"),
      "utf8"
    )
  ).toBe("old");
});

// Historical storage contracts: preserve every registered generation before removing private workspaces;
// resume consumed checkpoints, keep later user files and permanent import fences, and reclaim physical metadata.
function recoveryDatabase<T>(work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(
    path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite")
  );
  try {
    return work(db);
  } finally {
    db.close();
  }
}
function storageLedger(siteId: string) {
  return recoveryDatabase((db) =>
    JSON.parse(
      String(
        db
          .prepare(
            "SELECT record FROM retained_recovery_storage WHERE site_id=?"
          )
          .get(siteId)!.record
      )
    )
  );
}
async function tidySite(siteId: string) {
  return (await backend!.call("repositories.tidyRecovery", {
    siteId,
  })) as RepositoryRecoveryStatus;
}
const exportRoot = (id: string) =>
  path.join(root, REPOSITORY_RESTORE_ROOT, "exports", id);
async function completedSite() {
  const result = await copiedSite();
  await finishSite(result.site.siteId, result.copy.operationId);
  return result;
}
it("archives old generations and incomplete workspaces, compacts provenance and keeps copy verification and late import fences", async () => {
  const site = await retainedSite(),
    directory = await destination();
  const first = (await exportSite(site.siteId, directory)).retained[0].export!;
  await fs.writeFile(path.join(site.backupPath, "previous"), "second version");
  const partialId = crypto.randomUUID();
  recoveryDatabase((db) =>
    db.exec(
      "CREATE TRIGGER lost_export_receipt BEFORE UPDATE ON retained_recovery_exports BEGIN SELECT RAISE(ABORT,'lost export receipt'); END;"
    )
  );
  await expect(exportSite(site.siteId, directory, partialId)).rejects.toThrow(
    "lost export receipt"
  );
  recoveryDatabase((db) => db.exec("DROP TRIGGER lost_export_receipt"));
  await fs.unlink(path.join(exportRoot(partialId), "bundle/backup/previous"));
  await fs.writeFile(
    path.join(exportRoot(partialId), "partial-note"),
    "unfinished working bytes"
  );
  await fs.writeFile(path.join(site.backupPath, "previous"), "third version");
  const last = (await exportSite(site.siteId, directory)).retained[0].export!;
  await finishSite(site.siteId, last.operationId);
  const selectedManifest = await fs.readFile(
    path.join(last.destinationPath, "recovery.json"),
    "utf8"
  );
  const decision = recoveryDatabase((db) =>
    String(
      db.prepare("SELECT inspection FROM retained_recovery_decisions").get()!
        .inspection
    )
  );
  const status = await tidySite(site.siteId),
    ledger = storageLedger(site.siteId);
  expect(status.completed[0]).toMatchObject({
    export: { operationId: last.operationId },
    storage: { phase: "complete", completedWorkspaces: 3, totalWorkspaces: 3 },
  });
  expect(
    await fs.readdir(path.join(root, REPOSITORY_RESTORE_ROOT, "exports"))
  ).toEqual([]);
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  expect(
    await fs.readFile(
      path.join(last.destinationPath, "backup/previous"),
      "utf8"
    )
  ).toBe("third version");
  expect(
    await fs.readFile(path.join(last.destinationPath, "recovery.json"), "utf8")
  ).toBe(selectedManifest);
  const firstArchive = ledger.plans.find(
    (p: { sourceId: string }) => p.sourceId === first.operationId
  );
  const archive = path.join(
    directory,
    "AIO-Recovery-" + firstArchive.archiveId
  );
  expect(
    await fs.readFile(
      path.join(archive, "backup/bundle/backup/previous"),
      "utf8"
    )
  ).toBe("old");
  const provenance = JSON.parse(
    await fs.readFile(path.join(archive, "recovery.json"), "utf8")
  );
  expect(provenance.format).toBe("aio-recovery-workspace");
  expect(JSON.parse(provenance.entries[0].info).inspection).toBe(decision);
  const partial = ledger.plans.find(
    (p: { sourceId: string }) => p.sourceId === partialId
  );
  expect(
    await fs.readFile(
      path.join(
        directory,
        "AIO-Recovery-" + partial.archiveId,
        "backup/partial-note"
      ),
      "utf8"
    )
  ).toBe("unfinished working bytes");
  recoveryDatabase((db) => {
    expect(
      db.prepare("SELECT * FROM retained_replacement_entries").all()
    ).toEqual([]);
    expect(
      JSON.parse(
        String(
          db
            .prepare("SELECT inspection FROM retained_recovery_decisions")
            .get()!.inspection
        )
      )
    ).toEqual({ archived: true });
  });
  expect(
    (await exportSite(site.siteId, directory, first.operationId)).completed[0]
      .storage?.phase
  ).toBe("complete");
  await expect(exportSite(site.siteId, directory, partialId)).rejects.toThrow(
    "最终确认"
  );
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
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
});
it("resumes historical source consumption without reopening accepted journals, protects edits and acknowledges completed tidying without deleting later files", async () => {
  const site = await retainedSite(),
    directory = await destination();
  const old = (await exportSite(site.siteId, directory)).retained[0].export!;
  const last = (await exportSite(site.siteId, directory)).retained[0].export!;
  await finishSite(site.siteId, last.operationId);
  const unlink = fs.unlink.bind(fs);
  const hook = vi.spyOn(fs, "unlink").mockImplementation(async (filename) => {
    if (
      String(filename) ===
      path.join(exportRoot(old.operationId), "bundle/backup/previous")
    )
      throw Error("source removal interrupted");
    return unlink(filename);
  });
  try {
    await expect(tidySite(site.siteId)).rejects.toThrow();
  } finally {
    hook.mockRestore();
  }
  const ledger = storageLedger(site.siteId);
  expect(ledger.completedWorkspaces).toBe(0);
  const extra = path.join(exportRoot(old.operationId), "new-user-file");
  await fs.writeFile(extra, "keep added content");
  await expect(tidySite(site.siteId)).rejects.toThrow("新增、替换或修改");
  expect(await fs.readFile(extra, "utf8")).toBe("keep added content");
  await fs.unlink(extra);
  await backend!.shutdown();
  backend = new BackendServices({ root });
  await backend.initialize();
  expect((await tidySite(site.siteId)).completed[0].storage?.phase).toBe(
    "complete"
  );
  for (const id of [old.operationId, ledger.plans[0].archiveId]) {
    await fs.mkdir(exportRoot(id));
    await fs.writeFile(
      path.join(exportRoot(id), "later"),
      "later user content"
    );
  }
  await fs.rename(directory, directory + "-moved");
  destinations.push(directory + "-moved");
  expect((await tidySite(site.siteId)).completed[0].storage?.phase).toBe(
    "complete"
  );
  for (const id of [old.operationId, ledger.plans[0].archiveId])
    expect(await fs.readFile(path.join(exportRoot(id), "later"), "utf8")).toBe(
      "later user content"
    );
});
it("keeps unfinalized sites and redirected historical storage untouched", async () => {
  const { site, copy } = await copiedSite();
  await expect(tidySite(site.siteId)).rejects.toThrow("先完成");
  await finishSite(site.siteId, copy.operationId);
  const outside = await destination(),
    source = exportRoot(copy.operationId),
    saved = source + "-original";
  await fs.writeFile(path.join(outside, "keep"), "outside user content");
  await fs.rename(source, saved);
  await fs.symlink(
    outside,
    source,
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(tidySite(site.siteId)).rejects.toThrow("重定向链接");
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe(
    "outside user content"
  );
  await fs.unlink(source);
  await fs.rename(saved, source);
  expect((await tidySite(site.siteId)).completed[0].storage?.phase).toBe(
    "complete"
  );
});
it("reclaims primary database pages after archival and resumes a failed compaction transaction", async () => {
  const { site, copy } = await completedSite();
  const padding = "provenance payload ".repeat(300000);
  recoveryDatabase((db) => {
    const row = db
      .prepare("SELECT review,inspection FROM retained_recovery_decisions")
      .get()!;
    const inspection = JSON.parse(String(row.inspection));
    inspection.largeFixture = padding;
    db.prepare(
      "UPDATE retained_recovery_decisions SET inspection=? WHERE review=?"
    ).run(JSON.stringify(inspection), row.review);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec(
      "CREATE TRIGGER lose_compaction BEFORE DELETE ON retained_replacement_entries BEGIN SELECT RAISE(ABORT,'compaction failed'); END;"
    );
  });
  const sizeBefore = (
    await fs.stat(path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite"))
  ).size;
  await expect(tidySite(site.siteId)).rejects.toThrow("compaction failed");
  const ledger = storageLedger(site.siteId);
  expect(ledger.completedWorkspaces).toBe(1);
  expect(ledger.compactedAt).toBeUndefined();
  recoveryDatabase((db) => {
    expect(
      String(
        db.prepare("SELECT inspection FROM retained_recovery_decisions").get()!
          .inspection
      )
    ).toContain(padding);
    db.exec("DROP TRIGGER lose_compaction");
  });
  const exec = DatabaseSync.prototype.exec;
  const vacuum = vi
    .spyOn(DatabaseSync.prototype, "exec")
    .mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === "VACUUM") throw Error("page reclaim interrupted");
      return exec.call(this, sql);
    });
  try {
    await expect(tidySite(site.siteId)).rejects.toThrow(
      "page reclaim interrupted"
    );
  } finally {
    vacuum.mockRestore();
  }
  expect(storageLedger(site.siteId)).toMatchObject({
    phase: "working",
    compactedAt: expect.any(Number),
  });
  const status = await tidySite(site.siteId);
  expect(status.completed[0].storage?.phase).toBe("complete");
  const sizeAfter = (
    await fs.stat(path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite"))
  ).size;
  expect(sizeBefore - sizeAfter).toBeGreaterThan(
    Buffer.byteLength(padding) * 0.8
  );
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/previous"),
      "utf8"
    )
  ).toBe("old");
});
it("resumes interrupted scratch cleanup and a lost progress receipt while keeping later recreated private paths", async () => {
  const { site, copy } = await completedSite();
  const unlink = fs.unlink.bind(fs);
  const hook = vi.spyOn(fs, "unlink").mockImplementation(async (filename) => {
    const name = String(filename);
    if (
      name.endsWith(path.join("transfers", "journal.sqlite")) &&
      path.dirname(path.dirname(path.dirname(name))) ===
        path.dirname(exportRoot(copy.operationId)) &&
      !name.startsWith(exportRoot(copy.operationId) + path.sep)
    )
      throw Error("scratch cleanup interrupted");
    return unlink(filename);
  });
  try {
    await expect(tidySite(site.siteId)).rejects.toThrow();
  } finally {
    hook.mockRestore();
  }
  const ledger = storageLedger(site.siteId),
    archiveId = ledger.plans[0].archiveId;
  await expect(fs.lstat(exportRoot(copy.operationId))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const note = path.join(exportRoot(archiveId), "note");
  await fs.writeFile(note, "new scratch content");
  await expect(tidySite(site.siteId)).rejects.toThrow("新增、替换或修改");
  expect(await fs.readFile(note, "utf8")).toBe("new scratch content");
  await fs.unlink(note);
  recoveryDatabase((db) =>
    db.exec(
      "CREATE TRIGGER lose_storage_progress BEFORE UPDATE ON retained_recovery_storage WHEN json_extract(NEW.record,'$.completedWorkspaces')=1 BEGIN SELECT RAISE(ABORT,'lost progress'); END;"
    )
  );
  await expect(tidySite(site.siteId)).rejects.toThrow("lost progress");
  expect(storageLedger(site.siteId).completedWorkspaces).toBe(0);
  for (const id of [copy.operationId, archiveId]) {
    await fs.mkdir(exportRoot(id));
    await fs.writeFile(path.join(exportRoot(id), "later"), "later workspace");
  }
  recoveryDatabase((db) => db.exec("DROP TRIGGER lose_storage_progress"));
  expect((await tidySite(site.siteId)).completed[0].storage?.phase).toBe(
    "complete"
  );
  for (const id of [copy.operationId, archiveId])
    expect(await fs.readFile(path.join(exportRoot(id), "later"), "utf8")).toBe(
      "later workspace"
    );
});
it("waits for a live private transfer owner and preserves unknown journal data", async () => {
  const { FileReplacementJournals } =
    await import("../file-operator/transfer-journal");
  const { site, copy } = await completedSite();
  const owner = new FileReplacementJournals(
    root,
    undefined,
    `${REPOSITORY_RESTORE_ROOT}/exports/${copy.operationId}/transfers`
  );
  const info = await fs.lstat(root);
  await owner.begin({
    taskId: "live-storage",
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
  try {
    await expect(tidySite(site.siteId)).rejects.toThrow("仍由文件传输持有");
    expect((await fs.stat(exportRoot(copy.operationId))).isDirectory()).toBe(
      true
    );
  } finally {
    await owner.close();
  }
  const filename = path.join(
    exportRoot(copy.operationId),
    "transfers/journal.sqlite"
  );
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      "CREATE TABLE unclaimed(payload TEXT); INSERT INTO unclaimed VALUES('unknown journal bytes');"
    );
  } finally {
    db.close();
  }
  await expect(tidySite(site.siteId)).rejects.toThrow("额外内容");
  const held = new DatabaseSync(filename);
  try {
    expect(held.prepare("SELECT payload FROM unclaimed").get()!.payload).toBe(
      "unknown journal bytes"
    );
    held.exec("DROP TABLE unclaimed");
  } finally {
    held.close();
  }
  expect((await tidySite(site.siteId)).completed[0].storage?.phase).toBe(
    "complete"
  );
});
it("keeps a shared adoption inspection until every sibling site hands off its provenance", async () => {
  await interrupted(2);
  backend = new BackendServices({ root });
  await expect(backend.initialize()).rejects.toThrow();
  const review = await call("repositories.readRecovery");
  const retained = (await backend.call("repositories.preserveRecovery", {
    reviewToken: review.reviewToken,
  })) as RepositoryRecoveryStatus;
  expect(retained.retained).toHaveLength(2);
  const directory = await destination();
  for (const site of retained.retained) {
    const copy = (await exportSite(site.siteId, directory)).retained.find(
      (s) => s.siteId === site.siteId
    )!.export!;
    await finishSite(site.siteId, copy.operationId);
  }
  const inspection = recoveryDatabase((db) =>
    String(
      db.prepare("SELECT inspection FROM retained_recovery_decisions").get()!
        .inspection
    )
  );
  await tidySite(retained.retained[0].siteId);
  expect(
    recoveryDatabase((db) =>
      String(
        db.prepare("SELECT inspection FROM retained_recovery_decisions").get()!
          .inspection
      )
    )
  ).toBe(inspection);
  await tidySite(retained.retained[1].siteId);
  expect(
    recoveryDatabase((db) =>
      JSON.parse(
        String(
          db
            .prepare("SELECT inspection FROM retained_recovery_decisions")
            .get()!.inspection
        )
      )
    )
  ).toEqual({ archived: true });
  const replay = (await backend.call("repositories.preserveRecovery", {
    reviewToken: review.reviewToken,
  })) as RepositoryRecoveryStatus;
  expect(replay.completedCount).toBe(2);
});
it("takes over accepted workspace scratch after a real Bun process is forcibly terminated", async () => {
  const { site, copy } = await completedSite();
  await backend!.shutdown();
  backend = undefined;
  const script = path.join(root, "crash-storage.mjs");
  await fs.writeFile(
    script,
    `
    import fs from "node:fs/promises";
    import path from "node:path";
    import {BackendServices} from ${JSON.stringify(fileURLToPath(new URL("../services.ts", import.meta.url)))};
    const backend=new BackendServices({ root: ${JSON.stringify(root)} });await backend.initialize();
    const unlink=fs.unlink.bind(fs);
    fs.unlink=async filename=>{
      const name=String(filename);
      if(name.endsWith(${JSON.stringify(path.join("transfers", "journal.sqlite"))})&&path.dirname(path.dirname(path.dirname(name)))===${JSON.stringify(path.dirname(exportRoot(copy.operationId)))}&&!name.startsWith(${JSON.stringify(exportRoot(copy.operationId) + path.sep)})){
        console.log("AIO_STORAGE_SCRATCH_CHECKPOINT");await new Promise(()=>setInterval(()=>{},1000));
      }
      return unlink(filename);
    };
    await backend.call("repositories.tidyRecovery",{siteId:${JSON.stringify(site.siteId)}});
    throw Error("expected forced termination");
  `
  );
  const child = spawn("bun", [script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    killed = false;
  child.stdout.on("data", (data) => {
    output += data;
    if (!killed && output.includes("AIO_STORAGE_SCRATCH_CHECKPOINT"))
      killed = child.kill("SIGKILL");
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  expect(killed, output).toBe(true);
  expect(code, output).not.toBe(0);
  const ledger = storageLedger(site.siteId);
  expect(ledger.completedWorkspaces).toBe(0);
  const stale = new Date(Date.now() - 60000);
  await fs.utimes(
    path.join(root, REPOSITORY_RESTORE_ROOT + ".lock"),
    stale,
    stale
  );
  backend = new BackendServices({ root });
  await backend.initialize();
  expect((await tidySite(site.siteId)).completed[0].storage?.phase).toBe(
    "complete"
  );
  expect(
    await fs.readdir(path.join(root, REPOSITORY_RESTORE_ROOT, "exports"))
  ).toEqual([]);
  expect(await fs.readFile(site.targetPath, "utf8")).toBe("external edit");
  expect(
    await fs.readFile(
      path.join(copy.destinationPath, "backup/previous"),
      "utf8"
    )
  ).toBe("old");
});
