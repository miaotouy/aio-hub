// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { JSONParser, TokenType } from "@streamparser/json";
import { applicationPath } from "../../background-runtime/host/application-files";
import { fileOperatorMethods } from "../../shared/tools/file-operator-methods";
import { transferSourceLabel } from "../../shared/file-operator/transfers";
import type { OperationLogEntry } from "../../tools/aio-file-operator/types";
import type { ToolArguments } from "../../shared/runtime/tools";
import { ToolRuntimeError } from "../tools/types";
import { summarizeFileRequest } from "./audit";

export interface LegacyFileAudit {
  version: 1;
  /** null records a clear performed before any legacy file existed. */
  digest: string | null;
  entries: OperationLogEntry[];
}
const FILE = "aio-file-operator/audit-logs.json";
const methods: Record<string, string> = {
  readFile: "read_file",
  writeFile: "write_file",
  appendFile: "append_file",
  deleteFile: "delete_file",
  listDirectory: "list_directory",
  applyDiff: "apply_diff",
  createDirectory: "create_directory",
  pathExists: "path_exists",
  copyFile: "copy_file",
  moveFile: "move_file",
  getFileInfo: "get_file_info",
  searchFiles: "search_files",
  externalFileTransfer: "external_file_transfer",
};
const labels = new Map(
  fileOperatorMethods.map((m) => [m.name, m.displayName ?? m.name])
);
labels.set("external_file_transfer", "原始文件外传");
const securityMethods = new Set([
  "新增安全规则",
  "更新安全规则",
  "删除安全规则",
  "切换沙箱模式",
  "新增白名单目录",
  "删除白名单目录",
  "修改文件大小限制",
  "修改覆盖策略",
  "修改审计日志开关",
]);
const text = (value: string, limit = 1024) =>
  value.replace(/[\x00-\x1f]/g, " ").slice(0, limit);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("invalid record");
  return value as Record<string, unknown>;
}
/** Old result bodies, arbitrary errors and connection URLs stay exclusively in the byte backup. */
function project(value: unknown): OperationLogEntry {
  const entry = object(value),
    params = object(entry.params),
    result = object(entry.result);
  if (
    !Number.isSafeInteger(entry.timestamp) ||
    (entry.timestamp as number) < 0 ||
    typeof entry.method !== "string" ||
    typeof result.success !== "boolean"
  )
    throw Error("invalid record");
  const security =
    entry.category === "security" && securityMethods.has(entry.method);
  const method = methods[entry.method] ?? entry.method;
  const summary = summarizeFileRequest(params as ToolArguments);
  if (
    method === "external_file_transfer" &&
    typeof params.serverId === "string"
  )
    summary["接收端"] = transferSourceLabel(params.serverId);
  if (typeof summary["接收端"] === "string")
    summary["接收端"] = text(summary["接收端"], 256);
  for (const [field, label] of [
    ["contentLength", "内容字符数"],
    ["searchLength", "搜索文本字符数"],
    ["replaceLength", "替换文本字符数"],
  ]) {
    const value = params[field];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      summary[label] = value;
  }
  if (
    result.data &&
    typeof result.data === "object" &&
    !Array.isArray(result.data)
  ) {
    const data = result.data as Record<string, unknown>;
    if (typeof data.path === "string" && data.path !== params.path)
      summary["实际路径"] = text(data.path);
  }
  if (security) {
    for (const name of ["path", "previousPath"]) {
      if (typeof params[name] === "string") summary[name] = text(params[name]);
    }
    // Security changes have a small, fixed vocabulary; custom text remains in the backup.
    for (const name of ["before", "after"]) {
      const value = params[name];
      if (
        typeof value === "string" &&
        value.length <= 128 &&
        /^(禁止|审批|无规则|黑名单|白名单|未列入|允许访问|开启|关闭|遵循 Agent 传参|总是覆盖|从不覆盖(?:（自动累加）)?|\d+ 字节)$/.test(
          value
        )
      )
        summary[name] = value;
    }
    delete summary["路径"];
  }
  return {
    timestamp: entry.timestamp as number,
    ...(security ? { category: "security" as const } : {}),
    method: security ? entry.method : (labels.get(method) ?? "历史文件操作"),
    params: summary,
    result: {
      success: result.success,
      message: result.success ? "操作已完成" : "操作失败，详情见历史日志备份",
    },
  };
}

