// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import {
  containedApplicationPath,
  applicationPath,
  relativeApplicationPath,
  absoluteFilePath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import {
  FileSecurity,
  withinPath,
} from "../../background-runtime/host/file-security";
import type { AssetStoragePorts } from "../../background-runtime/assets/types";
import { detectAssetMime } from "../../background-runtime/assets/asset-mime";
import {
  AGENT_ASSET_TOOL,
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_CHUNK_BYTES,
  AGENT_ASSET_RESTORE_INPUT,
  type AgentAssetRestoreResult,
  type AgentPrivateAssetInfo,
  type AgentAssetImport,
  type AgentAssetRemoval,
} from "../../shared/runtime/agent-assets";
import type { JsonValue } from "../../shared/runtime/tools";
import { isAgentId } from "../../shared/agents/identity";
import { agentExportName } from "../../shared/runtime/agent-exports";
import {
  validateAgentRestoreInput,
  prepareAgentAssetRestore,
} from "./asset-restore";
import {
  publishFile,
  publishDirectory,
  copyDirectory,
} from "../file-operator/transfer";
import type { FileReplacementJournals } from "../file-operator/transfer-journal";
import { FileOperationLanes } from "../file-operator/lanes";
import {
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolCallContext,
  type ToolService,
} from "../tools/types";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/agents/assets");
const version = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
const stem = (name: string) =>
  name.slice(0, name.length - path.extname(name).length);
const optionalStat = (name: string) =>
  fs.lstat(name).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return undefined;
  });
