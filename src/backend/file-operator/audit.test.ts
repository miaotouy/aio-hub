// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { BackendServices } from "../services";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import { projectFileTaskAudit } from "./settings";
import type {
  ToolArguments,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import type { FileOperatorAuditSnapshot } from "../../shared/file-operator/settings";
let root: string;
let services: BackendServices;
beforeEach(async () => {
  root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-file-audit-"))
  );
  services = new BackendServices({ root });
  await services.initialize();
});
afterEach(async () => {
  await services.shutdown();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const filename = () => path.join(root, "workspace", "note.txt");
async function audit() {
  return (await services.call(
    "fileOperator.readAudit",
    null
  )) as FileOperatorAuditSnapshot;
}
async function settings(update: Record<string, unknown>) {
  const current = await services.fileSettings.read();
  return services.fileSettings.save({
    operationId: crypto.randomUUID(),
    expectedRevision: current.revision,
    config: { ...current.config, ...update },
  });
}
async function wait(
  task: ToolTaskSnapshot,
  status?: ToolTaskSnapshot["status"]
) {
  for (let index = 0; index < 300; index++) {
    const snapshot = (await services.tools.read(task.id)).snapshot;
    if (
      status
        ? snapshot.status === status
        : ["completed", "failed", "cancelled", "interrupted"].includes(
            snapshot.status
          )
    )
      return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("文件任务未到达预期状态");
}
async function submit(
  method: string,
  args: ToolArguments,
  operationId = crypto.randomUUID()
) {
  const command = { operationId, toolId: "aio-file-operator", method, args };
  const task = await services.tools.submitUser(command);
  return { command, task: await wait(task) };
}
// Protects the public audit payload, capture-time switch, durable receipt and reconnect contract.
it("projects accepted file outcomes and bounded descriptive parameters without returning file bodies, and preserves capture decisions across restart", async () => {
  const secret = "private document body\n";
  const written = await submit("write", {
    mode: "write",
    path: filename(),
    content: secret,
    allowOverwrite: true,
  } as ToolArguments);
  expect(written.task.status, JSON.stringify(written.task.error)).toBe(
    "completed"
  );
  expect((await audit()).entries).toEqual([
    {
      timestamp: written.task.updatedAt,
      method: "写入或追加文本",
      params: {
        路径: filename(),
        允许覆盖: "是",
        操作: "写入",
        内容字节数: Buffer.byteLength(secret),
        文件字节数: Buffer.byteLength(secret),
      },
      result: { success: true, message: "操作已完成" },
    },
  ]);
  const read = await submit("read_file", {
    path: filename(),
    startLine: 1,
    endLine: 1,
  });
  const failed = await submit("read_file", {
    path: path.join(root, "outside.txt"),
  });
  expect(failed.task.status).toBe("failed");
  await services.tools.submitUser(written.command);
  await settings({ enableAuditLog: false });
  const hidden = await submit("read_file", { path: filename() });
  await settings({ enableAuditLog: true });
  expect(hidden.task.requestSummary).toBe(null);
  const before = await audit();
  expect(before.entries).toHaveLength(3);
  expect(
    before.entries.find(
      (entry) =>
        entry.timestamp === failed.task.updatedAt && !entry.result.success
    )?.params
  ).toEqual({ 路径: path.join(root, "outside.txt") });
  expect(
    before.entries.find(
      (entry) => entry.method === "读取文件" && entry.result.success
    )?.params
  ).toMatchObject({ 起始行: 1, 结束行: 1 });
  expect(
    (await services.tools.read(read.task.id)).snapshot.result
  ).toMatchObject({ data: { content: secret } });
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect(await audit()).toEqual(before);
  expect((await services.tools.submitUser(written.command)).id).toBe(
    written.task.id
  );
});
// Protects concurrent completion and clearing: accepted work and general task records survive a page-level clear.
it("clears the observed audit atomically, retains in-flight approvals and later outcomes, and rejects stale clears without deleting task receipts", async () => {
  await fs.mkdir(path.dirname(filename()), { recursive: true });
  await fs.writeFile(filename(), "approved\n");
  await settings({
    sandboxMode: "blacklist",
    blackListRules: [{ id: "approval", path: filename(), type: "approve" }],
  });
  const accepted = await services.tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "aio-file-operator",
    method: "read_file",
    args: { path: filename() },
  });
  const waiting = await wait(accepted, "waitingApproval");
  const observed = await audit();
  expect(observed.entries.length).toBeGreaterThan(0);
  const clear = {
    operationId: crypto.randomUUID(),
    expectedAuditRevision: observed.revision,
  };
  const configRevision = (await services.fileSettings.read()).revision;
  await services.call("fileOperator.clearAudit", clear);
  expect((await audit()).entries).toEqual([]);
  expect((await services.fileSettings.read()).revision).toBe(configRevision);
  await services.tools.resolveApproval({
    taskId: waiting.id,
    approvalId: waiting.approval!.id,
    decision: "approve",
  });
  const finished = await wait(accepted);
  expect(finished.status).toBe("completed");
  const later = await audit();
  expect(later.entries).toHaveLength(1);
  expect(later.entries[0].result.success).toBe(true);
  await expect(
    services.call("fileOperator.clearAudit", {
      ...clear,
      operationId: crypto.randomUUID(),
    })
  ).rejects.toMatchObject({ code: "FILE_AUDIT_CONFLICT" });
  await services.call("fileOperator.clearAudit", clear);
  expect(await audit()).toEqual(later);
  expect(
    (await services.tools.read(finished.id)).snapshot.result
  ).toMatchObject({ data: { content: "approved\n" } });
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect(await audit()).toEqual(later);
});
it("projects bounded historical task results and keeps older rows hidden after clear and restart while new calls remain visible", async () => {
  await services.shutdown();
  const tasks = Array.from({ length: 105 }, (_, index) => ({
    fingerprint: "a".repeat(64),
    snapshot: {
      id: `historical-${index}`,
      operationId: `old-${index}`,
      toolId: "aio-file-operator",
      method: "read_file",
      status: "completed" as const,
      createdAt: index,
      updatedAt: index,
      result: {
        success: true,
        message: "old body in message",
        data: {
          path: filename(),
          content: "old body",
          contentHash: "secret-version",
        },
      },
    },
  }));
  const journal = new NodeToolRuntimeStorage(root);
  await journal.write({
    version: 1,
    settings: { revision: 0, tools: {} },
    tasks,
  });
  await journal.close();
  services = new BackendServices({ root });
  await services.initialize();
  const history = await audit();
  expect(history.entries).toHaveLength(100);
  expect(history.entries[0]).toEqual({
    timestamp: 5,
    method: "读取文件",
    params: { 路径: filename() },
    result: { success: true, message: "操作已完成" },
  });
  await services.call("fileOperator.clearAudit", {
    operationId: crypto.randomUUID(),
    expectedAuditRevision: history.revision,
  });
  const created = await submit("inspect", { mode: "exists", path: filename() });
  expect(created.task.status).toBe("completed");
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect((await audit()).entries).toHaveLength(1);
  expect((await audit()).entries[0].method).toBe("检查文件或目录");
  expect(await services.tools.list()).toHaveLength(1);
  const retained = await services.tools.history({ limit: 100 });
  expect(retained.tasks).toHaveLength(100);
  expect(
    (await services.tools.history({ limit: 100, before: retained.next })).tasks
  ).toHaveLength(6);
});

// Identical rows can share a clock tick; clearing must still notice a newly settled task.
it("rejects an old clear when the latest hundred summaries look identical but belong to newer tasks", async () => {
  await services.shutdown();
  const now = Date.now();
  const tasks = Array.from({ length: 100 }, (_, index) => ({
    fingerprint: "b".repeat(64),
    snapshot: {
      id: "same-" + index,
      operationId: "same-op-" + index,
      toolId: "aio-file-operator",
      method: "inspect",
      status: "completed" as const,
      createdAt: now,
      updatedAt: now,
      requestSummary: { 操作: "存在性", 路径: filename() },
      result: { success: true, data: { path: filename(), exists: false } },
    },
  }));
  const journal = new NodeToolRuntimeStorage(root);
  await journal.write({
    version: 1,
    settings: { revision: 0, tools: {} },
    tasks,
  });
  await journal.close();
  services = new BackendServices({ root });
  await services.initialize();
  const old = await audit();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const next = await submit("inspect", { mode: "exists", path: filename() });
  expect(next.task.status).toBe("completed");
  const current = await audit();
  expect(current.entries).toEqual(old.entries);
  await expect(
    services.call("fileOperator.clearAudit", {
      operationId: crypto.randomUUID(),
      expectedAuditRevision: old.revision,
    })
  ).rejects.toMatchObject({ code: "FILE_AUDIT_CONFLICT" });
  expect(await audit()).toEqual(current);
});

// A cancelled receipt can precede physical rollback. Clearing then must retain its later recovery outcome.
it("retains actionable recovery paths after cancellation, audit clearing and backend restart", async () => {
  const source = path.join(root, "workspace/source"),
    target = path.join(root, "workspace/target");
  await fs.mkdir(source, { recursive: true });
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(source, "a.txt"), "first");
  await fs.writeFile(path.join(source, "b.txt"), "second");
  await fs.writeFile(path.join(target, "old.txt"), "old");
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const link = fs.link.bind(fs);
  vi.spyOn(fs, "link").mockImplementation(async (from, to) => {
    await link(from, to);
    if (String(to) === path.join(target, "a.txt")) {
      entered();
      await blocked;
      await fs.writeFile(path.join(target, "foreign.txt"), "external content");
    }
  });
  const task = await services.tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "aio-file-operator",
    method: "transfer",
    args: {
      mode: "move",
      sourcePath: source,
      targetPath: target,
      allowOverwrite: true,
    },
  });
  try {
    await started;
    expect((await services.tools.cancel(task.id)).status).toBe("cancelled");
    const pending = await audit();
    expect(pending.entries).toEqual([]);
    await services.call("fileOperator.clearAudit", {
      operationId: crypto.randomUUID(),
      expectedAuditRevision: pending.revision,
    });
  } finally {
    release();
  }
  await services.tools.cancelAndDrain(task.id);
  const finished = (await services.tools.read(task.id)).snapshot;
  expect(finished).toMatchObject({
    status: "cancelled",
    error: { code: "FILE_REPLACE_BACKUP_RETAINED" },
  });
  const recovery = finished.result as { backupPath: string };
  expect(
    await fs.readFile(
      path.join(recovery.backupPath, "previous/old.txt"),
      "utf8"
    )
  ).toBe("old");
  expect(await fs.readFile(path.join(target, "foreign.txt"), "utf8")).toBe(
    "external content"
  );
  const history = await audit();
  expect(history.entries).toEqual([
    {
      timestamp: finished.updatedAt,
      method: "复制或移动文件和目录",
      params: {
        操作: "移动或重命名",
        源路径: source,
        目标路径: target,
        允许覆盖: "是",
        旧目标保护区: recovery.backupPath,
      },
      result: {
        success: false,
        message: "旧目标已保留在保护区，请检查目标与保留路径",
      },
    },
  ]);
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect(await audit()).toEqual(history);
  expect((await services.tools.read(task.id)).snapshot.result).toEqual(
    finished.result
  );
  const read = await services.tools.read(task.id);
  await services.call("tools.resolveFileRecovery", {
    taskId: task.id,
    expectedVersion: read.fileRecoveryVersion!,
  });
  const reviewed = await audit();
  expect(reviewed.revision).not.toBe(history.revision);
  expect(reviewed.entries).toEqual([
    {
      ...history.entries[0],
      result: { success: false, message: "文件恢复已确认处理" },
    },
  ]);
  await services.tools.clearTaskResult(task.id);
  expect((await audit()).entries[0]).toMatchObject({
    timestamp: finished.updatedAt,
    result: reviewed.entries[0].result,
  });
  expect(
    await fs.readFile(
      path.join(recovery.backupPath, "previous/old.txt"),
      "utf8"
    )
  ).toBe("old");
  expect(await fs.readFile(path.join(target, "foreign.txt"), "utf8")).toBe(
    "external content"
  );
});

