// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  FileSecurity,
  canonicalPath,
  type AgentFileSecurity,
} from "../../background-runtime/host/file-security";
import {
  applicationPath,
  absoluteFilePath,
} from "../../background-runtime/host/application-files";
import {
  ContextFilePolicyReader,
  type ContextFilePolicy,
} from "../../background-runtime/host/context-file-policy";
import type { ToolCallContext, ToolService } from "../tools/types";
import { ToolRuntimeError } from "../tools/types";
import type { ToolArguments, JsonValue } from "../../shared/runtime/tools";
import { fileOperatorMethods } from "../../shared/tools/file-operator-methods";
import { applySearchReplaceDiff } from "../../shared/tools/search-replace-diff";
import { createLineEndingHelper } from "../../tools/aio-file-operator/utils/lineEnding";
import { extractOfficeText } from "../../background-runtime/documents/office-text";
import { LegacyDocumentText } from "../../background-runtime/documents/legacy-text";
import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import { FileOperationLanes } from "./lanes";
import { relocate } from "./transfer";
import { FileReplacementJournals } from "./transfer-journal";
import { presentFileOperationResult } from "../../tools/aio-file-operator/utils/agentResult";

export interface FileOperatorPorts {
  replacementJournals?: FileReplacementJournals;
  summarizeRequest?(
    method: string,
    args: Readonly<ToolArguments>
  ): Promise<ToolArguments | null>;
  extractPdfText?(
    data: Uint8Array,
    signal: AbortSignal
  ): Promise<import("../../shared/pdf/text").PdfTextResult>;
  extractLegacyText?(
    name: string,
    bytes: Uint8Array,
    maxBytes: number,
    signal: AbortSignal
  ): Promise<string>;
  loadPolicy?(): Promise<ContextFilePolicy>;
  recycle?(
    request: { path: string; security: AgentFileSecurity },
    signal: AbortSignal
  ): Promise<unknown>;
}
const hash = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
function text(value: JsonValue | undefined, name: string) {
  if (typeof value !== "string")
    return fail("INVALID_ARGUMENTS", `请提供有效的${name}`);
  return value;
}
function bool(value: JsonValue | undefined, fallback = false) {
  if (value === undefined) return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return fail("INVALID_ARGUMENTS", "布尔参数无效");
}
function integer(
  value: JsonValue | undefined,
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER
) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    return fail("INVALID_ARGUMENTS", "行号或数量参数超出范围");
  return n;
}
const metadata = (info: Awaited<ReturnType<typeof fs.stat>>) => ({
  size: Number(info.size),
  isFile: info.isFile(),
  isDir: info.isDirectory(),
  modified: Math.floor(Number(info.mtimeMs) / 1000),
  created: Math.floor(Number(info.birthtimeMs) / 1000),
});
const version = (info: Awaited<ReturnType<typeof fs.stat>>) =>
  JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
const result = (message: string, data: Record<string, JsonValue> = {}) =>
  presentFileOperationResult({ success: true, message, data }) as {
    success: boolean;
    message: string;
    data: Record<string, JsonValue>;
    content: { type: string; text: string }[];
  };
