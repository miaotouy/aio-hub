// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  readRecoveryDirectories,
  cleanupLegacyRecoveryFiles,
} from "./recovery-directories";
let root: string;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-recovery-dirs-"))
  );
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
async function write(relative: string, text: string) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  return file;
}
// Protect the cleanup boundary: only recognized private journals may be consumed; backups and unknown bytes remain user-owned.
it("lists occupied inputs and legacy backups with their actual byte sizes", async () => {
  const directory = path.dirname(
    await write("backend/repository-inputs/current/files.json", "[]")
  );
  const backup = await write(
    "agent-manager/repository-backups/old.json",
    "old agent"
  );
  const unknown = await write(
    "backend/repository-inputs/unregistered/note.txt",
    "manual note"
  );
  const result = await readRecoveryDirectories(root, [
    {
      operationId: "current",
      directory,
      phase: "sealed",
      startedAt: 1,
      active: true,
    },
  ]);
  expect(result).toEqual(
    expect.arrayContaining([
      { path: directory, kind: "input", bytes: 2, active: true },
      { path: path.dirname(backup), kind: "backup", bytes: 9 },
      { path: path.dirname(unknown), kind: "legacy", bytes: 11 },
    ])
  );
});
it("cleans known legacy journals while keeping opaque files and backup directories", async () => {
  const journal = await write(
    "backend/repository-restores/exports/old/transfers/journal.sqlite",
    "obsolete ledger"
  );
  const wal = await write(
    "backend/repository-restores/exports/old/transfers/journal.sqlite-wal",
    "obsolete wal"
  );
  const unknown = await write(
    "backend/repository-restores/exports/old/keep.txt",
    "manual bytes"
  );
  const backup = await write("llm-chat/backups/journal.sqlite", "user backup");
  await cleanupLegacyRecoveryFiles(root);
  await expect(fs.stat(journal)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.stat(wal)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(unknown, "utf8")).toBe("manual bytes");
  expect(await fs.readFile(backup, "utf8")).toBe("user backup");
  await cleanupLegacyRecoveryFiles(root);
});
it("leaves redirected legacy directories and their external journal files untouched", async () => {
  const external = path.dirname(
    await write("outside/journal.sqlite", "external bytes")
  );
  const legacy = path.join(root, "backend/repository-transfer");
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  await fs.symlink(
    external,
    legacy,
    process.platform === "win32" ? "junction" : "dir"
  );
  const result = await readRecoveryDirectories(root, []);
  expect(result.find((item) => item.path === legacy)).toMatchObject({
    kind: "legacy",
    problem: expect.any(String),
  });
  await cleanupLegacyRecoveryFiles(root);
  expect(await fs.readFile(path.join(external, "journal.sqlite"), "utf8")).toBe(
    "external bytes"
  );
});