// Earlier versions saved a global acceptance boundary, which may belong to another tool.
it("preserves a legacy cross-tool clear boundary after cold archival and later file calls", async () => {
  await services.shutdown();
  const tasks: ToolTaskSnapshot[] = [
    {
      id: "old-file",
      operationId: "old-file",
      toolId: "aio-file-operator",
      method: "path_exists",
      status: "completed",
      createdAt: 1,
      updatedAt: 2,
      requestSummary: { 路径: filename() },
    },
    {
      id: "other-tool-boundary",
      operationId: "other-tool-boundary",
      toolId: "another-tool",
      method: "run",
      status: "completed",
      createdAt: 3,
      updatedAt: 4,
      result: "unrelated full body",
    },
  ];
  const journal = new NodeToolRuntimeStorage(root);
  await journal.write({
    version: 1,
    settings: { revision: 0, tools: {} },
    tasks: tasks.map((snapshot) => ({ snapshot, fingerprint: "a".repeat(64) })),
  });
  services = new BackendServices({ root });
  await services.initialize();
  const legacySource = async (
    position?: Parameters<typeof projectFileTaskAudit>[1]
  ) => projectFileTaskAudit(tasks, position);
  const observed = await services.fileSettings.readAudit(legacySource);
  await services.fileSettings.clearAudit(
    {
      operationId: crypto.randomUUID(),
      expectedAuditRevision: observed.revision,
    },
    legacySource
  );
  expect((await audit()).entries).toEqual([]);
  const projection = await journal.project({
    toolId: "aio-file-operator",
    includeId: "other-tool-boundary",
    results: true,
  });
  expect(projection.map((task) => task.id)).toEqual(
    tasks.map((task) => task.id)
  );
  expect(projection[1]).not.toHaveProperty("result");
  await journal.close();
  await submit("inspect", { mode: "exists", path: filename() });
  await services.shutdown();
  services = new BackendServices({ root });
  await services.initialize();
  expect((await audit()).entries).toHaveLength(1);
  expect((await audit()).entries[0].method).toBe("检查文件或目录");
});

