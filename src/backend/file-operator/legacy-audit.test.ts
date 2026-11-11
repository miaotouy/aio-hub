// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  FileOperatorSettingsRepository,
  type FileTaskAuditSource,
} from "./settings";
let root: string;
let repository: FileOperatorSettingsRepository;
const empty: FileTaskAuditSource = async () => ({
  entries: [],
  revision: "empty",
});
const sourceFile = () => path.join(root, "aio-file-operator/audit-logs.json");
const configFile = () => path.join(root, "aio-file-operator/config.json");
const backupFile = (raw: string) =>
  path.join(
    root,
    "aio-file-operator/backups",
    `audit-${createHash("sha256").update(raw).digest("hex")}.json`
  );
const entry = (
  timestamp = 1,
  method = "readFile",
  params: Record<string, unknown> = { path: "C:/notes.txt" }
) => ({
  timestamp,
  method,
  params,
  result: {
    success: true,
    message: "private error or content",
    data: "PRIVATE_BODY",
  },
});
async function legacy(raw: string) {
  await fs.mkdir(path.dirname(sourceFile()), { recursive: true });
  await fs.writeFile(sourceFile(), raw, "utf8");
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-legacy-audit-"));
  repository = new FileOperatorSettingsRepository(root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await repository.close();
  await fs.rm(root, { recursive: true, force: true });
});

// Protects the historical log contract across large files, byte preservation and bounded UI summaries.
it("imports large UTF-8 history, keeps the latest 100 alongside current audit, and preserves raw bytes without copying bodies into settings", async () => {
  const body = "历史正文🙂".repeat(250000);
  const raw = JSON.stringify(
    {
      logs: [
        entry(500, "writeFile", { path: "C:/notes.txt", content: body }),
        ...Array.from({ length: 103 }, (_, i) => entry(i + 1)),
        entry(501, "externalFileTransfer", {
          path: "C:/picture.png",
          serverId: "wss://node.invalid/private?token=PRIVATE_TOKEN",
        }),
        entry(502, "PRIVATE_UNKNOWN_METHOD", {
          path: "C:/custom",
          custom: "PRIVATE_FIELD",
        }),
      ],
    },
    null,
    2
  );
  await legacy(raw);
  const before = await repository.read();
  const saved = await repository.save({
    operationId: "change-rule",
    expectedRevision: before.revision,
    config: {
      ...before.config,
      blackListRules: [
        { id: "private", path: path.join(root, "private"), type: "block" },
      ],
    },
  });
  const current: FileTaskAuditSource = async () => ({
    entries: [
      {
        timestamp: Date.now() + 1000,
        method: "读取文件",
        params: { 路径: "C:/current" },
        result: { success: true, message: "操作已完成" },
      },
    ],
    revision: "current",
  });
  const audit = await repository.readAudit(current);
  expect(audit.entries).toHaveLength(100);
  expect(audit.entries[0].timestamp).toBe(9);
  expect(audit.entries).toContainEqual({
    timestamp: 500,
    method: "安全写入文件",
    params: { 路径: "C:/notes.txt", 内容字节数: Buffer.byteLength(body) },
    result: { success: true, message: "操作已完成" },
  });
  expect(audit.entries).toContainEqual(
    expect.objectContaining({
      timestamp: 501,
      method: "原始文件外传",
      params: { 路径: "C:/picture.png", 接收端: "wss://node.invalid" },
    })
  );
  expect(audit.entries).toContainEqual(
    expect.objectContaining({
      timestamp: 502,
      method: "历史文件操作",
      params: { 路径: "C:/custom" },
    })
  );
  expect(audit.entries.slice(-2).map((e) => e.method)).toEqual([
    "新增安全规则",
    "读取文件",
  ]);
  expect((await repository.read()).revision).toBe(saved.revision);
  expect(await fs.readFile(sourceFile(), "utf8")).toBe(raw);
  expect(await fs.readFile(backupFile(raw), "utf8")).toBe(raw);
  const persisted = await fs.readFile(configFile(), "utf8");
  expect(Buffer.byteLength(persisted)).toBeLessThan(1024 * 1024);
  for (const privateText of [
    body.slice(0, 100),
    "PRIVATE_BODY",
    "PRIVATE_TOKEN",
    "PRIVATE_FIELD",
    "PRIVATE_UNKNOWN_METHOD",
    "private error or content",
  ])
    expect(persisted + JSON.stringify(audit)).not.toContain(privateText);
});