function targetPath(value: unknown) {
  const filename = absoluteFilePath(value);
  if (filename.length > 4096 || /[\x00-\x1f]/.test(filename))
    fail("INVALID_FILE_PATH", "文件路径无效或过长");
  if (process.platform === "win32") {
    if (/^\\\\[?.]\\/.test(filename))
      fail("INVALID_FILE_PATH", "请使用普通文件路径");
    const parts = path
      .relative(path.parse(filename).root, filename)
      .split(path.sep)
      .filter(Boolean);
    if (
      parts.some(
        (part) =>
          /[<>:"|?*]/.test(part) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
      )
    )
      fail("INVALID_FILE_PATH", "文件路径包含无效名称");
  }
  return filename;
}
interface Access {
  overwritePolicy: "follow" | "always" | "never";
  security: FileSecurity;
  policy: AgentFileSecurity;
  paths: Map<string, string>;
  guard(paths?: string[]): Promise<void>;
}

/** File algorithms and permissions belong to the shared business process, including windowless calls. */
export function createFileOperatorTool(
  root: string,
  ports: FileOperatorPorts = {}
): ToolService {
  const load =
    ports.loadPolicy ??
    (() => new ContextFilePolicyReader(root, async () => []).load());
  const lanes = new FileOperationLanes();
  const replacementJournals =
    ports.replacementJournals ?? new FileReplacementJournals(root);
  const legacyDocuments = new LegacyDocumentText(root);
  async function authorize(
    method: string,
    paths: string[],
    context: ToolCallContext
  ): Promise<Access> {
    const policy = await load(),
      stamp = JSON.stringify(policy),
      security = new FileSecurity(policy);
    const resolved = new Map<string, string>();
    let approval = false;
    for (const filename of paths) {
      context.signal.throwIfAborted();
      const target = await canonicalPath(filename);
      resolved.set(filename, target);
      approval = (await security.needsApproval(filename)) || approval;
    }
    if (["delete_file", "copy_file", "move_file"].includes(method)) {
      const source = paths[0],
        destination = paths[1];
      if (
        await fs.lstat(source).then(
          () => true,
          (error) => {
            if (missing(error)) return false;
            throw error;
          }
        )
      )
        approval =
          (await security.inspectTree(
            source,
            destination,
            method !== "delete_file",
            method !== "delete_file",
            context.signal
          )) || approval;
      if (
        destination &&
        (await fs.lstat(destination).then(
          () => true,
          (error) => {
            if (missing(error)) return false;
            throw error;
          }
        ))
      )
        approval =
          (await security.inspectTree(
            destination,
            undefined,
            true,
            true,
            context.signal
          )) || approval;
    }
    if (approval)
      await context.requestApproval(
        {
          kind: "permission",
          title: "文件路径需要授权",
          details: { method, paths },
        },
        context.signal
      );
    context.signal.throwIfAborted();
    const granted = { ...policy, approvalGranted: approval },
      access = new FileSecurity(granted);
    const guard = async (check = paths) => {
      context.signal.throwIfAborted();
      if (JSON.stringify(await load()) !== stamp)
        fail("FILE_POLICY_CHANGED", "文件安全规则已变更，请重新发起操作");
      for (const filename of check) {
        await access.ensurePath(filename);
        const target = await canonicalPath(filename);
        if (resolved.has(filename) && target !== resolved.get(filename))
          fail("FILE_PATH_CHANGED", "文件路径已变化，请重新发起操作");
      }
      context.signal.throwIfAborted();
    };
    await guard();
    return {
      security: access,
      policy: granted,
      paths: resolved,
      guard,
      overwritePolicy: policy.overwritePolicy ?? "follow",
    };
  }
  async function readBytes(
    filename: string,
    access: Access,
    signal: AbortSignal
  ) {
    await access.guard([filename]);
    const target = await canonicalPath(filename),
      handle = await fs.open(target, "r");
    try {
      const before = await handle.stat();
      if (!before.isFile()) fail("INVALID_FILE", "请选择普通文件");
      access.security.ensureSize(before.size);
      const bytes = Buffer.alloc(before.size + 1);
      let size = 0;
      while (size < bytes.length) {
        signal.throwIfAborted();
        const read = await handle.read(bytes, size, bytes.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      access.security.ensureSize(size);
      const after = await handle.stat();
      if (version(before) !== version(after) || size !== before.size)
        fail("FILE_CHANGED", "文件在读取期间发生变化，请重试");
      await access.guard([filename]);
      if (version(await fs.stat(target)) !== version(before))
        fail("FILE_CHANGED", "文件在读取期间被替换，请重试");
      return {
        bytes: bytes.subarray(0, size),
        info: before,
        version: version(before),
      };
    } finally {
      await handle.close();
    }
  }
  async function ensureParent(filename: string, access: Access) {
    const parent = path.dirname(filename);
    await access.guard([parent]);
    await fs.mkdir(parent, { recursive: true });
    await access.guard([filename, parent]);
  }
  /** Publish one fully written temporary file; a rejected/cancelled edit leaves the accepted original intact. */
  async function publish(
    filename: string,
    content: Uint8Array,
    access: Access,
    context: ToolCallContext,
    expected: string | null
  ) {
    access.security.ensureSize(content.byteLength);
    await access.guard([filename]);
    const target = await canonicalPath(filename);
    await ensureParent(target, access);
    const temp = path.join(
      path.dirname(target),
      `.${path.basename(target)}.aio-${crypto.randomUUID()}.tmp`
    );
    await access.guard([temp]);
    let opened = false;
    try {
      const current = await fs.stat(target).catch((error) => {
        if (missing(error)) return undefined;
        throw error;
      });
      const handle = await fs.open(temp, "wx", current?.mode ?? 0o600);
      opened = true;
      try {
        await handle.writeFile(content, { signal: context.signal });
        await handle.sync();
      } finally {
        await handle.close();
      }
      await access.guard([filename, temp]);
      const latest = await fs.stat(target).catch((error) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (expected !== null && (!latest || version(latest) !== expected))
        fail("FILE_CHANGED", "文件已被其他程序修改，请重新读取后重试");
      if (expected === null) {
        await fs.link(temp, target);
        await fs.unlink(temp);
        opened = false;
      } else {
        await fs.rename(temp, target);
        opened = false;
      }
      return target;
    } finally {
      if (opened) await fs.rm(temp, { force: true });
    }
  }
  async function entries(
    directory: string,
    access: Access,
    context: ToolCallContext
  ) {
    await access.guard([directory]);
    const items = [];
    for (const name of (await fs.readdir(directory)).sort()) {
      context.signal.throwIfAborted();
      const filename = path.join(directory, name);
      if (!(await access.security.allowsChild(filename))) continue;
      try {
        const info = await fs.lstat(filename);
        if (info.isSymbolicLink()) continue;
        items.push({
          name,
          path: filename,
          size: info.size,
          isDirectory: info.isDirectory(),
          modified: Math.floor(info.mtimeMs / 1000),
          created: Math.floor(info.birthtimeMs / 1000),
        });
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    await access.guard([directory]);
    return items;
  }
  async function invoke(
    method: string,
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<JsonValue> {
    const filename =
      method === "get_working_directory"
        ? await applicationPath(root, "workspace")
        : targetPath(
            text(args.path ?? args.directoryPath ?? args.sourcePath, "路径")
          );
    const targets = [
      filename,
      ...(["copy_file", "move_file"].includes(method)
        ? [targetPath(text(args.targetPath, "目标路径"))]
        : []),
    ];
    return lanes.run(targets, context.signal, async () => {
      const access = await authorize(method, targets, context),
        real = access.paths.get(filename)!;
      switch (method) {
        case "get_working_directory":
          await fs.mkdir(real, { recursive: true });
          return result("任务工作目录", { path: real });
        case "path_exists":
          return result("路径检查已完成", {
            exists: await fs.stat(real).then(
              () => true,
              (error) => {
                if (missing(error)) return false;
                throw error;
              }
            ),
          });
        case "get_file_info":
          return result("文件元数据", {
            metadata: metadata(await fs.stat(real)),
          });
        case "create_directory":
          await fs.mkdir(real, { recursive: true });
          await access.guard();
          return result("目录已创建", { path: real });
        case "list_directory":
          return result("目录读取已完成", {
            entries: await entries(real, access, context),
          });
        case "read_file": {
          const name = path.basename(real),
            extension = path.extname(name).slice(1).toLowerCase(),
            mimeType = MIME_TYPE_MAP[extension] ?? "application/octet-stream",
            mediaType = mimeType.split("/")[0];
          if (["image", "audio", "video"].includes(mediaType)) {
            const info = await fs.stat(real);
            if (!info.isFile()) fail("INVALID_FILE", "请选择普通文件");
            access.security.ensureSize(info.size);
            await access.guard();
            if (args.startLine !== undefined || args.endLine !== undefined)
              fail("INVALID_ARGUMENTS", "媒体读取请省略行范围");
            return {
              ...result("本地媒体引用已读取", {
                path: real,
                name,
                mimeType,
                mediaType,
                size: info.size,
              }),
              localMedia: [
                {
                  id: crypto.randomUUID(),
                  type: mediaType,
                  name,
                  path: real,
                  mimeType,
                  size: info.size,
                  ...(access.policy.approvalGranted
                    ? { approvalGranted: true }
                    : {}),
                },
              ],
            };
          }
          const data = await readBytes(filename, access, context.signal);
          let content: string;
          let pageCount: number | undefined;
          if (["docx", "pptx", "xlsx"].includes(extension))
            content = await extractOfficeText(data.bytes, extension);
          else if (extension === "pdf") {
            if (!ports.extractPdfText)
              fail(
                "FILE_DOCUMENT_UNAVAILABLE",
                "PDF 读取服务暂不可用，请重启应用后重试"
              );
            const document = await ports.extractPdfText(
              data.bytes,
              context.signal
            );
            content = document.text;
            pageCount = document.pageCount;
          } else if (["doc", "ppt", "xls"].includes(extension))
            content = await (
              ports.extractLegacyText ??
              legacyDocuments.read.bind(legacyDocuments)
            )(name, data.bytes, access.security.maxSize, context.signal);
          else {
            content = new TextDecoder("utf-8", {
              fatal: true,
              ignoreBOM: true,
            }).decode(data.bytes);
            if (content.includes("\0"))
              fail("BINARY_FILE", "请选择文本、文档或媒体文件");
          }
          context.signal.throwIfAborted();
          await access.guard();
          const details: Record<string, JsonValue> = {
            content,
            size: data.info.size,
            contentHash: hash(data.bytes),
            ...(pageCount === undefined ? {} : { pageCount }),
          };
          if (args.startLine !== undefined || args.endLine !== undefined) {
            const start = integer(args.startLine, 1),
              end = integer(args.endLine, Number.MAX_SAFE_INTEGER, start);
            const lines =
                content.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ??
                [],
              selected = lines.slice(start - 1, end);
            details.content = selected.join("");
            details.lineRange = {
              startLine: selected.length ? start : null,
              endLine: selected.length ? start + selected.length - 1 : null,
              totalLines: lines.length,
              returnedLines: selected.length,
            };
          }
          return result("文件读取已完成", details);
        }
        case "write_file":
        case "append_file":
        case "apply_diff": {
          let existing = await fs.stat(real).catch((error) => {
            if (missing(error)) return undefined;
            throw error;
          });
          if (existing && !existing.isFile())
            fail("INVALID_FILE", "请选择普通文件");
          const overwritePolicy = access.overwritePolicy;
          let target = filename,
            expected = existing ? version(existing) : null,
            content: string;
          let diffDetails: Record<string, JsonValue> = {};
          if (method === "write_file") {
            content = text(args.content, "文件内容");
            const overwrite =
              overwritePolicy === "always" ||
              (overwritePolicy === "follow" && bool(args.allowOverwrite));
            if (existing && !overwrite) {
              const extension = path.extname(real),
                base = extension ? real.slice(0, -extension.length) : real;
              let counter = 1;
              do {
                target = `${base}(${counter++})${extension}`;
              } while (
                await fs.lstat(target).then(
                  () => true,
                  (error) => {
                    if (missing(error)) return false;
                    throw error;
                  }
                )
              );
              // Auto-renaming may cross an exact-path rule. Only the original target's approved boundary can be reused.
              if (
                await new FileSecurity({
                  ...access.policy,
                  approvalGranted: false,
                }).needsApproval(target)
              )
                fail(
                  "FILE_APPROVAL_REQUIRED",
                  "重命名后的文件需要独立授权，请用该路径重新发起操作"
                );
              expected = null;
            }
          } else {
            if (!existing && method === "apply_diff")
              fail("FILE_NOT_FOUND", "待修改的文件已不存在");
            const before = existing
              ? await readBytes(filename, access, context.signal)
              : undefined;
            if (
              args.expectedContentHash !== undefined &&
              (!before ||
                text(args.expectedContentHash, "内容版本") !==
                  hash(before.bytes))
            )
              fail("FILE_CHANGED", "文件内容已变化，请重新读取后重试");
            const original = before
              ? new TextDecoder("utf-8", {
                  fatal: true,
                  ignoreBOM: true,
                }).decode(before.bytes)
              : "";
            if (original.includes("\0")) fail("BINARY_FILE", "请选择文本文件");
            expected = before?.version ?? null;
            if (method === "append_file")
              content = original + text(args.content, "追加内容");
            else {
              const helper = createLineEndingHelper(original),
                diff = applySearchReplaceDiff(
                  helper.normalize(original),
                  helper.normalize(text(args.search, "搜索文本")),
                  helper.normalize(text(args.replace, "替换文本")),
                  args.startLine === undefined
                    ? {}
                    : { startLine: integer(args.startLine, 1) }
                );
              content = helper.restore(diff.content);
              diffDetails = {
                strategy: diff.strategy,
                confidence: diff.confidence,
                matchRange: diff.matchRange,
                duplicateCount: diff.duplicateCount,
                warnings: diff.warnings,
              };
            }
          }
          if (
            args.expectedContentHash !== undefined &&
            method === "write_file"
          ) {
            const before = existing
              ? await readBytes(filename, access, context.signal)
              : undefined;
            if (
              !before ||
              text(args.expectedContentHash, "内容版本") !== hash(before.bytes)
            )
              fail("FILE_CHANGED", "文件内容已变化，请重新读取后重试");
            if (target === filename) expected = before.version;
          }
          const bytes = Buffer.from(content, "utf8");
          const saved = await publish(target, bytes, access, context, expected);
          return result("文件修改已保存", {
            path: saved,
            size: bytes.length,
            contentHash: hash(bytes),
            ...diffDetails,
          });
        }
        case "delete_file": {
          const recycle = ports.recycle;
          if (!recycle)
            fail(
              "FILE_RECYCLE_UNAVAILABLE",
              "系统回收站尚未连接，请重启应用后重试"
            );
          if (path.dirname(real) === real)
            fail("FILE_PATH_CONFLICT", "请指定具体文件或子目录");
          await access.guard();
          await access.security.ensureDeletion(filename, context.signal);
          await access.guard();
          await recycle(
            { path: filename, security: access.policy },
            context.signal
          );
          return result("文件已移入回收站", { path: filename });
        }
        case "copy_file":
        case "move_file":
          await relocate(
            method,
            filename,
            targets[1],
            access.overwritePolicy === "always" ||
              (access.overwritePolicy === "follow" &&
                bool(args.allowOverwrite)),
            access,
            context,
            (target) => ensureParent(target, access),
            replacementJournals
          );
          return result(
            method === "copy_file" ? "文件复制已完成" : "文件移动已完成",
            { sourcePath: filename, targetPath: targets[1] }
          );
        case "search_files": {
          const pattern = text(args.pattern, "搜索模式").trim();
          if (!pattern) fail("INVALID_ARGUMENTS", "请输入搜索模式");
          const limit = integer(args.maxResults, 100, 1, 1000),
            recursive = bool(args.recursive, true),
            wild = /[*?]/.test(pattern),
            expression = new RegExp(
              (wild ? "^" : "") +
                pattern
                  .split("")
                  .map((c) =>
                    c === "*"
                      ? ".*"
                      : c === "?"
                        ? "."
                        : c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
                  )
                  .join("") +
                (wild ? "$" : ""),
              "i"
            );
          const hits: JsonValue[] = [];
          const stack = [real];
          while (stack.length && hits.length < limit) {
            const directory = stack.pop()!;
            for (const entry of await entries(directory, access, context)) {
              if (expression.test(entry.name))
                hits.push({
                  name: entry.name,
                  relativePath: path.relative(real, entry.path),
                  absolutePath: entry.path,
                  isDir: entry.isDirectory,
                  size: entry.size,
                });
              if (hits.length === limit) break;
              if (recursive && entry.isDirectory) stack.push(entry.path);
            }
          }
          return result(`搜索命中 ${hits.length} 项`, { hits, pattern });
        }
        default:
          return fail("METHOD_NOT_FOUND", "文件方法不存在");
      }
    });
  }
  return {
    id: "aio-file-operator",
    name: "本地文件操作器",
    description: "本地文件读写、目录管理、搜索与安全差异修改",
    async dispose() {
      try {
        await legacyDocuments.shutdown();
      } finally {
        if (!ports.replacementJournals) await replacementJournals.close();
      }
    },
    methods: fileOperatorMethods.map((metadata) => ({
      metadata: {
        ...metadata,
        ...(metadata.name === "read_file"
          ? {
              description: `读取 UTF-8 文本、CSV、DOCX、PPTX、XLSX${ports.extractPdfText ? "、PDF" : ""}，可选择行范围；DOC、PPT、XLS 使用保存的文档转换设置。图片、音频、视频返回本地媒体引用。读取遵循保存的路径安全规则和大小限制。`,
            }
          : {}),
        parameters: [
          ...metadata.parameters,
          ...(["write_file", "append_file", "apply_diff"].includes(
            metadata.name
          )
            ? [
                {
                  name: "expectedContentHash",
                  type: "string",
                  required: false,
                  description:
                    "可选的 read_file 内容版本，用于拒绝基于旧内容的修改",
                },
              ]
            : []),
        ],
      },
      timeoutMs: null,
      completionBound: [
        "copy_file",
        "move_file",
        "delete_file",
        "write_file",
        "append_file",
        "apply_diff",
        "create_directory",
      ].includes(metadata.name),
      ...(ports.summarizeRequest
        ? {
            summarizeRequest: (args: Readonly<ToolArguments>) =>
              ports.summarizeRequest!(metadata.name, args),
          }
        : {}),
      invoke: (args, context) => invoke(metadata.name, args, context),
    })),
    async getExtraPromptContext(_settings, signal) {
      const workspace = await applicationPath(root, "workspace");
      const policy = await load();
      signal.throwIfAborted();
      const security = new FileSecurity(policy);
      try {
        const approval = await security.needsApproval(workspace);
        return `任务工作目录：${workspace}。文件跨次启动保留；单文件大小上限：${security.maxSize} 字节。${approval ? "访问需审批。" : ""}`;
      } catch {
        return "";
      }
    },
  };
}
