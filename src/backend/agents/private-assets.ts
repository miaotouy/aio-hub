// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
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
  AGENT_ASSET_INPUT_DIRECTORY,
  AGENT_ASSET_READ_BYTES,
  type AgentAssetSourceInfo,
  type AgentAssetRestoreResult,
  type AgentPrivateAssetInfo,
  type AgentAssetRemoval,
} from "../../shared/runtime/agent-assets";
import type { JsonValue } from "../../shared/runtime/tools";
import type { AgentAsset, ChatAgent } from "../../shared/agents/types";
import {
  agentResourceKey,
  agentResourceReferences,
} from "../../shared/agents/resource-references";
import { isAgentId } from "../../shared/agents/identity";
import { unwrappedAssetPath } from "../../shared/agents/exchange-policy";
import { inspectAssetLayout } from "./asset-layout";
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
function uniqueFilenames(assets: AgentAsset[]) {
  const index = new Map<string, AgentAsset | null>();
  for (const asset of assets) {
    if (asset?.filename)
      index.set(asset.filename, index.has(asset.filename) ? null : asset);
  }
  return index;
}
async function fileDigest(file: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal }))
    hash.update(chunk);
  return hash.digest("hex");
}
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
function removalPath(value: unknown, explicitThumbnail = false) {
  const relative = relativeApplicationPath(value);
  if (
    !relative.startsWith("assets/") ||
    (relative.startsWith("assets/.") &&
      !(explicitThumbnail && relative.startsWith("assets/.thumbnails/")))
  )
    invalid("请选择 assets 目录内的资源");
  return relative;
}
/** One owner for private Agent resource files, native media preparation and accepted mutations. */
export class AgentPrivateAssets {
  private lanes = new FileOperationLanes();
  private inputs = new Map<string, string>();
  constructor(
    private root: string,
    private ports:
      Pick<AssetStoragePorts, "trashItem" | "inspectMedia"> | undefined,
    private journals: FileReplacementJournals,
    private heldFiles?: (id: string) => Promise<Set<string>>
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
  /** Runs once for this backend lifetime, before clients can hand over new input paths. */
  async initializeInputs(): Promise<void> {
    const directory = await containedApplicationPath(
      this.root,
      AGENT_ASSET_INPUT_DIRECTORY
    );
    await fs.mkdir(directory, { recursive: true });
    for (const name of await fs.readdir(directory)) {
      const target = await containedApplicationPath(directory, name);
      // Both lexical and physical containment were verified above before recursive removal.
      await fs.rm(target, { recursive: true, force: true });
    }
  }
  private sourcePath(value: unknown): string {
    object(value);
    fields(value, ["kind", "path"]);
    if (value.kind !== "path") invalid("请选择本机资源文件");
    return absoluteFilePath(value.path);
  }
  /** Acceptance owns private input cleanup, including failure and cancellation before invocation. */
  async reserveSource(
    value: unknown,
    taskId: string
  ): Promise<() => Promise<void>> {
    const source = this.sourcePath(value);
    const directory = applicationPath(this.root, AGENT_ASSET_INPUT_DIRECTORY);
    if (path.relative(directory, path.dirname(source))) return async () => {};
    await containedApplicationPath(
      this.root,
      AGENT_ASSET_INPUT_DIRECTORY + "/" + path.basename(source)
    );
    const key = process.platform === "win32" ? source.toLowerCase() : source;
    if (this.inputs.has(key)) invalid("资源已交由后台处理，请等待任务完成");
    this.inputs.set(key, taskId);
    return async () => {
      try {
        await containedApplicationPath(
          this.root,
          AGENT_ASSET_INPUT_DIRECTORY + "/" + path.basename(source)
        );
        await fs.rm(source, { force: true });
      } catch (error) {
        logger.warn("清理资产暂存文件失败，将在下次启动时重试", error);
      } finally {
        if (this.inputs.get(key) === taskId) this.inputs.delete(key);
      }
    };
  }
  private query(
    name: string,
    value: unknown,
    context: ToolCallContext
  ): Promise<unknown> | unknown {
    object(value);
    context.signal.throwIfAborted();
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
    if (name === "version") {
      fields(value, ["agentId", "path"]);
      return this.fileVersion(value.agentId, removalPath(value.path, true));
    }
    if (name === "inspectSource") {
      fields(value, ["fileName", "source"]);
      return this.inspectSource(value.source, text(value.fileName), context);
    }
    invalid();
  }
  private async fileVersion(id: unknown, relative: string) {
    const info = await optionalStat(await this.target(id, relative, true));
    if (!info) return null;
    if (!info.isFile() || info.isSymbolicLink()) invalid("请选择普通资产文件");
    return version(info);
  }
  private async filePath(id: unknown, relative: unknown, signal: AbortSignal) {
    const target = await this.target(id, relative),
      info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) invalid("资产需为普通文件");
    signal.throwIfAborted();
    return target;
  }
  async readImage(id: string, asset: AgentAsset, signal: AbortSignal) {
    const file = await this.filePath(id, asset.path, signal);
    const info = await fs.stat(file);
    if (!info.size || info.size > AGENT_ASSET_MAX_BYTES)
      invalid("图片大小超出限制");
    const bytes = await fs.readFile(file, { signal });
    const { fileTypeFromBuffer } = await import("file-type");
    const detected = await fileTypeFromBuffer(bytes);
    if (bytes.length !== info.size || !detected?.mime.startsWith("image/"))
      invalid("无法识别图片格式");
    return {
      mimeType: detected.mime,
      extension: detected.ext,
      bytes,
    };
  }
  /** 缺失文件没有可用引用。旧素材只在大小匹配时读取内容。 */
  async inspectContent(
    id: string,
    asset: AgentAsset,
    signal: AbortSignal,
    candidateSize?: number
  ) {
    signal.throwIfAborted();
    const file = await this.target(id, asset.path);
    const info = await optionalStat(file);
    if (!info?.isFile()) return;
    if (info.size !== candidateSize || asset.sha256)
      return { size: info.size, sha256: asset.sha256 };
    return { size: info.size, sha256: await fileDigest(file, signal) };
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
      length = value.length ?? AGENT_ASSET_READ_BYTES;
    if (
      !Number.isSafeInteger(offset) ||
      (offset as number) < 0 ||
      !Number.isSafeInteger(length) ||
      (length as number) < 1 ||
      (length as number) > AGENT_ASSET_READ_BYTES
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
  private async resolveSource(value: unknown) {
    const source = this.sourcePath(value),
      real = await canonicalPath(source);
    if (path.relative(source, real))
      invalid("资源来源包含重定向链接，请重新选择文件");
    const realRoot = await canonicalPath(this.root);
    const staging = applicationPath(this.root, AGENT_ASSET_INPUT_DIRECTORY);
    const isStaged = !path.relative(staging, path.dirname(source));
    if (isStaged)
      await containedApplicationPath(
        this.root,
        AGENT_ASSET_INPUT_DIRECTORY + "/" + path.basename(source)
      );
    else if (withinPath(real, realRoot))
      invalid("请选择应用数据目录外的原始文件");
    return source;
  }
  private async sourceStat(source: string, expectedVersion?: string) {
    const info = await optionalStat(source);
    if (!info || (expectedVersion && version(info) !== expectedVersion))
      invalid("来源文件已移走或修改，请重新选择文件");
    if (!info.isFile() || info.size > AGENT_ASSET_MAX_BYTES)
      invalid("资产需为 256 MiB 以内的普通文件");
    return info;
  }
  private async inspectSource(
    value: unknown,
    fileName: string,
    context: ToolCallContext
  ): Promise<AgentAssetSourceInfo> {
    const source = await this.resolveSource(value);
    const info = await this.sourceStat(source);
    const stamp = version(info);
    const mimeType = await detectAssetMime(source, fileName);
    await this.sourceStat(source, stamp);
    context.signal.throwIfAborted();
    return { path: source, version: stamp, size: info.size, mimeType };
  }
  async readSource(
    value: unknown,
    context: ToolCallContext,
    expectedVersion?: string
  ): Promise<Buffer> {
    const source = await this.resolveSource(value);
    const initial = await this.sourceStat(source, expectedVersion);
    const file = await fs.open(source, "r");
    try {
      const before = await file.stat();
      if (version(initial) !== version(before))
        invalid("来源文件读取期间发生变化，请重新选择");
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
        path.relative(source, await canonicalPath(source)) ||
        version(before) !== version(await fs.lstat(source))
      )
        invalid("来源文件读取期间发生变化，请重新选择");
      return bytes.subarray(0, size);
    } finally {
      await file.close();
    }
  }
  private async restore(
    value: unknown,
    context: ToolCallContext
  ): Promise<AgentAssetRestoreResult> {
    object(value);
    fields(value, ["agentId", "config", "files", "source"]);
    const id = agentId(value.agentId);
    validateAgentRestoreInput(value.config, value.files);
    const files = value.files;
    return this.lanes.run(
      [applicationPath(this.root, "agent-manager/agents")],
      context.signal,
      async () => {
        const bytes = await this.readSource(value.source, context);
        return this.publishRestoredBytes(
          id,
          value.config as object,
          files,
          bytes,
          context
        );
      }
    );
  }

  /** Resolve only the target's own files. An earlier upgrade may have left a foreign batch prefix. */
  private async localAssetFile(id: string, value?: string) {
    if (typeof value !== "string") return;
    const relative = value.replace(/\\/g, "/");
    if (!relative.startsWith("assets/")) return;
    const uploaded = unwrappedAssetPath(relative);
    for (const candidate of new Set([relative, uploaded])) {
      const absolute = await this.target(id, candidate, true);
      const info = await optionalStat(absolute);
      if (info?.isFile()) return { path: candidate, absolute, size: info.size };
    }
  }

  /** A configuration-only export can reduce a nested avatar to its filename. */
  async relinkAvatar(
    current: ChatAgent,
    agent: ChatAgent,
    signal: AbortSignal,
    layout?: Awaited<ReturnType<typeof inspectAssetLayout>>
  ) {
    const icon = agent.icon;
    if (
      !icon ||
      !/^(?:assets\/)?[^/\\:]+\.(?:png|jpe?g|webp|gif|avif|bmp|svg|ico)$/i.test(
        icon
      )
    )
      return;
    const exists = async (relative: string) =>
      (await optionalStat(await this.target(current.id, relative)))?.isFile();
    if (await exists(icon)) return;
    const name = path.posix.basename(icon);
    const previous = current.icon;
    if (
      previous &&
      previous !== icon &&
      (previous === name || previous.startsWith("assets/")) &&
      path.posix.basename(previous) === name &&
      (await exists(previous))
    ) {
      agent.icon = previous;
      return;
    }
    const local =
      layout ??
      (await inspectAssetLayout(
        applicationPath(this.root, this.base(current.id)),
        signal
      ));
    const match = local.files.get(name);
    if (match && (await exists(match))) agent.icon = match;
  }

  /** 随包素材沿用相同内容的本地身份；仅有配置时还需接回本机文件。 */
  async relinkImportedAssets(
    current: ChatAgent,
    incoming: AgentAsset[] | undefined,
    bundled: ReadonlyMap<string, Uint8Array>,
    signal: AbortSignal
  ) {
    if (!Array.isArray(incoming) || !Array.isArray(current.assets)) return;
    const byId = new Map(current.assets.map((asset) => [asset.id, asset]));
    const localFiles = uniqueFilenames(current.assets);
    const incomingFiles = uniqueFilenames(incoming);
    for (const [index, asset] of incoming.entries()) {
      signal.throwIfAborted();
      if (!asset?.id) continue;
      const bytes = bundled.get(`assets.${index}.path`);
      let local = byId.get(asset.id);
      if (local?.filename !== asset.filename) {
        // 名称可编辑，跨设备改名时用两侧唯一的原文件名定位候选。
        if (!bytes || !incomingFiles.get(asset.filename)) continue;
        local = localFiles.get(asset.filename) ?? undefined;
      }
      if (!local?.entryId || local.type !== asset.type) continue;
      if (bytes) {
        // 配置中的摘要可能过期。仅同大小的候选需要读盘，随包文件仍按新批次发布。
        try {
          const file = await this.localAssetFile(current.id, local.path);
          if (file?.size !== bytes.byteLength) continue;
          const digest = createHash("sha256").update(bytes).digest("hex");
          if (digest === (await fileDigest(file.absolute, signal)))
            asset.entryId = local.entryId;
        } catch (error) {
          signal.throwIfAborted();
          logger.warn("旧素材无法核对，按新条目导入", error);
        }
        continue;
      }
      const file = await this.localAssetFile(current.id, local.path);
      if (!file) continue;
      asset.entryId = local.entryId;
      if (local.sha256) asset.sha256 = local.sha256;
      else delete asset.sha256;
      asset.path = file.path;
      asset.size = file.size;
      if (bundled.has(`assets.${index}.thumbnailPath`)) continue;
      const thumbnail = await this.localAssetFile(
        current.id,
        local.thumbnailPath
      );
      if (thumbnail) asset.thumbnailPath = thumbnail.path;
      else delete asset.thumbnailPath;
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
    context: ToolCallContext,
    flatten: readonly string[]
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
        this.journals,
        flatten
      );
      return this.base(targetId);
    });
  }
  private async importAsset(
    value: unknown,
    context: ToolCallContext
  ): Promise<AgentPrivateAssetInfo> {
    object(value);
    fields(value, [
      "agentId",
      "fileName",
      "customId",
      "source",
      "sourceVersion",
    ]);
    const id = agentId(value.agentId),
      fileName = relativeApplicationPath(value.fileName);
    if (fileName.includes("/")) invalid();
    this.sourcePath(value.source);
    const sourceVersion =
      value.sourceVersion === undefined
        ? undefined
        : text(value.sourceVersion, 512);
    if (value.customId !== undefined) text(value.customId, 512);
    const relative = this.base(id) + "/assets",
      folder = applicationPath(this.root, relative);
    return await this.lanes.run(
      [applicationPath(this.root, "agent-manager/agents")],
      context.signal,
      async () => {
        const bytes = await this.readSource(
          value.source,
          context,
          sourceVersion
        );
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
        await publishFile(target, bytes, null, access, context, this.journals);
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
        let thumbnailVersion: string | undefined;
        try {
          const mime = await detectAssetMime(target, name),
            type = mime.startsWith("image/")
              ? "image"
              : mime.startsWith("audio/")
                ? "audio"
                : undefined;
          if (type && this.ports) {
            context.reportProgress("正在准备资产预览", 0.7);
            const inspected = await this.ports.inspectMedia(target, type, true);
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
                thumbnail,
                inspected.thumbnail,
                null,
                access,
                context,
                this.journals
              );
              thumbnailVersion = version(await fs.lstat(thumbnail));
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
          return {
            ...info,
            version: version(saved),
            ...(thumbnailVersion ? { thumbnailVersion } : {}),
            ...(warning ? { warning } : {}),
          };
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
  }
  /** Capture versions before the edit, then recycle only files still unused after saving. */
  async prepareRecycle(
    id: string,
    assets: AgentAsset[],
    context: ToolCallContext
  ) {
    const versions = new Map<string, string>();
    const key = agentResourceKey(id);
    let pending = false;
    for (const asset of assets) {
      for (const file of [asset.path, asset.thumbnailPath]) {
        const relative = file?.replace(/\\/g, "/");
        if (!relative?.startsWith("assets/") || versions.has(relative))
          continue;
        try {
          const stamp = await this.fileVersion(id, removalPath(relative, true));
          if (stamp) versions.set(relative, stamp);
        } catch {
          pending = true;
        }
      }
    }
    return async (latest: ChatAgent) => {
      const used = new Set(
        agentResourceReferences(latest).map(({ value }) => key(value))
      );
      const unused = [...versions.keys()].filter(
        (path) => !used.has(key(path))
      );
      for (let i = 0; i < unused.length; i += 256) {
        const paths = unused.slice(i, i + 256);
        const { failed } = await this.remove(
          {
            agentId: id,
            paths,
            expectedVersions: Object.fromEntries(versions),
          },
          {
            ...context,
            reportProgress: (message, value) =>
              context.reportProgress(message, value),
          }
        );
        if (failed.length) pending = true;
      }
      return !pending;
    };
  }
  private async remove(
    value: unknown,
    context: ToolCallContext
  ): Promise<AgentAssetRemoval> {
    object(value);
    fields(value, ["agentId", "paths", "expectedVersions"]);
    const id = agentId(value.agentId);
    if (
      !Array.isArray(value.paths) ||
      !value.paths.length ||
      value.paths.length > 256
    )
      invalid("请选择 1 至 256 个资产");
    const expected = value.expectedVersions;
    if (expected !== undefined) object(expected);
    const paths = [
      ...new Set(
        (value.paths as unknown[]).map((p) =>
          removalPath(p, expected !== undefined)
        )
      ),
    ];
    if (expected) for (const relative of paths) text(expected[relative], 512);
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
        const held = await this.heldFiles?.(id);
        try {
          for (const relative of paths) {
            context.signal.throwIfAborted();
            if (held?.has(relative)) {
              result.removed.push(relative);
              continue;
            }
            const item = frozen.get(relative);
            try {
              if (item) {
                if (
                  (expected && expected[relative] !== item.version) ||
                  version(
                    await fs.lstat(await this.target(id, relative, true))
                  ) !== item.version
                )
                  invalid("资产文件已变化，请重新加载后删除");
                await this.ports!.trashItem(item.target);
              }
              result.removed.push(relative);
              // Imported batches own their previews; a nested file must not delete a root sibling preview.
              if (!expected && path.posix.dirname(relative) === "assets") {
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
      version: "读取资产文件版本",
      inspectSource: "检查本机资产来源",
      import: "上传资产",
      restore: "恢复导入资产",
      remove: "删除资产",
    };
    return {
      id: AGENT_ASSET_TOOL,
      name: "智能体私有资产",
      methods: Object.keys(labels).map((name) => ({
        ...(!["import", "remove", "restore"].includes(name)
          ? { kind: "query" as const }
          : {}),
        timeoutPolicy: "domain" as const,
        completionBound: true,
        summarizeRequest: () => null,
        ...(["import", "restore"].includes(name)
          ? {
              reserveRequest: (
                args: Readonly<
                  import("../../shared/runtime/tools").ToolArguments
                >,
                taskId: string
              ) => this.reserveSource(args.source, taskId),
            }
          : {}),
        metadata: {
          name,
          displayName: labels[name],
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        invoke: async (args, context): Promise<JsonValue> => {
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
    };
  }
}
