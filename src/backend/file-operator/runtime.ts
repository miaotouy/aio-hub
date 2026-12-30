// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  FileSecurity,
  type AgentFileSecurity,
} from "../../background-runtime/host/file-security";
import {
  getToolWorkDirectory,
  sessionWorkspaces,
} from "../../background-runtime/host/tool-work-directory";
import {
  ContextFilePolicyReader,
  type ContextFilePolicy,
} from "../../background-runtime/host/context-file-policy";
import type { ToolCallContext, ToolService } from "../tools/types";
import { ToolRuntimeError, ToolRecoveryError } from "../tools/types";
import type { ToolArguments, JsonValue } from "../../shared/runtime/tools";
import { backendFileOperatorMethods } from "../../shared/tools/file-operator-methods";
import { isAssetReference } from "../../shared/agents/asset-refs";
import {
  applyExactSearchReplaceEdits,
  SearchReplaceError,
} from "../../shared/tools/search-replace-diff";
import { extractOfficeText } from "../../background-runtime/documents/office-text";
import { LegacyDocumentText } from "../../background-runtime/documents/legacy-text";
import { utf8Prefix } from "../../shared/chat/request-budget";
import { DEFAULT_MAX_READ_TEXT_BYTES } from "../../shared/file-operator/security-defaults";
import { detectAssetMime } from "../../background-runtime/assets/asset-mime";
import { needsMediaCheck } from "../../shared/media-formats";
import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import { EditDrafts, fileDiffEdits } from "./edit-drafts";
import { FileOperationLanes } from "./lanes";
import type { PreviewAgentImageReader } from "./preview-images";
import {
  createFileAccess,
  fileVersion as version,
  type FileAccess,
} from "./file-access";
import { copyFileBytes, relocate, publishFile } from "./transfer";
import { createDirectory } from "./directory";
import { searchFileContent } from "./search-content";
import { searchFiles } from "./search-files";
import { FileReplacementJournals } from "./transfer-journal";
import {
  createRenderPreviewMethod,
  type RenderPreviewPorts,
} from "./render-preview";
import { presentFileOperationResult } from "../../shared/file-operator/agent-result";