/** Keep only one decoded entry plus the latest 100 summaries, regardless of total log size. */
function legacyParser(entries: OperationLogEntry[]) {
  const parser = new JSONParser({
    paths: ["$.logs.*"],
    keepStack: false,
    stringBufferSize: 64 * 1024,
  });
  let depth = 0,
    key = "",
    keyExpected = true,
    valueExpected = false,
    sawLogs = false;
  parser.onToken = ({ token, value }) => {
    if (
      depth === 0 &&
      token !== TokenType.RIGHT_BRACE &&
      token !== TokenType.LEFT_BRACE
    )
      throw Error("invalid root");
    if (depth === 1) {
      if (valueExpected) {
        if (key === "logs") {
          if (sawLogs || token !== TokenType.LEFT_BRACKET)
            throw Error("invalid logs");
          sawLogs = true;
        }
        valueExpected = false;
      } else if (keyExpected && token === TokenType.STRING) {
        key = String(value);
        keyExpected = false;
      } else if (token === TokenType.COLON) valueExpected = true;
      else if (token === TokenType.COMMA) keyExpected = true;
    }
    if (token === TokenType.LEFT_BRACE || token === TokenType.LEFT_BRACKET) {
      if (++depth > 128) throw Error("excessive nesting");
    } else if (
      token === TokenType.RIGHT_BRACE ||
      token === TokenType.RIGHT_BRACKET
    )
      depth--;
  };
  parser.onValue = ({ value }) => {
    entries.push(project(value));
    entries.sort((a, b) => a.timestamp - b.timestamp);
    if (entries.length > 100) entries.shift();
  };
  return parser;
}
const version = (stat: Awaited<ReturnType<fs.FileHandle["stat"]>>) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
async function digestFile(filename: string) {
  const hash = createHash("sha256"),
    file = await fs.open(filename, "r");
  try {
    for await (const chunk of file.createReadStream({ autoClose: false }))
      hash.update(chunk);
  } finally {
    await file.close();
  }
  return hash.digest("hex");
}

/** Called under the settings repository lock; completion is committed with the audit state. */
export async function importLegacyFileAudit(
  root: string,
  verifyLock: () => Promise<void>
): Promise<LegacyFileAudit | undefined> {
  let source: fs.FileHandle | undefined,
    backup: fs.FileHandle | undefined,
    temp: string | undefined;
  try {
    const filename = await applicationPath(root, FILE);
    try {
      source = await fs.open(filename, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const before = await source.stat();
    if (!before.isFile()) throw Error("invalid file");
    const directory = await applicationPath(root, "aio-file-operator/backups");
    await fs.mkdir(directory, { recursive: true });
    temp = await applicationPath(
      root,
      `aio-file-operator/backups/audit-${randomUUID()}.tmp`
    );
    backup = await fs.open(temp, "wx");
    const hash = createHash("sha256"),
      entries: OperationLogEntry[] = [],
      parser = legacyParser(entries);
    for await (const chunk of source.createReadStream({
      autoClose: false,
      highWaterMark: 64 * 1024,
    })) {
      parser.write(chunk);
      hash.update(chunk);
      await backup.writeFile(chunk);
    }
    if (!parser.isEnded) parser.end();
    if (
      version(before) !== version(await source.stat()) ||
      version(before) !==
        version(await fs.stat(await applicationPath(root, FILE)))
    )
      throw Error("file changed");
    await backup.sync();
    await backup.close();
    backup = undefined;
    const digest = hash.digest("hex");
    const relative = `aio-file-operator/backups/audit-${digest}.json`;
    const target = await applicationPath(root, relative);
    await verifyLock();
    const existing = await fs
      .lstat(target)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
    // Settings owners share the same lock. Rename works on portable volumes too.
    if (existing) {
      if (!existing.isFile() || (await digestFile(target)) !== digest)
        throw Error("backup conflict");
    } else await fs.rename(temp, target);
    await applicationPath(root, relative);
    return { version: 1, digest, entries };
  } catch {
    throw new ToolRuntimeError(
      "FILE_AUDIT_MIGRATION_FAILED",
      "历史文件日志导入失败，原文件已保留，请检查日志文件与备份目录后重试"
    );
  } finally {
    await source?.close().catch(() => {});
    await backup?.close().catch(() => {});
    if (temp) await fs.rm(temp, { force: true }).catch(() => {});
  }
}
