// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Windows privilege integration runs in its own host, outside the Vitest worker tree. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import setupMetadataRuntime from "../../src/backend/file-metadata-test-setup";
import { configureFileMetadataRuntime } from "../../src/backend/file-operator/metadata";
import { createFileOperatorTool } from "../../src/backend/file-operator/runtime";

if (process.platform !== "win32")
  throw Error("此专项需要具备 SeRestorePrivilege 的 Windows 身份");
const run = promisify(execFile);
const base = path.resolve(".tmp/file-metadata-foreign-owner");
await fs.mkdir(base, { recursive: true });
const root = await fs.mkdtemp(path.join(base, "run-"));
const fixture = path.join(root, "fixture"),
  files = path.join(root, "files"),
  runtime = path.join(root, "runtime");
console.log(`外部所有者专项：${root}`);
await setupMetadataRuntime({
  config: { env: { AIO_FILE_METADATA_RUNTIME_ROOT: runtime } },
});
configureFileMetadataRuntime(runtime);
await run(
  "powershell.exe",
  [
    "-NoProfile",
    "-NonInteractive",
    "-File",
    path.resolve("scripts/tests/prepare-file-metadata-foreign-owner.ps1"),
    "-Root",
    fixture,
  ],
  { windowsHide: true }
);
await fs.mkdir(files);
const reader = path.join(root, "read-security.ps1");
await fs.writeFile(
  reader,
  "$ErrorActionPreference='Stop'; $p=$args[0]; $s=[Security.AccessControl.AccessControlSections]'Owner,Group,Access'; $a=if([IO.Directory]::Exists($p)){[IO.Directory]::GetAccessControl($p,$s)}else{[IO.File]::GetAccessControl($p,$s)}; $a.GetSecurityDescriptorSddlForm($s)",
  "utf8"
);
const descriptor = async (filename: string) =>
  (
    await run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", reader, filename],
      {
        windowsHide: true,
      }
    )
  ).stdout.trim();
const privileges = async () =>
  (await run("whoami.exe", ["/priv"], { windowsHide: true })).stdout;
const beforePrivileges = await privileges();
const tool = createFileOperatorTool(path.join(root, "app"), {
  loadPolicy: async () => ({
    sandboxMode: "whitelist",
    allowedDirectories: [fixture, files],
    blackListRules: [],
    maxFileSize: 1024 * 1024,
  }),
});
const results: {
  directory: boolean;
  source: string;
  target: string;
  security: string;
}[] = [];
try {
  for (const directory of [false, true]) {
    const source = path.join(fixture, directory ? "folder" : "source");
    const target = path.join(
      files,
      directory ? "folder-import" : "file-import"
    );
    const body = directory ? path.join(source, "child") : source;
    const expected = await descriptor(source),
      expectedBody = await descriptor(body);
    assert.match(expected, /O:S-1-5-21-12345-23456-34567-4242/);
    const before = await fs.stat(source, { bigint: true });
    await tool.methods
      .find((entry) => entry.metadata.name === "transfer")!
      .invoke(
        { mode: "copy", sourcePath: source, targetPath: target },
        {
          taskId: crypto.randomUUID(),
          settings: {},
          signal: new AbortController().signal,
          reportProgress() {},
          requestApproval: async () => {
            throw Error("Unexpected approval");
          },
        }
      );
    const targetBody = directory ? path.join(target, "child") : target;
    assert.equal(await descriptor(target), expected);
    assert.equal(await descriptor(targetBody), expectedBody);
    assert.equal(await fs.readFile(targetBody, "utf8"), "foreign owner body");
    assert.deepEqual(
      await fs.readFile(targetBody + ":binary"),
      Buffer.from([0, 255, 42])
    );
    const after = await fs.stat(source, { bigint: true });
    assert.deepEqual([after.dev, after.ino], [before.dev, before.ino]);
    assert.equal(await descriptor(source), expected);
    assert.equal(await fs.readFile(body, "utf8"), "foreign owner body");
    assert.deepEqual(
      await fs.readFile(body + ":binary"),
      Buffer.from([0, 255, 42])
    );
    results.push({ directory, source, target, security: expected });
  }
  const afterPrivileges = await privileges();
  assert.equal(afterPrivileges, beforePrivileges);
  await fs.writeFile(
    path.join(root, "result.json"),
    JSON.stringify(
      { ok: true, results, beforePrivileges, afterPrivileges },
      null,
      2
    )
  );
  console.log(
    "文件与目录导入通过；所有者、组、DACL、正文、备用流及进程特权保持。"
  );
} finally {
  await tool.dispose?.();
}