// Startup recovery errors must retain every actionable path in the bounded file-audit projection.
it("projects interrupted transfer recovery paths and keeps reviewed outcomes distinct from successful execution", () => {
  const task: ToolTaskSnapshot = {
    id: "transfer-recovery",
    operationId: "transfer-recovery",
    toolId: "aio-file-operator",
    method: "copy_file",
    status: "interrupted",
    createdAt: 1,
    updatedAt: 2,
    error: {
      code: "FILE_TRANSFER_RECOVERY_REQUIRED",
      message: "Inspect paths",
    },
    result: {
      sourcePath: "/source",
      targetPath: "/target",
      backupPath: "/held",
      stagePath: "/staged",
      privateBody: "private content",
      parentPaths: ["/new", "/new/deep"],
    },
  };
  const pending = projectFileTaskAudit([task]);
  expect(pending.entries[0].params).toEqual({
    源路径: "/source",
    目标路径: "/target",
    旧目标保护区: "/held",
    暂存路径: "/staged",
    本次创建的父目录: ["/new", "/new/deep"],
  });
  const reviewed = projectFileTaskAudit([
    { ...task, fileRecoveryResolvedAt: 3 },
  ]);
  expect(reviewed.entries[0]).toEqual({
    ...pending.entries[0],
    result: { success: false, message: "文件恢复已确认处理" },
  });
  expect(reviewed.revision).not.toBe(pending.revision);
});

