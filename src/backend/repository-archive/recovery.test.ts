// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { BackendServices } from "../services";
import { REPOSITORY_RESTORE_ROOT } from "./files";
import type { RepositoryRecoveryStatus } from "../../shared/runtime/repository-archive";
let root: string, backend: BackendServices | undefined;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-repository-recovery-"))
  );
});
afterEach(async () => {
  await backend?.shutdown();
  backend = undefined;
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