function invalid(message = "资产操作参数无效"): never {
  throw new ToolRuntimeError("AGENT_ASSET_INVALID", message);
}
function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
}
function fields(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((k) => !keys.includes(k))) invalid();
}
function text(value: unknown, max = 4096): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > max ||
    value.includes("\0")
  )
    invalid();
  return value;
}
function agentId(value: unknown): string {
  if (!isAgentId(value)) invalid("智能体标识无效");
  relativeApplicationPath(value);
  return value;
}
interface Upload {
  agentId: string;
  fileName: string;
  size: number;
  offset: number;
  chunks: Buffer[];
  last?: { offset: number; hash: string };
  expiresAt: number;
  claimed?: boolean;
}
/** One owner for private Agent resource files, native media preparation and accepted mutations. */
export class AgentPrivateAssets {
  private lanes = new FileOperationLanes();
  private uploads = new Map<string, Upload>();
  private reserved = 0;
  private closing = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(
    private root: string,
    private ports:
      Pick<AssetStoragePorts, "trashItem" | "inspectMedia"> | undefined,
    private journals: FileReplacementJournals
  ) {}
  private base(id: unknown) {
    return "agent-manager/agents/" + agentId(id);
  }
  private async target(id: unknown, relative: unknown, assetsOnly = false) {
    const safe = relativeApplicationPath(relative);
    if (assetsOnly && !safe.startsWith("assets/"))
      invalid("请选择智能体 assets 目录内的资源");
    if (
      !assetsOnly &&
      !safe.startsWith("assets/") &&
      (safe.includes("/") ||
        !/^.+\.(?:png|jpe?g|webp|gif|avif|bmp|svg|ico)$/i.test(safe))
    )
      invalid("请选择智能体私有资源文件");
    return await containedApplicationPath(
      applicationPath(this.root, this.base(id)),
      safe
    );
  }
  private sweep() {
    for (const [token, entry] of this.uploads)
      if (entry.expiresAt < Date.now()) this.drop(token);
  }
  private drop(token: string) {
    const value = this.uploads.get(token);
    if (value) {
      this.reserved -= value.size;
      this.uploads.delete(token);
    }
  }
  private upload(value: Record<string, unknown>) {
    const token = text(value.token, 64),
      entry = this.uploads.get(token);
    if (
      !entry ||
      entry.agentId !== agentId(value.agentId) ||
      entry.expiresAt < Date.now()
    ) {
      if (entry && entry.expiresAt < Date.now()) this.drop(token);
      invalid("上传已过期，请重新选择文件");
    }
    return { token, entry };
  }
  private query(
    name: string,
    value: unknown,
    context: ToolCallContext
  ): Promise<unknown> | unknown {
    object(value);
    context.signal.throwIfAborted();
    if (this.closing) throw Error("资产服务正在退出");
    if (name === "beginUpload") {
      fields(value, ["agentId", "fileName", "size"]);
      const id = agentId(value.agentId),
        fileName = relativeApplicationPath(value.fileName);
      if (fileName.includes("/")) invalid("上传文件名需为单个名称");
      const size = value.size;
      if (
        !Number.isSafeInteger(size) ||
        (size as number) < 0 ||
        (size as number) > AGENT_ASSET_MAX_BYTES
      )
        invalid("资产需在 256 MiB 以内");
      this.sweep();
      if (
        this.uploads.size >= 4 ||
        this.reserved + (size as number) > 2 * AGENT_ASSET_MAX_BYTES
      )
        throw new ToolRuntimeError(
          "AGENT_ASSET_BUSY",
          "等待上传的文件较多，请稍后重试"
        );
      const token = randomUUID();
      this.uploads.set(token, {
        agentId: id,
        fileName,
        size: size as number,
        offset: 0,
        chunks: [],
        expiresAt: Date.now() + 120000,
      });
      this.reserved += size as number;
      return { token, offset: 0 };
    }
    if (name === "appendUpload") {
      fields(value, ["agentId", "token", "offset", "data"]);
      const { entry } = this.upload(value);
      if (entry.claimed) invalid("上传已交由后台保存");
      const offset = value.offset,
        data = text(value.data, Math.ceil(AGENT_ASSET_CHUNK_BYTES / 3) * 4);
      if (
        !Number.isSafeInteger(offset) ||
        (offset as number) < 0 ||
        data.length % 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
      )
        invalid("上传分块无效");
      const bytes = Buffer.from(data, "base64");
      if (
        !bytes.length ||
        bytes.length > AGENT_ASSET_CHUNK_BYTES ||
        bytes.toString("base64") !== data
      )
        invalid("上传分块无效");
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (entry.last?.offset === offset && entry.last?.hash === hash) {
        entry.expiresAt = Date.now() + 120000;
        return { offset: entry.offset };
      }
      if (offset !== entry.offset || entry.offset + bytes.length > entry.size)
        invalid("上传进度已变化，请重新选择文件");
      entry.chunks.push(bytes);
      entry.offset += bytes.length;
      entry.last = { offset: offset as number, hash };
      entry.expiresAt = Date.now() + 120000;
      return { offset: entry.offset };
    }
    if (name === "discardUpload") {
      fields(value, ["agentId", "token"]);
      const { token, entry } = this.upload(value);
      if (entry.claimed) invalid("上传已交由后台保存");
      this.drop(token);
      return null;
    }
    if (name === "path") {
      fields(value, ["agentId", "path"]);
      return this.filePath(value.agentId, value.path, context.signal);
    }
    if (name === "list") {
      fields(value, ["agentId"]);
      return this.list(value.agentId, context.signal);
    }
    if (name === "read") {
      fields(value, ["agentId", "path", "offset", "length"]);
      return this.read(value, context.signal);
    }
    invalid();
  }
  private async filePath(id: unknown, relative: unknown, signal: AbortSignal) {
    const target = await this.target(id, relative),
      info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) invalid("资产需为普通文件");
    signal.throwIfAborted();
    return target;
  }
  private async list(id: unknown, signal: AbortSignal) {
    const directory = applicationPath(this.root, this.base(id) + "/assets");
    const files = await fs
      .readdir(directory, { withFileTypes: true })
      .catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
        return [];
      });
    if (files.length > 4096) invalid("资产文件较多，请先整理目录");
    const result: AgentPrivateAssetInfo[] = [];
    for (const entry of files) {
      signal.throwIfAborted();
      if (entry.isSymbolicLink())
        invalid("资产目录包含重定向链接，请先处理：" + entry.name);
      if (entry.isFile() && !entry.name.startsWith("."))
        result.push(await this.info(id, entry.name, signal));
    }
    return result;
  }
  private async read(value: Record<string, unknown>, signal: AbortSignal) {
    const offset = value.offset ?? 0,
      length = value.length ?? AGENT_ASSET_CHUNK_BYTES;
    if (
      !Number.isSafeInteger(offset) ||
      (offset as number) < 0 ||
      !Number.isSafeInteger(length) ||
      (length as number) < 1 ||
      (length as number) > AGENT_ASSET_CHUNK_BYTES
    )
      invalid();
    const target = await this.filePath(value.agentId, value.path, signal),
      file = await fs.open(target, "r");
    try {
      const before = await file.stat();
      if (before.size > AGENT_ASSET_MAX_BYTES)
        invalid("资产超过 256 MiB 读取上限");
      const bytes = Buffer.alloc(
        Math.min(
          length as number,
          Math.max(0, before.size - (offset as number))
        )
      );
      let size = 0;
      while (size < bytes.length) {
        signal.throwIfAborted();
        const part = await file.read(
          bytes,
          size,
          bytes.length - size,
          (offset as number) + size
        );
        if (!part.bytesRead) break;
        size += part.bytesRead;
      }
      if (
        version(before) !== version(await file.stat()) ||
        version(before) !==
          version(await fs.lstat(await this.target(value.agentId, value.path)))
      )
        invalid("资产读取期间已变化，请重试");
      return {
        data: bytes.subarray(0, size).toString("base64"),
        offset: (offset as number) + size,
        size: before.size,
        version: version(before),
      };
    } finally {
      await file.close();
    }
  }
  private async info(
    id: unknown,
    name: string,
    signal: AbortSignal
  ): Promise<AgentPrivateAssetInfo> {
    const target = await this.filePath(id, "assets/" + name, signal),
      before = await fs.lstat(target);
    const mimeType = await detectAssetMime(target, name),
      thumbnailPath = "assets/.thumbnails/" + stem(name) + ".jpg",
      thumbnail = await optionalStat(await this.target(id, thumbnailPath));
    if (version(before) !== version(await fs.lstat(target)))
      invalid("资产文件在读取时已变化");
    return {
      filename: name,
      path: "assets/" + name,
      size: before.size,
      mimeType,
      ...(thumbnail?.isFile() ? { thumbnailPath } : {}),
    };
  }
  private async access(id: string, context: ToolCallContext) {
    const relative = this.base(id),
      directory = applicationPath(this.root, relative),
      base = await canonicalPath(directory);
    context.signal.throwIfAborted();
    await fs.mkdir(base, { recursive: true });

    const baseInfo = await fs.lstat(base);
    const guard = async (paths: string[] = []) => {
      context.signal.throwIfAborted();

      if ((await canonicalPath(directory)) !== base)
        invalid("智能体目录已变化，请重新加载");
      const current = await fs.stat(base);
      if (
        !current.isDirectory() ||
        current.dev !== baseInfo.dev ||
        current.ino !== baseInfo.ino
      )
        invalid("智能体目录已变化，请重新加载");
      for (const name of paths) {
        const resolved = await canonicalPath(name);
        if (!withinPath(resolved, base)) invalid("资源路径超出智能体目录");
        const child = path.relative(base, resolved);
        if (child)
          await containedApplicationPath(base, child.split(path.sep).join("/"));
      }
    };
    return {
      guard,
      security: new FileSecurity({
        sandboxMode: "whitelist",
        allowedDirectories: [base],
        blackListRules: [],
        maxFileSize: AGENT_ASSET_MAX_BYTES,
      }),
    };
  }
  private async source(
    command: AgentAssetImport,
    context: ToolCallContext
  ): Promise<Buffer> {
    if (command.source.kind === "upload") {
      const { token, entry } = this.upload({
        agentId: command.agentId,
        token: command.source.token,
      });
      if (entry.fileName !== command.fileName || entry.offset !== entry.size)
        invalid("上传尚未完成或文件名已变化，请重新上传");
      const bytes = Buffer.concat(entry.chunks, entry.size);
      this.drop(token);
      return bytes;
    }
    const source = absoluteFilePath(command.source.path),
      real = await canonicalPath(source);
    if (path.relative(source, real))
      invalid("上传来源包含重定向链接，请重新选择文件");
    const realRoot = await canonicalPath(this.root);
    if (withinPath(real, realRoot)) invalid("请选择应用数据目录外的原始文件");
    const file = await fs.open(real, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > AGENT_ASSET_MAX_BYTES)
        invalid("资产需为 256 MiB 以内的普通文件");
      const bytes = Buffer.alloc(before.size + 1);
      let size = 0;
      while (size < bytes.length) {
        context.signal.throwIfAborted();
        const part = await file.read(
          bytes,
          size,
          Math.min(256 * 1024, bytes.length - size),
          null
        );
        if (!part.bytesRead) break;
        size += part.bytesRead;
      }
      if (
        size !== before.size ||
        version(before) !== version(await file.stat()) ||
        path.relative(real, await canonicalPath(source)) ||
        version(before) !== version(await fs.lstat(source))
      )
        invalid("来源文件读取期间发生变化，请重新选择");
      return bytes.subarray(0, size);
    } finally {
      await file.close();
    }
  }
  private claimUpload(id: string, fileName: string, token: string) {
    const { entry } = this.upload({ agentId: id, token });
    if (
      entry.claimed ||
      entry.fileName !== fileName ||
      entry.offset !== entry.size
    )
      invalid("上传尚未完成或已交由后台保存");
    entry.claimed = true;
    entry.expiresAt = Infinity;
    return token;
  }
  private async restore(
    value: unknown,
    context: ToolCallContext
  ): Promise<AgentAssetRestoreResult> {
    object(value);
    fields(value, ["agentId", "config", "files", "source"]);
    const id = agentId(value.agentId);
    validateAgentRestoreInput(value.config, value.files);
    const config = value.config as object,
      files = value.files;
    object(value.source);
    fields(value.source, ["kind", "token"]);
    if (value.source.kind !== "upload") invalid("请先上传导入资产");
    const token = this.claimUpload(
      id,
      AGENT_ASSET_RESTORE_INPUT,
      text(value.source.token, 64)
    );
    try {
      return await this.lanes.run(
        [applicationPath(this.root, "agent-manager/agents")],
        context.signal,
        async () => {
          const bytes = await this.source(
            {
              agentId: id,
              fileName: AGENT_ASSET_RESTORE_INPUT,
              source: { kind: "upload", token },
            },
            context
          );
          return this.publishRestoredBytes(id, config, files, bytes, context);
        }
      );
    } finally {
      this.drop(token);
    }
  }

  /** Process-owned intake for a batch; caller holds its own execution/cancellation lease. */
  takeRestoreInput(owner: string, uploadToken: string): Buffer {
    const token = this.claimUpload(
      agentId(owner),
      AGENT_ASSET_RESTORE_INPUT,
      uploadToken
    );
    try {
      const { entry } = this.upload({ agentId: owner, token });
      return Buffer.concat(entry.chunks, entry.size);
    } finally {
      this.drop(token);
    }
  }
  async restoreBytes(
    id: string,
    config: object,
    files: import("../../shared/runtime/agent-assets").AgentAssetRestoreFile[],
    bytes: Uint8Array,
    context: ToolCallContext
  ): Promise<AgentAssetRestoreResult> {
    validateAgentRestoreInput(config, files);
    return this.lanes.run(
      [applicationPath(this.root, "agent-manager/agents")],
      context.signal,
      () =>
        this.publishRestoredBytes(agentId(id), config, files, bytes, context)
    );
  }
  private async publishRestoredBytes(
    id: string,
    config: object,
    files: import("../../shared/runtime/agent-assets").AgentAssetRestoreFile[],
    bytes: Uint8Array,
    context: ToolCallContext
  ): Promise<AgentAssetRestoreResult> {
    const directory = "assets/import-" + randomUUID();
    const { entries, changes } = prepareAgentAssetRestore(
      config,
      files,
      bytes,
      id,
      directory
    );
    context.signal.throwIfAborted();
    if (!entries.size) return { directory: null, changes: [] };
    const target = await this.target(id, directory, true);
    const access = await this.access(id, context);
    context.reportProgress("正在恢复导入资产", 0.2);
    try {
      await publishDirectory(target, entries, access, context, this.journals);
    } catch (error) {
      if (error instanceof ToolRecoveryError)
        throw new ToolRecoveryError(error.code, error.message, {
          ...(error.details &&
          typeof error.details === "object" &&
          !Array.isArray(error.details)
            ? error.details
            : {}),
          directory,
          changes: changes.map((change) => ({ ...change })),
        });
      throw error;
    }
    try {
      await access.guard([target]);
      context.signal.throwIfAborted();
    } catch (error) {
      throw new ToolRecoveryError(
        "AGENT_ASSET_SAVED",
        "导入资产已保存，请检查目录后继续处理",
        {
          directory,
          changes: changes.map((change) => ({ ...change })),
          reason: error instanceof Error ? error.message : String(error),
        }
      );
    }
    return { directory, changes };
  }
  /** Copies the entire private tree through the shared journal; the destination projection is generated by its repository save. */
  async copyPrivateDirectory(
    sourceId: string,
    targetId: string,
    context: ToolCallContext
  ): Promise<string> {
    agentId(sourceId);
    agentId(targetId);
    if (sourceId === targetId) invalid("请选择不同的复制目标");
    const relative = "agent-manager/agents",
      directory = applicationPath(this.root, relative),
      base = await canonicalPath(directory);
    return this.lanes.run([base], context.signal, async () => {
      const source = applicationPath(this.root, this.base(sourceId)),
        target = applicationPath(this.root, this.base(targetId));
      const before = await fs.lstat(base);
      const guard = async (paths: string[] = []) => {
        context.signal.throwIfAborted();

        if ((await canonicalPath(directory)) !== base)
          invalid("智能体目录已变化，请重新加载");
        const current = await fs.stat(base);
        if (
          !current.isDirectory() ||
          current.dev !== before.dev ||
          current.ino !== before.ino
        )
          invalid("智能体目录已变化，请重新加载");
        for (const filename of paths) {
          const resolved = await canonicalPath(filename);
          if (!withinPath(resolved, base)) invalid("复制路径超出智能体目录");
          const child = path.relative(base, resolved);
          if (child)
            await containedApplicationPath(
              base,
              child.split(path.sep).join("/")
            );
        }
      };
      await copyDirectory(
        source,
        target,
        ["agent.json"],
        {
          guard,
          security: new FileSecurity({
            sandboxMode: "whitelist",
            allowedDirectories: [base],
            blackListRules: [],
            maxFileSize: AGENT_ASSET_MAX_BYTES,
          }),
        },
        context,
        this.journals
      );
      return this.base(targetId);
    });
  }
  private async importAsset(
    value: unknown,
    context: ToolCallContext
  ): Promise<AgentPrivateAssetInfo> {
    object(value);
    fields(value, ["agentId", "fileName", "customId", "source"]);
    const id = agentId(value.agentId),
      fileName = relativeApplicationPath(value.fileName);
    if (fileName.includes("/")) invalid();
    object(value.source);
    const source = value.source;
    if (source.kind === "path") {
      fields(source, ["kind", "path"]);
      absoluteFilePath(source.path);
    } else if (source.kind === "upload") {
      fields(source, ["kind", "token"]);
      text(source.token, 64);
    } else invalid();
    if (value.customId !== undefined) text(value.customId, 512);
    const command = value as unknown as AgentAssetImport;
    const relative = this.base(id) + "/assets",
      folder = applicationPath(this.root, relative);
    const claimedToken =
      command.source.kind === "upload"
        ? this.claimUpload(id, fileName, command.source.token)
        : undefined;
    try {
      return await this.lanes.run(
        [applicationPath(this.root, "agent-manager/agents")],
        context.signal,
        async () => {
          const bytes = await this.source(command, context);
          context.signal.throwIfAborted();
          const access = await this.access(id, context);
          const entries = await fs
            .readdir(folder)
            .catch((e: NodeJS.ErrnoException) => {
              if (e.code !== "ENOENT") throw e;
              return [];
            });
          if (entries.length >= 4096) invalid("资产文件较多，请先整理目录");
          const used = new Set(
            entries.map((name) => stem(name).normalize("NFC").toLowerCase())
          );
          const base =
            agentExportName(
              value.customId ? String(value.customId) : stem(fileName)
            ).replace(/^\.+/, "") || "asset";
          const extension = path.extname(fileName).slice(1),
            suffix = /^[a-z0-9]{1,10}$/i.test(extension) ? extension : "bin";
          let name = "",
            target = "";
          for (let index = 0; index <= 4096; index++) {
            name = base + (index ? "-" + index : "") + "." + suffix;
            if (used.has(stem(name).normalize("NFC").toLowerCase())) continue;
            target = await this.target(id, "assets/" + name, true);
            if (!(await optionalStat(target))) break;
            used.add(stem(name).normalize("NFC").toLowerCase());
            target = "";
          }
          if (!target) invalid("文件重名较多，请更换资产名称");
          context.reportProgress("正在保存资产", 0.2);
          await publishFile(
            "write_file",
            target,
            bytes,
            null,
            access,
            context,
            this.journals
          );
          const saved = await fs.lstat(target).catch((error) => {
            throw new ToolRecoveryError(
              "AGENT_ASSET_SAVED",
              "资产文件已保存，请检查资产目录",
              {
                savedPath: "assets/" + name,
                reason: error instanceof Error ? error.message : String(error),
              }
            );
          });
          let warning: string | undefined;
          try {
            const mime = await detectAssetMime(target, name),
              type = mime.startsWith("image/")
                ? "image"
                : mime.startsWith("audio/")
                  ? "audio"
                  : undefined;
            if (type && this.ports) {
              context.reportProgress("正在准备资产预览", 0.7);
              const inspected = await this.ports.inspectMedia(
                target,
                type,
                true
              );
              context.signal.throwIfAborted();
              if (
                version(saved) !==
                version(await fs.lstat(await this.target(id, "assets/" + name)))
              )
                invalid("资产在预览准备期间变化，请检查文件");
              if (
                inspected.thumbnail &&
                (type === "audio" ||
                  Number(inspected.metadata.width) > 400 ||
                  Number(inspected.metadata.height) > 400)
              ) {
                if (inspected.thumbnail.byteLength > 8 * 1024 * 1024)
                  invalid("生成的预览图过大");
                const thumbnail = await this.target(
                  id,
                  "assets/.thumbnails/" + stem(name) + ".jpg"
                );
                await publishFile(
                  "write_file",
                  thumbnail,
                  inspected.thumbnail,
                  null,
                  access,
                  context,
                  this.journals
                );
              }
            }
          } catch (error) {
            if (error instanceof ToolRecoveryError)
              throw new ToolRecoveryError(error.code, error.message, {
                savedPath: "assets/" + name,
                ...(error.details &&
                typeof error.details === "object" &&
                !Array.isArray(error.details)
                  ? error.details
                  : {}),
              });
            if (context.signal.aborted)
              throw new ToolRecoveryError(
                "AGENT_ASSET_SAVED",
                "资产文件已保存，操作随后取消，请在资产目录查看该文件",
                { savedPath: "assets/" + name }
              );
            warning =
              "文件已保存，预览生成失败；可在资产目录查看原文件或重新上传";
            logger.warn(warning, {
              agentId: id,
              path: "assets/" + name,
              error,
            });
          }
          try {
            const info = await this.info(id, name, context.signal);
            if (
              version(saved) !==
              version(await fs.lstat(await this.target(id, "assets/" + name)))
            )
              invalid("资产在保存后变化，请检查文件");
            context.signal.throwIfAborted();
            return { ...info, ...(warning ? { warning } : {}) };
          } catch (error) {
            throw new ToolRecoveryError(
              "AGENT_ASSET_SAVED",
              "资产文件已保存，请在资产目录检查该文件后继续处理",
              {
                savedPath: "assets/" + name,
                reason: error instanceof Error ? error.message : String(error),
              }
            );
          }
        }
      );
    } finally {
      if (claimedToken) this.drop(claimedToken);
    }
  }
  private async remove(
    value: unknown,
    context: ToolCallContext
  ): Promise<AgentAssetRemoval> {
    object(value);
    fields(value, ["agentId", "paths"]);
    const id = agentId(value.agentId);
    if (
      !Array.isArray(value.paths) ||
      !value.paths.length ||
      value.paths.length > 256
    )
      invalid("请选择 1 至 256 个资产");
    const paths = [
      ...new Set(
        (value.paths as unknown[]).map((p) => relativeApplicationPath(p))
      ),
    ];
    for (const name of paths)
      if (!name.startsWith("assets/") || name.startsWith("assets/."))
        invalid("请选择 assets 目录内的原始资源");
    if (!this.ports)
      throw new ToolRuntimeError(
        "AGENT_ASSET_UNAVAILABLE",
        "系统回收站服务暂未就绪，请稍后重试"
      );
    return this.lanes.run(
      [applicationPath(this.root, "agent-manager/agents")],
      context.signal,
      async () => {
        const frozen = new Map<
          string,
          { target: string; version: string } | null
        >();
        // Validate the whole request before the first system side effect.
        for (const relative of paths) {
          const target = await this.target(id, relative, true),
            info = await optionalStat(target);
          if (info && (!info.isFile() || info.isSymbolicLink()))
            invalid("请选择普通资产文件");
          frozen.set(
            relative,
            info ? { target, version: version(info) } : null
          );
        }
        const result: AgentAssetRemoval = { removed: [], failed: [] };
        try {
          for (const relative of paths) {
            context.signal.throwIfAborted();
            const item = frozen.get(relative);
            try {
              if (item) {
                if (
                  version(
                    await fs.lstat(await this.target(id, relative, true))
                  ) !== item.version
                )
                  invalid("资产文件已变化，请重新加载后删除");
                await this.ports!.trashItem(item.target);
              }
              result.removed.push(relative);
              // Imported batches own their previews; a nested file must not delete a root sibling preview.
              if (path.posix.dirname(relative) === "assets") {
                const thumbnail =
                  "assets/.thumbnails/" +
                  stem(path.posix.basename(relative)) +
                  ".jpg";
                try {
                  const folder = applicationPath(
                    this.root,
                    this.base(id) + "/assets"
                  );
                  const siblings = await fs.readdir(folder);
                  const shared = siblings.some(
                    (name) =>
                      name !== path.posix.basename(relative) &&
                      stem(name).toLowerCase() ===
                        stem(path.posix.basename(relative)).toLowerCase()
                  );
                  if (!shared) {
                    const target = await this.target(id, thumbnail, true),
                      info = await optionalStat(target);
                    if (info?.isFile()) await this.ports!.trashItem(target);
                  }
                } catch (error) {
                  logger.warn("资产已删除，缩略图等待清理", {
                    agentId: id,
                    path: thumbnail,
                    error,
                  });
                }
              }
            } catch (error) {
              result.failed.push({
                path: relative,
                message: error instanceof Error ? error.message : String(error),
              });
            }
            context.reportProgress(
              "正在将资产移入回收站",
              (result.removed.length + result.failed.length) / paths.length,
              {
                removed: [...result.removed],
                failed: result.failed.map((f) => ({ ...f })),
              }
            );
          }
          context.signal.throwIfAborted();
        } catch (error) {
          if (result.removed.length)
            throw new ToolRecoveryError(
              "AGENT_ASSET_PARTIAL",
              "部分资产已移入回收站，请查看完成列表后继续处理",
              {
                removed: result.removed,
                failed: result.failed.map((f) => ({ ...f })),
              }
            );
          throw error;
        }
        return result;
      }
    );
  }
  tool(): ToolService {
    const labels: Record<string, string> = {
      path: "读取资产路径",
      list: "读取资产列表",
      read: "读取资产内容",
      beginUpload: "准备上传",
      appendUpload: "接收文件分块",
      discardUpload: "释放上传",
      import: "上传资产",
      restore: "恢复导入资产",
      remove: "删除资产",
    };
    return {
      id: AGENT_ASSET_TOOL,
      name: "智能体私有资产",
      initialize: () => {
        this.closing = false;
        this.timer = setInterval(() => this.sweep(), 30000);
        this.timer.unref?.();
      },
      methods: Object.keys(labels).map((name) => ({
        ...(!["import", "remove", "restore"].includes(name)
          ? { kind: "query" as const }
          : {}),
        timeoutMs: null,
        completionBound: true,
        summarizeRequest: () => null,
        metadata: {
          name,
          displayName: labels[name],
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        invoke: async (args, context): Promise<JsonValue> => {
          if (this.closing) throw Error("资产服务正在退出");
          if (name === "import")
            return { ...(await this.importAsset(args, context)) };
          if (name === "restore") {
            const r = await this.restore(args, context);
            return {
              directory: r.directory,
              changes: r.changes.map((change) => ({ ...change })),
            };
          }
          if (name === "remove") {
            const r = await this.remove(args, context);
            return {
              removed: r.removed,
              failed: r.failed.map((f) => ({ ...f })),
            };
          }
          return (await this.query(
            name,
            args,
            context
          )) as import("../../shared/runtime/tools").JsonValue;
        },
      })),
      dispose: () => {
        this.closing = true;
        clearInterval(this.timer);
        this.uploads.clear();
        this.reserved = 0;
      },
    };
  }
}
