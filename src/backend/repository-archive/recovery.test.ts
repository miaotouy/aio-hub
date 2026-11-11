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
    directories: [],
    issues: [],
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
    directories: [],
    issues: [],
  });
});
it("keeps unresolved old physical reports and before-images available for manual repair", async () => {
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
  expect(
    await fs.readFile(
      path.join(status.issues[0].backupPath, "previous"),
      "utf8"
    )
  ).toBe("old");
  await backend.call("repositories.cleanupRecovery", null);
  expect(
    await fs.readFile(
      path.join(status.issues[0].backupPath, "previous"),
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

it("ignores old rescue records, exposes their directories and clears bookkeeping without consuming retained user bytes", async () => {
  const dbpath = path.join(root, REPOSITORY_RESTORE_ROOT, "journal.sqlite");
  await fs.mkdir(path.dirname(dbpath), { recursive: true });
  const db = new DatabaseSync(dbpath);
  db.exec(
    "CREATE TABLE retained_replacements(id TEXT PRIMARY KEY,record TEXT); INSERT INTO retained_replacements VALUES('old','unreadable old state');"
  );
  db.close();
  const legacy = path.join(
    root,
    REPOSITORY_RESTORE_ROOT,
    "exports/old/keep.txt"
  );
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  await fs.writeFile(legacy, "legacy bytes");
  backend = new BackendServices({ root });
  await backend.initialize();
  expect((await call("repositories.readRecovery")).directories).toEqual(
    expect.arrayContaining([
      {
        path: path.join(root, REPOSITORY_RESTORE_ROOT, "exports"),
        kind: "legacy",
        bytes: 12,
      },
    ])
  );
  await backend.call("repositories.cleanupRecovery", null);
  expect(await fs.readFile(legacy, "utf8")).toBe("legacy bytes");
  await expect(backend.call("sessions.list", null)).resolves.toBeDefined();
  const after = new DatabaseSync(dbpath);
  try {
    expect(
      after
        .prepare(
          "SELECT name FROM sqlite_master WHERE name='retained_replacements'"
        )
        .get()
    ).toBeUndefined();
  } finally {
    after.close();
  }
});