// Audit projections retain approved recovery advice while native diagnostics remain private.
it("projects file preservation failures through approved advice instead of native error text or bodies", () => {
  const advice = {
    FILE_PATH_CONFLICT: "源路径与目标路径重叠或指向同一位置，请选择独立位置",
    FILE_METADATA_UNSUPPORTED:
      "该文件或目标卷的存储属性暂不支持安全保留，请使用系统文件工具处理",
    FILE_METADATA_AUDIT_ACCESS_REQUIRED:
      "完整保留文件审计属性需要 Windows 审计权限，请使用具备该权限的身份重试",
    FILE_METADATA_CAPTURE_FAILED:
      "无法读取文件权限或扩展属性，请检查访问权限与目标卷能力后重试",
    FILE_METADATA_PRESERVATION_FAILED:
      "文件权限或扩展属性无法完整保留，请检查源文件与目标卷能力后重试",
    FILE_METADATA_RUNTIME_UNAVAILABLE:
      "文件元数据运行库不可用，请修复应用安装后重试",
  };
  const tasks: ToolTaskSnapshot[] = Object.keys(advice).map((code, index) => ({
    id: code,
    operationId: code,
    toolId: "aio-file-operator",
    method: "move_file",
    status: "failed",
    createdAt: index,
    updatedAt: index + 1,
    requestSummary: { 源路径: "/source", 目标路径: "/target" },
    error: {
      code,
      message: "private native diagnostic",
    },
    result: { cause: "private native diagnostic", content: "secret" },
  }));
  expect(projectFileTaskAudit(tasks).entries).toEqual(
    Object.values(advice).map((message, index) => ({
      timestamp: index + 1,
      method: "移动/重命名文件/目录",
      params: { 源路径: "/source", 目标路径: "/target" },
      result: { success: false, message },
    }))
  );
});