export interface FileOperatorPorts {
  lanes?: FileOperationLanes;
  agentImages?: PreviewAgentImageReader;
  renderPreview?: RenderPreviewPorts;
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
function readTextPage(text: string, maxBytes: number): string {
  const page = utf8Prefix(text, maxBytes);
  if (page.complete) return page.text;
  // A CR right at the byte limit may be the start of a CRLF pair.
  const prefix =
    page.text.endsWith("\r") && text[page.text.length] === "\n"
      ? page.text.slice(0, -1)
      : page.text;
  const lastBreak = Math.max(
    prefix.lastIndexOf("\n"),
    prefix.lastIndexOf("\r")
  );
  return lastBreak >= 0 ? prefix.slice(0, lastBreak + 1) : prefix;
}

function countLines(text: string, completeOnly = false) {
  let count = 0;
  const breaks = /\r\n?|\n/g;
  while (breaks.test(text)) count++;
  if (!completeOnly && text && !/[\r\n]$/.test(text)) count++;
  return count;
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
const result = (message: string, data: Record<string, JsonValue> = {}) =>
  presentFileOperationResult({ success: true, message, data }) as {
    success: boolean;
    message: string;
    data: Record<string, JsonValue>;
    content: { type: string; text: string }[];
  };
/** File algorithms and permissions belong to the shared business process, including windowless calls. */
export function createFileOperatorTool(
  root: string,
  ports: FileOperatorPorts = {}
): ToolService {
  const load =
    ports.loadPolicy ??
    (() => new ContextFilePolicyReader(root, async () => []).load());
  const drafts = new EditDrafts();
  const lanes = ports.lanes ?? new FileOperationLanes();
  let replacementJournals =
    ports.replacementJournals ?? new FileReplacementJournals(root);
  let legacyDocuments = new LegacyDocumentText(root);
  const files = createFileAccess(root, load);
  const { authorize, readBytes, resolvePath } = files;
  async function entries(
    directory: string,
    access: FileAccess,
    context: ToolCallContext
  ) {
    await access.guard([directory]);
    const items = [];
    const names = await fs.readdir(directory);
    for (const name of names.sort()) {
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
  async function resolveTargets(
    method: string,
    args: ToolArguments,
    context: ToolCallContext
  ) {
    if (method === "transfer" && args.mode !== "copy" && args.mode !== "move")
      fail("INVALID_ARGUMENTS", "transfer 的 mode 请选择 copy 或 move");
    if (method === "write") {
      if (
        args.mode !== undefined &&
        args.mode !== "write" &&
        args.mode !== "append"
      )
        fail("INVALID_ARGUMENTS", "write 的 mode 请选择 write 或 append");
      if (args.mode === "append" && args.allowOverwrite !== undefined)
        fail("INVALID_ARGUMENTS", "追加文本时请省略 allowOverwrite");
    }
    if (
      method === "get_working_directory" &&
      args.scope !== undefined &&
      args.scope !== "global" &&
      args.scope !== "session"
    )
      fail("INVALID_ARGUMENTS", "请选择会话或全局工作区");
    if (
      method === "get_working_directory" &&
      args.scope === "session" &&
      !context.chatSessionId
    )
      fail("INVALID_ARGUMENTS", "请先打开聊天会话");
    const source =
      method === "transfer" ? text(args.sourcePath, "源路径") : undefined;
    const asset = source && isAssetReference(source) ? source : undefined;
    if (asset && args.mode !== "copy")
      fail("INVALID_ARGUMENTS", "角色图片素材请选择 copy 模式");
    const requested: Awaited<ReturnType<typeof resolvePath>>[] = [];
    if (method === "get_working_directory")
      requested.push({
        filename: await getToolWorkDirectory(
          root,
          args.scope === "global" ? undefined : context.chatSessionId
        ),
        workspaceBound: false,
      });
    else if (source !== undefined) {
      if (!asset) requested.push(await resolvePath(source, context));
      requested.push(
        await resolvePath(text(args.targetPath, "目标路径"), context, !!asset)
      );
    } else
      requested.push(
        await resolvePath(
          text(
            args.path ??
              args.directoryPath ??
              (context.chatSessionId &&
              (method === "search_files" || method === "search_content")
                ? "."
                : undefined),
            "路径"
          ),
          context
        )
      );
    const targets = requested.map(({ filename }) => filename);
    const workspacePaths = new Set(
      requested
        .filter(({ workspaceBound }) => workspaceBound)
        .map(({ filename }) => filename)
    );
    const operation = method === "transfer" ? `${args.mode}_file` : method;
    return { asset, targets, workspacePaths, operation };
  }
  async function invoke(
    method: string,
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<JsonValue> {
    const { asset, targets, workspacePaths, operation } = await resolveTargets(
      method,
      args,
      context
    );
    const [filename, destination] = targets;
    const mode = [
      "read_file",
      "inspect",
      "search_files",
      "search_content",
    ].includes(method)
      ? "read"
      : "write";
    return lanes.run(
      targets,
      context.signal,
      async (reserveParents) => {
        const access = await authorize(
            operation,
            targets,
            context,
            mode,
            workspacePaths
          ),
          real = access.paths.get(filename)!;
        if (mode === "write" && method !== "delete_file" && !asset)
          await reserveParents(access.paths.get(destination ?? filename)!);
        // A patch targets files only. In particular, a typo must never move a whole directory.
        if (
          args.patchFile === true &&
          (method === "transfer" || method === "delete_file")
        ) {
          if (!(await fs.lstat(real)).isFile())
            fail("INVALID_FILE", "补丁只接受普通文件");
        }
        switch (method) {
          case "get_working_directory":
            await createDirectory(
              method,
              real,
              access,
              context,
              replacementJournals
            );
            return result("任务工作目录", { path: real });
          case "inspect": {
            const view = args.mode ?? "stat";
            if (view !== "stat" && view !== "exists" && view !== "list")
              fail(
                "INVALID_ARGUMENTS",
                "inspect 的 mode 请选择 stat、exists 或 list"
              );
            const info = await fs.stat(real).catch((error) => {
              if (missing(error)) return undefined;
              throw error;
            });
            if (!info || view === "exists")
              return result("路径检查已完成", { exists: !!info });
            if (view === "list")
              return result("目录读取已完成", {
                exists: true,
                entries: await entries(real, access, context),
              });
            return result("文件元数据", {
              exists: true,
              metadata: metadata(info),
            });
          }
          case "create_directory":
            await createDirectory(
              method,
              real,
              access,
              context,
              replacementJournals
            );
            await access.guard();
            return result("目录已创建", { path: real });
          case "read_file": {
            const name = path.basename(real),
              extension = path.extname(name).slice(1).toLowerCase(),
              hint = MIME_TYPE_MAP[extension] ?? "application/octet-stream";
            let mimeType = hint;
            if (extension === "ts" || /^(image|audio|video)\//.test(hint)) {
              const info = await fs.stat(real);
              if (!info.isFile()) fail("INVALID_FILE", "请选择普通文件");
              access.security.ensureSize(info.size);
              await access.guard();
              if (extension === "ts" || needsMediaCheck(hint, name)) {
                mimeType = await detectAssetMime(real, name);
                await access.guard();
              }
              const mediaType = mimeType.split("/")[0];
              if (["image", "audio", "video"].includes(mediaType)) {
                if (
                  args.startLine !== undefined ||
                  args.endLine !== undefined ||
                  args.offset !== undefined
                )
                  fail("INVALID_ARGUMENTS", "媒体读取请省略行范围和正文偏移");
                const details = {
                  path: real,
                  name,
                  mimeType,
                  mediaType,
                  size: info.size,
                };
                if (!bool(args.includeMedia, mediaType === "image"))
                  return result(
                    "已读取媒体信息。需要查看原始媒体时，请用 includeMedia: true",
                    details
                  );
                return {
                  ...result("本地媒体引用已读取", details),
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
            const start = integer(args.startLine, 1),
              end = integer(args.endLine, Number.MAX_SAFE_INTEGER, start);
            let selected = content;
            if (args.startLine !== undefined || args.endLine !== undefined) {
              const lines =
                content.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ??
                [];
              selected = lines.slice(start - 1, end).join("");
            }
            const offset = integer(args.offset, 0, 0, selected.length);
            if (offset > 0 && /^[\udc00-\udfff]/.test(selected.slice(offset)))
              fail(
                "INVALID_ARGUMENTS",
                "正文偏移无效，请使用上次返回的 offset"
              );
            const page = readTextPage(
              selected.slice(offset),
              access.maxReadTextBytes ?? DEFAULT_MAX_READ_TEXT_BYTES
            );
            details.content = page;
            const first = start + countLines(selected.slice(0, offset), true);
            const returnedLines = countLines(page);
            details.lineRange = {
              startLine: returnedLines ? first : null,
              endLine: returnedLines ? first + returnedLines - 1 : null,
              totalLines: countLines(content),
              returnedLines,
            };
            const nextOffset = offset + page.length;
            if (nextOffset < selected.length) details.nextOffset = nextOffset;
            return result("文件读取已完成", details);
          }
          case "write":
          case "apply_diff": {
            const append = method === "write" && args.mode === "append";
            const existing = await fs.stat(real).catch((error) => {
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
            if (args.expectedPath !== undefined && args.expectedPath !== real)
              fail("FILE_PATH_CHANGED", "目标路径已变化，请重读原文件");
            if (
              args.expectedFileVersion !== undefined &&
              args.expectedFileVersion !== expected
            )
              fail("FILE_CHANGED", "文件已变化，请重读原文件后重试");
            let draftArgs: ToolArguments = {
              ...args,
              expectedPath: real,
              expectedFileVersion: expected,
            };
            let diffSummary = "";
            if (method === "write" && !append) {
              if (existing && args.patchFile === true)
                fail("FILE_EXISTS", "新增文件的路径已存在");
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
                access.paths.set(target, target);
                expected = null;
              }
            } else {
              if (!existing && method === "apply_diff")
                fail("FILE_NOT_FOUND", "待修改的文件已不存在");
              const before = existing
                ? await readBytes(filename, access, context.signal)
                : undefined;
              const originalHash =
                before && (!append || args.expectedContentHash !== undefined)
                  ? hash(before.bytes)
                  : undefined;
              if (
                args.expectedContentHash !== undefined &&
                (!before ||
                  text(args.expectedContentHash, "内容版本") !== originalHash)
              ) {
                const reread =
                  method === "apply_diff"
                    ? fileDiffEdits(args).flatMap((edit) =>
                        edit.startLine
                          ? [
                              {
                                startLine: edit.startLine,
                                endLine:
                                  "endLine" in edit
                                    ? edit.endLine
                                    : edit.startLine +
                                      countLines(edit.search, true),
                              },
                            ]
                          : []
                      )
                    : [];
                const scope = reread.length
                  ? "第 " +
                    reread
                      .map((r) => r.startLine + "–" + r.endLine)
                      .join("、") +
                    " 行附近"
                  : "待修改的内容";
                throw new ToolRuntimeError(
                  "FILE_CHANGED",
                  "文件内容已变化，请重读原文件" + scope + "并更新版本",
                  { reread }
                );
              }
              const original = before
                ? new TextDecoder("utf-8", {
                    fatal: true,
                    ignoreBOM: true,
                  }).decode(before.bytes)
                : "";
              if (original.includes("\0"))
                fail("BINARY_FILE", "请选择文本文件");
              expected = before?.version ?? null;
              if (append) content = original + text(args.content, "追加内容");
              else {
                const edits = fileDiffEdits(args);
                draftArgs = {
                  path: args.path,
                  expectedPath: real,
                  expectedContentHash: originalHash!,
                  edits,
                  ...(args.previewOnly === true && { previewOnly: true }),
                };
                let diff: ReturnType<typeof applyExactSearchReplaceEdits>;
                try {
                  diff = applyExactSearchReplaceEdits(original, edits);
                } catch (error) {
                  if (error instanceof SearchReplaceError)
                    throw drafts.failure(context, method, draftArgs, error);
                  throw error;
                }
                content = diff.content;
                diffDetails = {
                  strategy: "exact",
                  confidence: 1,
                  warnings: [],
                  matchCount: diff.matchCount,
                  edits: diff.groups,
                  ...(edits.length === 1
                    ? {
                        matchRange: diff.groups[0].matchRange,
                        duplicateCount: diff.groups[0].duplicateCount,
                      }
                    : {}),
                };
                diffSummary = `，替换 ${diff.matchCount} 处。`;
                if (diff.groups.length > 1)
                  diffSummary +=
                    "\n" +
                    diff.groups
                      .map(
                        ({ editIndex, matchCount }) =>
                          `第 ${editIndex} 组替换 ${matchCount} 处`
                      )
                      .join("，");
              }
            }
            if (
              args.expectedContentHash !== undefined &&
              method === "write" &&
              !append
            ) {
              const before = existing
                ? await readBytes(filename, access, context.signal)
                : undefined;
              if (
                !before ||
                text(args.expectedContentHash, "内容版本") !==
                  hash(before.bytes)
              )
                fail("FILE_CHANGED", "文件内容已变化，请重新读取后重试");
              if (target === filename) expected = before.version;
            }
            if (method === "write") {
              if (
                args.expectedSavePath !== undefined &&
                args.expectedSavePath !== target
              )
                fail("FILE_PATH_CHANGED", "另存路径已变化，请重新确认保存位置");
              draftArgs.expectedSavePath = target;
            }
            const bytes = Buffer.from(content, "utf8");
            if (bytes.length > access.security.maxSize)
              throw drafts.failure(
                context,
                method,
                draftArgs,
                new ToolRuntimeError(
                  "FILE_TOO_LARGE",
                  "文件大小超过限制：" + access.security.maxSize + " 字节"
                )
              );
            if (method === "apply_diff" && args.previewOnly === true) {
              await access.guard();
              return result("预检通过，尚未写入" + diffSummary, {
                path: real,
                contentHash: draftArgs.expectedContentHash,
                ...diffDetails,
              });
            }
            const saved = await publishFile(
              target,
              bytes,
              expected,
              access,
              context,
              replacementJournals
            ).catch((error: NodeJS.ErrnoException) => {
              if (
                ["EBUSY", "EPERM", "EACCES", "ENOSPC", "EROFS"].includes(
                  error.code ?? ""
                )
              )
                throw drafts.failure(
                  context,
                  method,
                  draftArgs,
                  new ToolRuntimeError(error.code!, error.message)
                );
              throw error;
            });
            const details = {
              path: saved,
              size: bytes.length,
              contentHash: hash(bytes),
              ...diffDetails,
            };
            if (context.signal.aborted)
              throw new ToolRecoveryError(
                "FILE_WRITE_SAVED",
                "文件修改已保存，取消发生于发布完成后，请检查保存结果",
                details
              );
            const message =
              saved === real
                ? "文件修改已保存"
                : `同名文件已保留，已另存到 ${saved}`;
            return result(message + diffSummary, details);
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
          case "transfer": {
            const overwrite =
              args.patchFile !== true &&
              (access.overwritePolicy === "always" ||
                (access.overwritePolicy === "follow" &&
                  bool(args.allowOverwrite)));
            if (asset) {
              if (!ports.agentImages)
                fail("AGENT_IMAGE_UNAVAILABLE", "当前无法读取角色图片素材");
              const { bytes } = await ports.agentImages(asset, context);
              await reserveParents(real);
              const saved = await copyFileBytes(
                filename,
                bytes,
                overwrite,
                access,
                context,
                replacementJournals
              );
              return result("角色图片已复制到工作区", {
                sourcePath: asset,
                targetPath: saved,
              });
            }
            await relocate(
              operation,
              filename,
              destination,
              overwrite,
              access,
              context,
              replacementJournals
            );
            return result(
              args.mode === "copy" ? "文件复制已完成" : "文件移动已完成",
              { sourcePath: filename, targetPath: destination }
            );
          }
          case "search_content": {
            const search = await searchFileContent(
              real,
              args,
              access,
              context.signal
            );
            return result(`正文搜索命中 ${search.matches.length} 行`, search);
          }
          case "search_files": {
            const pattern = text(args.pattern, "搜索模式").trim();
            if (!pattern) fail("INVALID_ARGUMENTS", "请输入搜索模式");
            const search = await searchFiles(
              real,
              pattern,
              bool(args.recursive, true),
              integer(args.maxResults, 100, 1, 1000),
              access,
              context.signal
            );
            return result(`搜索命中 ${search.hits.length} 项`, search);
          }
          default:
            return fail("METHOD_NOT_FOUND", "文件方法不存在");
        }
      },
      mode
    );
  }
  const service: ToolService = {
    id: "aio-file-operator",
    name: "文件交互工具",
    description:
      "路径用绝对路径；聊天中也可用工作区相对路径或 workspace:相对路径。",
    initialize() {
      legacyDocuments = new LegacyDocumentText(root);
      if (!ports.replacementJournals)
        replacementJournals = new FileReplacementJournals(root);
    },
    async dispose() {
      drafts.clear();
      try {
        await legacyDocuments.shutdown();
      } finally {
        if (!ports.replacementJournals) await replacementJournals.close();
      }
    },
    methods: backendFileOperatorMethods.map((metadata) => ({
      metadata: {
        ...metadata,
        ...(metadata.name === "read_file"
          ? {
              description: `返回原始行号与文件版本 contentHash。按行读 UTF-8、CSV、DOCX、PPTX、XLSX${ports.extractPdfText ? "、PDF" : ""}；DOC、PPT、XLS 依赖转换设置。媒体请省略行号和偏移。`,
            }
          : {}),
        parameters: [
          ...metadata.parameters,
          ...(["write", "apply_diff"].includes(metadata.name)
            ? [
                {
                  name: "expectedContentHash",
                  type: "string",
                  required: false,
                  description:
                    "填 read_file 的 contentHash，版本变化时拒绝修改",
                },
              ]
            : []),
        ],
      },
      ...(metadata.name === "search_files"
        ? { maxTimeoutMs: 15_000 }
        : { timeoutPolicy: "domain" as const }),
      completionBound: [
        "transfer",
        "delete_file",
        "write",
        "apply_diff",
        "create_directory",
        "get_working_directory",
      ].includes(metadata.name),
      ...(ports.summarizeRequest
        ? {
            summarizeRequest: (args: Readonly<ToolArguments>) =>
              ports.summarizeRequest!(metadata.name, args),
          }
        : {}),
      ...(["write", "apply_diff"].includes(metadata.name) && {
        resolveArguments: (args: ToolArguments, context: ToolCallContext) =>
          drafts.resolve(metadata.name, args, context),
      }),
      // Recheck under the operation lane on execution: permissions or targets
      // can change while a generic approval waits for a human or the model.
      async checkAccess(args, context) {
        const { targets, workspacePaths, operation } = await resolveTargets(
          metadata.name,
          args,
          context
        );
        await files.checkPaths(operation, targets, context, workspacePaths);
      },
      invoke: (args, context) => invoke(metadata.name, args, context),
    })),
    async getExtraPromptContext(_settings, signal, sessionId) {
      const scope = await sessionWorkspaces(root, sessionId);
      const workspace = scope.current ?? (await getToolWorkDirectory(root));
      const policy = { ...(await load()), sessionWorkspaces: scope };
      signal.throwIfAborted();
      const security = new FileSecurity(policy);
      try {
        const approval = await security.needsApproval(workspace);
        const delivery =
          sessionId && !approval
            ? '回复中可用 <img src="workspace:图.png"> 展示图片，用 <a href="workspace:作品.zip">保存作品</a> 交付文件。'
            : "";
        const guidance = sessionId
          ? "相对路径和 workspace: 仅指当前会话。文件重启后保留，默认仅在本会话可用。" +
            "可按需使用公共工作区跨会话留存或复用文件。用 get_working_directory(scope=global) 获取根目录，以绝对路径读写，留存时记下相对根目录的路径。用 workspace: 回贴时引用当前会话的副本。"
          : "文件跨次启动保留；";
        return `${sessionId ? "当前会话工作区" : "任务工作目录"}：${workspace}。${guidance}单文件大小上限：${security.maxSize} 字节。${approval ? "访问需审批。" : delivery}`;
      } catch {
        return "";
      }
    },
  };
  if (ports.renderPreview) {
    const preview = createRenderPreviewMethod(
      root,
      files,
      lanes,
      ports.renderPreview
    );
    const summarize = ports.summarizeRequest;
    if (summarize)
      preview.summarizeRequest = (args) =>
        summarize(preview.metadata.name, args);
    service.methods.push(preview);
  }
  return service;
}
