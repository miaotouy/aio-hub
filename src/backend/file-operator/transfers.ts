// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createModuleLogger } from "../logging";
import {
  applicationPath,
  absoluteFilePath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import { FileSecurity } from "../../background-runtime/host/file-security";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import { MIME_TYPE_MAP } from "../../utils/fileTypeMetadata";
import {
  transferSourceLabel,
  type FileTransferChunk,
  type FileTransferCommand,
} from "../../shared/file-operator/transfers";
import type { ToolArguments, JsonValue } from "../../shared/runtime/tools";
import {
  assertArguments,
  ToolRuntimeError,
  type ToolCallContext,
  type ToolMethod,
} from "../tools/types";

const CHUNK_BYTES = 192 * 1024; // Divisible by three: concatenated Base64 chunks retain one final padding.
const METHOD = "external_file_transfer";
export const FILE_TRANSFER_TASK_METHOD = METHOD;
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
const version = (stat: Awaited<ReturnType<typeof fs.stat>>) =>
  JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
function localPath(value: unknown) {
  const filename = absoluteFilePath(value);
  if (
    filename.length > 4096 ||
    /[\x00-\x1f]/.test(filename) ||
    /^[/\\]{2}/.test(filename)
  )
    fail("FILE_TRANSFER_PATH", "外部文件传输需要本机普通文件路径");
  if (
    process.platform === "win32" &&
    (filename.slice(2).includes(":") ||
      filename
        .split(/[\\/]/)
        .slice(1)
        .some(
          (part) =>
            /[. ]$/.test(part) ||
            /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
        ))
  )
    fail("FILE_TRANSFER_PATH", "外部文件传输路径包含无效名称");
  return filename;
}
interface Lease {
  taskId: string;
  serverId: string;
  controller: AbortController;
  signal: AbortSignal;
  file?: Awaited<ReturnType<typeof fs.open>>;
  reads: Promise<unknown>;
  ready: boolean;
  finished: boolean;
  next: number;
  last?: Extract<FileTransferChunk, { status: "ready" }>;
  timer: ReturnType<typeof setTimeout>;
  guard?: () => Promise<void>;
  metadata?: { normalizedPath: string; size: number; mimeType: string };
  resolve(value: JsonValue): void;
  reject(error: unknown): void;
  unwatch(): void;
  closed?: Promise<void>;
}
/** A task owns permission, deadline and descriptor. RPC transports only bounded, sequential chunks. */
export class FileTransferRuntime {
  private leases = new Map<string, Lease>();
  private rates = new Map<string, number[]>();
  private stopping = false;
  private logger = createModuleLogger("backend/file-transfers");
  private detach(taskId: string) {
    void this.release(taskId).catch((error) =>
      this.logger.warn("释放文件外传资源失败", error)
    );
  }
  constructor(
    private root: string,
    private policy: () => Promise<ContextFilePolicy>,
    private lifetimeMs = 115000
  ) {}
  validate(command: unknown): asserts command is FileTransferCommand {
    assertArguments(command);
    const value = command as unknown as FileTransferCommand;
    if (
      typeof value.operationId !== "string" ||
      !/^[\w-]{1,128}$/.test(value.operationId) ||
      !value.source ||
      value.source.type !== "vcp" ||
      typeof value.source.serverId !== "string" ||
      value.source.serverId.length > 4096 ||
      !value.source.serverId ||
      typeof value.source.requestId !== "string" ||
      !value.source.requestId ||
      value.source.requestId.length > 256 ||
      Object.keys(value).some(
        (key) => !["operationId", "path", "source"].includes(key)
      )
    )
      fail("FILE_TRANSFER_INVALID", "文件外传请求参数无效");
    localPath(value.path);
  }
  private async enabled() {
    const relative = "vcp-connector/distributed-config.json";
    const target = await applicationPath(this.root, relative);
    let file;
    try {
      file = await fs.open(target, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024)
        fail("FILE_TRANSFER_CONFIG", "VCP 节点配置过大或格式无效，请检查配置");
      const buffer = Buffer.alloc(1024 * 1024 + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const read = await file.read(
          buffer,
          bytes,
          buffer.length - bytes,
          null
        );
        if (!read.bytesRead) break;
        bytes += read.bytesRead;
      }
      if (bytes > 1024 * 1024)
        fail("FILE_TRANSFER_CONFIG", "VCP 节点配置超过大小限制");
      let config;
      try {
        config = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            buffer.subarray(0, bytes)
          )
        );
      } catch {
        fail(
          "FILE_TRANSFER_CONFIG",
          "VCP 外部文件传输配置损坏，请检查并重新保存节点设置"
        );
      }
      if (
        !config ||
        typeof config !== "object" ||
        Array.isArray(config) ||
        (config.externalFileTransferEnabled !== undefined &&
          typeof config.externalFileTransferEnabled !== "boolean")
      )
        fail(
          "FILE_TRANSFER_CONFIG",
          "VCP 外部文件传输配置无效，请重新保存节点设置"
        );
      if (config.externalFileTransferEnabled === false)
        fail("FILE_TRANSFER_DISABLED", "当前节点已关闭 VCP 外部文件传输能力");
      await applicationPath(this.root, relative);
    } finally {
      await file.close();
    }
  }
  private reserve(serverId: string) {
    if (this.stopping) fail("FILE_TRANSFER_STOPPED", "文件外传服务正在关闭");
    const now = Date.now();
    for (const [id, times] of this.rates)
      if (!times.some((time) => now - time < 60000)) this.rates.delete(id);
    const times = (this.rates.get(serverId) ?? []).filter(
      (time) => now - time < 60000
    );
    if (
      Array.from(this.leases.values()).filter(
        (lease) => lease.serverId === serverId
      ).length >= 2
    )
      fail("FILE_TRANSFER_BUSY", "外部文件传输并发请求过多，请稍后重试");
    if (times.length >= 20)
      fail("FILE_TRANSFER_RATE", "外部文件传输请求过于频繁，请稍后重试");
    this.rates.set(serverId, [...times, now]);
  }
  readonly method: ToolMethod = {
    metadata: {
      name: METHOD,
      displayName: "原始文件外传",
      description: "供受信任 VCP 适配器读取本机文件",
      agentCallable: false,
      parameters: [
        { name: "path", type: "string", required: true },
        { name: "source", type: "object", required: true },
      ],
      returnType: "object",
    },
    timeoutMs: null,
    invoke: (args, context) => this.execute(args, context),
  };
  private async execute(
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<JsonValue> {
    const command = {
      operationId: context.taskId,
      path: args.path,
      source: args.source,
    };
    this.validate(command);
    context.signal.throwIfAborted();
    this.reserve(command.source.serverId);
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    let resolve!: (value: JsonValue) => void, reject!: (error: unknown) => void;
    const done = new Promise<JsonValue>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void done.catch(() => {});
    const timer = setTimeout(
      () =>
        controller.abort(
          new ToolRuntimeError(
            "FILE_TRANSFER_TIMEOUT",
            "外部文件传输等待超时，请重新发起"
          )
        ),
      this.lifetimeMs
    );
    timer.unref?.();
    const lease: Lease = {
      taskId: context.taskId,
      serverId: command.source.serverId,
      controller,
      signal,
      reads: Promise.resolve(),
      ready: false,
      finished: false,
      next: 0,
      timer,
      resolve,
      reject,
      unwatch() {},
    };
    const abort = () => {
      reject(signal.reason);
      this.detach(context.taskId);
    };
    signal.addEventListener("abort", abort, { once: true });
    lease.unwatch = () => signal.removeEventListener("abort", abort);
    this.leases.set(context.taskId, lease);
    try {
      await this.enabled();
      const filename = localPath(command.path);
      const saved = await this.policy();
      const policy = {
        allowedDirectories: saved.allowedDirectories,
        blackListRules: saved.blackListRules.map((rule) => ({
          path: rule.path,
          type: rule.type,
        })),
        sandboxMode: saved.sandboxMode,
        maxFileSize: saved.maxFileSize,
      };
      const stamp = JSON.stringify(policy);
      const security = new FileSecurity(policy);
      const real = localPath(await canonicalPath(filename));
      const needsApproval = await security.needsApproval(filename);
      const before = await fs.stat(real);
      if (!before.isFile())
        fail("FILE_TRANSFER_PATH", "请选择普通文件进行外传");
      security.ensureSize(before.size);
      const original = version(before);
      const mimeType =
        MIME_TYPE_MAP[path.extname(real).slice(1).toLowerCase()] ||
        "application/octet-stream";
      if (needsApproval)
        await context.requestApproval(
          {
            kind: "permission",
            title: "确认 VCP 文件外传",
            details: {
              接收端: transferSourceLabel(command.source.serverId),
              路径: real,
              文件字节数: before.size,
              文件类型: mimeType,
            },
          },
          signal
        );
      const access = new FileSecurity({
        ...policy,
        approvalGranted: needsApproval,
      });
      const guard = (lease.guard = async () => {
        signal.throwIfAborted();
        await this.enabled();
        const current = await this.policy();
        if (
          JSON.stringify({
            allowedDirectories: current.allowedDirectories,
            blackListRules: current.blackListRules.map((rule) => ({
              path: rule.path,
              type: rule.type,
            })),
            sandboxMode: current.sandboxMode,
            maxFileSize: current.maxFileSize,
          }) !== stamp
        )
          fail("FILE_POLICY_CHANGED", "文件安全规则已变更，请重新发起外传");
        await access.ensurePath(filename);
        if ((await canonicalPath(filename)) !== real)
          fail("FILE_PATH_CHANGED", "文件路径已变化，请重新发起外传");
        if (
          version(await fs.stat(real)) !== original ||
          (lease.file && version(await lease.file.stat()) !== original)
        )
          fail("FILE_CHANGED", "文件已变化，请重新发起外传");
        signal.throwIfAborted();
      });
      await guard();
      const opened = await fs.open(real, "r");
      if (lease.closed || signal.aborted) {
        await opened.close();
        signal.throwIfAborted();
        fail("FILE_TRANSFER_CLOSED", "文件传输已关闭");
      }
      lease.file = opened;
      await guard();
      lease.metadata = { normalizedPath: real, size: before.size, mimeType };
      lease.ready = true;
      context.reportProgress("文件已就绪，等待读取", 0);
      const result = await done;
      signal.throwIfAborted();
      return result;
    } catch (error) {
      await this.release(context.taskId);
      throw error;
    }
  }
  has(taskId: string) {
    return this.leases.has(taskId);
  }
  async read(taskId: string, offset: number): Promise<FileTransferChunk> {
    if (!Number.isSafeInteger(offset) || offset < 0)
      fail("FILE_TRANSFER_OFFSET", "文件分块位置无效，请重新发起传输");
    const lease = this.leases.get(taskId);
    if (!lease)
      fail("FILE_TRANSFER_EXPIRED", "文件传输已结束或后台已重启，请重新发起");
    if (lease.closed) fail("FILE_TRANSFER_CLOSED", "文件传输已关闭");
    if (!lease.ready) return { status: "pending" };
    const work = lease.reads
      .catch(() => {})
      .then(async (): Promise<FileTransferChunk> => {
        await lease.guard!();
        if (lease.last?.offset === offset) return structuredClone(lease.last);
        if (offset !== lease.next || lease.finished)
          fail("FILE_TRANSFER_OFFSET", "文件分块位置已变化，请重新发起传输");
        const meta = lease.metadata!;
        const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, meta.size - offset));
        let size = 0;
        while (size < buffer.length) {
          lease.signal.throwIfAborted();
          const chunk = await lease.file!.read(
            buffer,
            size,
            buffer.length - size,
            offset + size
          );
          if (!chunk.bytesRead)
            fail("FILE_CHANGED", "文件长度已变化，请重新发起外传");
          size += chunk.bytesRead;
        }
        await lease.guard!();
        const result: Extract<FileTransferChunk, { status: "ready" }> = {
          status: "ready",
          offset,
          nextOffset: offset + size,
          eof: offset + size === meta.size,
          data: buffer.toString("base64"),
          ...meta,
        };
        lease.last = result;
        lease.next = result.nextOffset;
        if (result.eof) {
          lease.finished = true;
          lease.resolve({
            success: true,
            message: "原始文件读取已完成",
            data: {
              path: meta.normalizedPath,
              size: meta.size,
              mimeType: meta.mimeType,
            },
          });
        }
        return structuredClone(result);
      });
    lease.reads = work;
    try {
      return await work;
    } catch (error) {
      lease.reject(error);
      this.detach(taskId);
      throw error;
    }
  }
  async release(taskId: string): Promise<void> {
    const lease = this.leases.get(taskId);
    if (!lease) return;
    if (!lease.closed) {
      // Stop new reads before draining; concurrent release shares the same cleanup.
      lease.unwatch();
      clearTimeout(lease.timer);
      const reason = new ToolRuntimeError(
        "FILE_TRANSFER_CLOSED",
        "文件传输已关闭"
      );
      lease.controller.abort(reason);
      if (!lease.finished) lease.reject(reason);
      lease.closed = (async () => {
        await Promise.allSettled([lease.reads]);
        try {
          await lease.file?.close();
        } finally {
          this.leases.delete(taskId);
        }
      })();
    }
    await lease.closed;
  }
  async close() {
    this.stopping = true;
    await Promise.all(
      Array.from(this.leases.keys()).map((taskId) => this.release(taskId))
    );
    this.rates.clear();
  }
}