it("commits import once across repository instances and keeps clearing durable even if the old writer changes its file", async () => {
  const raw = JSON.stringify({
    logs: [
      entry(),
      {
        ...entry(2, "新增安全规则", {
          path: "C:/private",
          before: "无规则",
          after: "审批",
        }),
        category: "security",
      },
    ],
  });
  await legacy(raw);
  const revision = (await repository.read()).revision;
  const other = new FileOperatorSettingsRepository(root);
  try {
    const [first, second] = await Promise.all([
      repository.readAudit(empty),
      other.readAudit(empty),
    ]);
    expect(first).toEqual(second);
    expect(first.entries[1]).toMatchObject({
      category: "security",
      params: { path: "C:/private", before: "无规则", after: "审批" },
    });
    expect((await repository.read()).revision).toBe(revision);
    await fs.writeFile(sourceFile(), JSON.stringify({ logs: [entry(3)] }));
    expect(await other.readAudit(empty)).toEqual(first);
    const command = {
      operationId: "clear-history",
      expectedAuditRevision: first.revision,
    };
    await repository.clearAudit(command, empty);
    await repository.clearAudit(command, empty);
    await expect(other.clearAudit(command, empty)).rejects.toMatchObject({
      code: "FILE_AUDIT_CONFLICT",
    });
    expect((await other.readAudit(empty)).entries).toEqual([]);
    expect(await fs.readFile(backupFile(raw), "utf8")).toBe(raw);
    const restarted = new FileOperatorSettingsRepository(root);
    try {
      expect((await restarted.readAudit(empty)).entries).toEqual([]);
    } finally {
      await restarted.close();
    }
  } finally {
    await other.close();
  }
});

it("records an empty legacy clear and preserves the observed revision when concurrent audit arrives", async () => {
  const first = await repository.readAudit(empty);
  const updated: FileTaskAuditSource = async () => ({
    entries: [entry(4)],
    revision: "new-task",
  });
  await expect(
    repository.clearAudit(
      { operationId: "stale", expectedAuditRevision: first.revision },
      updated
    )
  ).rejects.toMatchObject({ code: "FILE_AUDIT_CONFLICT" });
  const latest = await repository.readAudit(updated);
  await repository.clearAudit(
    {
      operationId: "clear-empty-history",
      expectedAuditRevision: latest.revision,
    },
    updated
  );
  await legacy(JSON.stringify({ logs: [entry(1)] }));
  expect((await repository.readAudit(empty)).entries).toEqual([]);
});

it("retries a failed settings publication using the original byte backup without duplicating entries", async () => {
  const raw = JSON.stringify({ logs: [entry()] });
  await legacy(raw);
  const rename = fs.rename.bind(fs);
  const publish = vi
    .spyOn(fs, "rename")
    .mockImplementation(async (from, to) => {
      if (to === configFile()) throw Error("disk unavailable");
      return rename(from, to);
    });
  await expect(repository.readAudit(empty)).rejects.toThrow("disk unavailable");
  expect(await fs.readFile(sourceFile(), "utf8")).toBe(raw);
  expect(await fs.readFile(backupFile(raw), "utf8")).toBe(raw);
  await expect(fs.stat(configFile())).rejects.toMatchObject({ code: "ENOENT" });
  publish.mockRestore();
  expect((await repository.readAudit(empty)).entries).toHaveLength(1);
  expect((await repository.readAudit(empty)).entries).toHaveLength(1);
});

it.each(['{"logs":[', '{"logs":[],"logs":[]}', '{"logs":{}}'])(
  "preserves malformed history for repair and imports it after correction: %s",
  async (raw) => {
    await legacy(raw);
    await expect(repository.readAudit(empty)).rejects.toMatchObject({
      code: "FILE_AUDIT_MIGRATION_FAILED",
    });
    expect(await fs.readFile(sourceFile(), "utf8")).toBe(raw);
    await expect(fs.stat(configFile())).rejects.toMatchObject({
      code: "ENOENT",
    });
    await legacy(JSON.stringify({ logs: [entry()] }));
    expect((await repository.readAudit(empty)).entries).toHaveLength(1);
  }
);

it("preserves conflicting backups and accepts mounted backup directories", async () => {
  const raw = JSON.stringify({ logs: [entry()] });
  await legacy(raw);
  await fs.mkdir(path.dirname(backupFile(raw)), { recursive: true });
  await fs.writeFile(backupFile(raw), "unrelated backup");
  await expect(repository.readAudit(empty)).rejects.toMatchObject({
    code: "FILE_AUDIT_MIGRATION_FAILED",
  });
  expect(await fs.readFile(backupFile(raw), "utf8")).toBe("unrelated backup");
  await fs.unlink(backupFile(raw));
  await fs.rmdir(path.dirname(backupFile(raw)));
  const outside = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-audit-outside-")
  );
  try {
    await fs.symlink(
      outside,
      path.dirname(backupFile(raw)),
      process.platform === "win32" ? "junction" : "dir"
    );
    expect((await repository.readAudit(empty)).entries).toHaveLength(1);
    expect(await fs.readFile(backupFile(raw), "utf8")).toBe(raw);
    expect(await fs.readFile(sourceFile(), "utf8")).toBe(raw);
    await fs.unlink(path.dirname(backupFile(raw)));
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
  }
});
