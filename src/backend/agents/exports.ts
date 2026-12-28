// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import type { Stats } from "node:fs";
import { Readable } from "node:stream";
import JSZip from "jszip";
import yaml from "js-yaml";
import {
  containedApplicationPath,
  applicationPath,
  relativeApplicationPath,
  absoluteFilePath,
  canonicalPath,
} from "../../background-runtime/host/application-files";
import { withinPath } from "../../background-runtime/host/file-security";
import { NodeContextImages } from "../../background-runtime/context/images";
import { AGENT_ASSET_MAX_BYTES } from "../../shared/runtime/agent-assets";
import {
  AGENT_EXPORT_TOOL,
  agentExportName,
  type AgentExportCommand,
  type AgentExportResult,
} from "../../shared/runtime/agent-exports";
import {
  createAgentPackage,
  createLegacyAgentPackage,
  portableAgent,
  unwrappedAssetPath,
} from "../../shared/agents/exchange-policy";
import { agentResourceReferences } from "../../shared/agents/resource-references";
import { isAgentId } from "../../shared/agents/identity";
import type { ChatAgent } from "../../shared/agents/types";
import type { STWorldbook } from "../../shared/worldbook/types";
import type { ImageLibraries } from "./image-libraries";
import type { AgentRepository } from "./repository";
import {
  publishGeneratedFile,
  publishGeneratedDirectory,
} from "../storage/generated-output";
import {
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolService,
  type ToolCallContext,
} from "../tools/types";
import { embedAgentBundle, isPng } from "./export-png";

const MAX_FILE = 32 * 1024 * 1024,
  MAX_TOTAL = 64 * 1024 * 1024,
  MAX_PREVIEW = 16 * 1024 * 1024;
function checkPreviewSize(size: number) {
  if (!size || size > MAX_PREVIEW) fail("预览图需在 16 MiB 以内");
}
const version = (s: Stats) =>
  JSON.stringify([s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]);
const identity = (s: Stats) => [s.dev, s.ino].join(":");
function fail(message: string): never {
  throw new ToolRuntimeError("AGENT_EXPORT_INVALID", message);
}
const stat = (name: string) =>
  fs.lstat(name).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return undefined;
  });
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function validateAgentExport(value: unknown): AgentExportCommand {
  if (
    !record(value) ||
    Object.keys(value).some(
      (k) =>
        ![
          "agents",
          "destination",
          "preview",
          "includeAssets",
          "includeWorldbooks",
          "embedWorldbooks",
          "format",
          "exportType",
          "separateFolders",
          "legacyMessageContent",
        ].includes(k)
    )
  )
    fail("导出参数无效");
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.agents) || !v.agents.length || v.agents.length > 64)
    fail("请选择 1 至 64 个智能体");
  const ids = new Set<string>();
  for (const a of v.agents as unknown[]) {
    if (
      !record(a) ||
      Object.keys(a).some((k) => !["id", "expectedRevision"].includes(k)) ||
      !isAgentId(a.id) ||
      !Number.isSafeInteger(a.expectedRevision) ||
      (a.expectedRevision as number) < 1 ||
      ids.has(a.id as string)
    )
      fail("请重新加载智能体后导出");
    ids.add((a as { id: string }).id);
  }
  if (typeof v.destination !== "string" || v.destination.length > 4096)
    fail("请选择有效的导出路径");
  absoluteFilePath(v.destination);
  for (const key of [
    "includeAssets",
    "includeWorldbooks",
    "embedWorldbooks",
    "separateFolders",
    "legacyMessageContent",
  ]) {
    if (
      (key === "includeAssets" || v[key] !== undefined) &&
      typeof v[key] !== "boolean"
    )
      fail("导出选项无效");
  }
  if (v.format !== undefined && !["json", "yaml"].includes(String(v.format)))
    fail("导出格式无效");
  if (
    v.exportType !== undefined &&
    !["zip", "folder", "file", "png"].includes(String(v.exportType))
  )
    fail("导出类型无效");
  if (v.preview !== undefined) {
    const preview = v.preview;
    if (!record(preview)) fail("预览图参数无效");
    if (preview.kind === "avatar") {
      if (
        Object.keys(preview).some((k) => !["kind", "agentId"].includes(k)) ||
        !ids.has(preview.agentId as string)
      )
        fail("请选择已选智能体的头像");
    } else if (preview.kind === "bytes") {
      if (
        Object.keys(preview).some((k) => !["kind", "data"].includes(k)) ||
        typeof preview.data !== "string" ||
        !preview.data.length ||
        preview.data.length > Math.ceil(MAX_PREVIEW / 3) * 4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
          preview.data
        )
      )
        fail("预览图需为 16 MiB 以内的有效图片");
    } else fail("预览图参数无效");
  }
  if (v.exportType === "png" && !v.preview) fail("请选择 PNG 导出的预览图");
  if (v.exportType !== "png" && v.preview) fail("当前导出类型无需预览图");
  return structuredClone(v) as unknown as AgentExportCommand;
}
function uniqueName(name: string, used: Set<string>) {
  const base = agentExportName(name);
  let candidate = base,
    n = 1;
  while (used.has(candidate.toLowerCase())) candidate = base + "_" + n++;
  used.add(candidate.toLowerCase());
  return candidate;
}
/** Saved snapshots and bounded private resources are assembled before the first external write. */
export class AgentExports {
  private active = 0;
  private closing = false;
  private images: Pick<NodeContextImages, "encodeImage" | "shutdown">;
  constructor(
    private root: string,
    private agents: Pick<AgentRepository, "get"> &
      Partial<Pick<AgentRepository, "listAssetIdentities">>,
    private worldbooks: (
      ids: string[],
      signal: AbortSignal
    ) => Promise<STWorldbook[]>,
    private runtimeRoot: string,
    private suppliedImages?: Pick<
      NodeContextImages,
      "encodeImage" | "shutdown"
    >,
    private listLibraryIdentities: ImageLibraries["identities"] = async () =>
      (await agents.listAssetIdentities?.()) ?? []
  ) {
    this.images = suppliedImages ?? new NodeContextImages(runtimeRoot);
  }
  private async readAsset(
    agentId: string,
    relative: string,
    signal: AbortSignal,
    checkSize: (size: number) => void
  ): Promise<Buffer> {
    relativeApplicationPath(relative);
    const filename = await containedApplicationPath(
        applicationPath(this.root, "agent-manager/agents/" + agentId),
        relative
      ),
      file = await fs
        .open(filename, "r")
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          throw new ToolRuntimeError(
            "AGENT_EXPORT_ASSET_MISSING",
            "找不到智能体资源，请补齐文件或更新引用：" + relative
          );
        });
    try {
      const before = await file.stat();
      if (!before.isFile()) fail("资产需为普通文件：" + relative);
      checkSize(before.size);
      const bytes = Buffer.alloc(before.size + 1);
      let size = 0;
      while (size < bytes.length) {
        signal.throwIfAborted();
        const result = await file.read(
          bytes,
          size,
          Math.min(65536, bytes.length - size),
          null
        );
        if (!result.bytesRead) break;
        size += result.bytesRead;
      }
      const after = await file.stat(),
        current = await fs.lstat(
          await containedApplicationPath(
            applicationPath(this.root, "agent-manager/agents/" + agentId),
            relative
          )
        );
      if (
        size !== before.size ||
        version(before) !== version(after) ||
        version(before) !== version(current)
      )
        fail("资产在读取期间变化，请重新导出：" + relative);
      signal.throwIfAborted();
      return bytes.subarray(0, size);
    } finally {
      await file.close();
    }
  }
  private async run(
    command: AgentExportCommand,
    context: ToolCallContext
  ): Promise<AgentExportResult> {
    const type = command.exportType ?? "zip",
      format = command.format ?? "json";
    const multiFile = type === "file" && command.agents.length > 1;
    const destination = absoluteFilePath(command.destination);
    const directory = multiFile ? destination : path.dirname(destination),
      realDirectory = await canonicalPath(directory),
      realRoot = await canonicalPath(this.root);
    const direct = async (name: string) => {
      const resolved = await canonicalPath(name);
      if (!withinPath(resolved, realDirectory)) fail("导出路径超出选择目录");
      if (withinPath(resolved, realRoot) || withinPath(name, this.root))
        fail("请选择应用数据目录以外的导出路径");
    };
    await direct(directory);
    await direct(destination);
    const parent = await fs.stat(directory);
    if (!parent.isDirectory()) fail("请选择已有的导出目录");
    const guard = async (paths: string[] = []) => {
      context.signal.throwIfAborted();
      await direct(directory);
      if ((await canonicalPath(directory)) !== realDirectory)
        fail("导出目录已变化，请重新选择目录");
      const now = await fs.stat(directory);
      if (!now.isDirectory() || identity(now) !== identity(parent))
        fail("导出目录已变化，请重新选择目录");
      for (const name of paths) {
        if (!withinPath(await canonicalPath(name), realDirectory))
          fail("导出路径超出选择目录");
        await direct(name);
      }
    };
    const initialTarget = multiFile ? undefined : await stat(destination);
    if (type === "folder" && initialTarget)
      fail("导出文件夹已存在，请选择其他名称");
    if (
      !multiFile &&
      type !== "folder" &&
      initialTarget &&
      !initialTarget.isFile()
    )
      fail("请选择普通文件作为导出目标");
    const snapshots: ChatAgent[] = [];
    let snapshotBytes = 0;
    for (const selected of command.agents) {
      context.signal.throwIfAborted();
      const agent = await this.agents.get(selected.id);
      if (!agent || agent.repositoryRevision !== selected.expectedRevision)
        fail("智能体已更新，请重新加载后导出");
      const size = Buffer.byteLength(JSON.stringify(agent));
      snapshotBytes += size;
      if (size > 8 * 1024 * 1024 || snapshotBytes > MAX_TOTAL)
        fail("智能体配置过大，请分批整理后导出");
      if (
        [agent.assets, agent.avatarHistory, agent.assetGroups].some(
          (values) => values && values.length > 4096
        )
      )
        fail("智能体资源条目过多，请分批整理后导出");
      snapshots.push(agent);
    }
    const wbIds =
      type !== "file" && command.includeWorldbooks
        ? [...new Set(snapshots.flatMap((a) => a.worldbookIds ?? []))]
        : [];
    if (wbIds.length > 256) fail("绑定世界书过多，请分批导出");
    const worldbooks = wbIds.length
      ? await this.worldbooks(wbIds, context.signal)
      : [];
    if (worldbooks.length !== wbIds.length)
      fail("部分世界书无法读取，请检查绑定");
    const books = new Map(wbIds.map((id, i) => [id, worldbooks[i]]));
    const entries = new Map<string, Uint8Array>(),
      names = new Set<string>();
    const usedEntries = new Set<string>();
    let assetBytes = 0,
      contentBytes = 0;
    const countBytes = (size: number, assetPath?: string) => {
      // ZIP and folder assets share the desktop import limit. PNG embeds everything as Base64.
      if (assetPath && type !== "png") {
        assetBytes += size;
        if (assetBytes > AGENT_ASSET_MAX_BYTES)
          fail("导出资产总量超过 256 MiB，请减少资产或分批导出：" + assetPath);
        return;
      }
      contentBytes += size;
      if (size > MAX_FILE || contentBytes > MAX_TOTAL)
        fail(
          type === "png"
            ? "PNG 内嵌内容超过单文件 32 MiB 或整批 64 MiB，请改用 ZIP 导出"
            : "配置与世界书超过单文件 32 MiB 或整批 64 MiB，请分批导出"
        );
    };
    const add = (name: string, content: Uint8Array) => {
      relativeApplicationPath(name);
      const key = name.normalize("NFC").toLowerCase();
      if (usedEntries.has(key)) fail("导出文件名冲突：" + name);
      if (entries.size >= 4096) fail("导出文件超过 4096 个，请分批导出");
      usedEntries.add(key);
      entries.set(name, content);
    };
    const encode = (v: unknown) => {
      const bytes = Buffer.from(
        format === "yaml"
          ? yaml.dump(v, { noRefs: true })
          : JSON.stringify(v, null, 2)
      );
      countBytes(bytes.byteLength);
      return bytes;
    };
    const wbNames = new Map<string, string>(),
      usedBooks = new Set<string>();
    for (const id of wbIds)
      wbNames.set(
        id,
        "worldbooks/" +
          uniqueName(books.get(id)!.metadata?.name ?? "Worldbook", usedBooks) +
          "." +
          format
      );
    const bookKeys = new Map(
      wbIds.map((id, index) => [id, `book-${index + 1}`])
    );
    const libraries = new Map(
      (await this.listLibraryIdentities()).map((library) => [
        library.id,
        library,
      ])
    );
    for (const agent of snapshots) libraries.set(agent.id, agent);
    const libraryIdentities = [...libraries.values()];
    const outputs: string[] = [];
    const expected = new Map<string, string | null>();
    let index = 0;
    for (const agent of snapshots) {
      context.signal.throwIfAborted();
      const name = uniqueName(agent.displayName || agent.name, names);
      const data = portableAgent(agent, libraryIdentities);
      const includeFiles = command.includeAssets && type !== "file";
      const copied = new Map<string, string>();
      const assetPrefix =
        snapshots.length > 1 || command.separateFolders ? name + "/" : "";
      const copy = async (relative: string, avatar: boolean) => {
        relativeApplicationPath(relative);
        const key = relative + ":" + avatar;
        if (copied.has(key)) return copied.get(key)!;
        const base = avatar
          ? path.posix.basename(relative)
          : relative.startsWith("assets/")
            ? unwrappedAssetPath(relative)
            : "assets/" + relative;
        const bytes = await this.readAsset(
          agent.id,
          relative,
          context.signal,
          (size) => countBytes(size, relative)
        );
        let output = base;
        const ext = path.posix.extname(base);
        for (
          let n = 2;
          usedEntries.has(
            (assetPrefix + output).normalize("NFC").toLowerCase()
          );
          n++
        )
          output = base.slice(0, base.length - ext.length) + "_" + n + ext;
        add(assetPrefix + output, bytes);
        copied.set(key, output);
        return output;
      };
      const prefixes = ["agent-manager", "llm-chat"].map(
        (tool) => `appdata://${tool}/agents/${agent.id}/`
      );
      const history: string[] = [];
      for (const ref of agentResourceReferences(data)) {
        const isHistory = ref.slot.startsWith("avatarHistory.");
        const prefix = prefixes.find((base) => ref.value.startsWith(base));
        let value = prefix ? ref.value.slice(prefix.length) : ref.value;
        if (isHistory && value.startsWith("appdata://")) continue;
        const externalIcon =
          ref.avatar &&
          !prefix &&
          (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/|\\\\)/.test(value) ||
            !/[/.]/.test(value));
        if (includeFiles && !externalIcon) {
          try {
            value = await copy(value, ref.avatar);
          } catch (error) {
            if (
              isHistory &&
              error instanceof ToolRuntimeError &&
              error.code === "AGENT_EXPORT_ASSET_MISSING"
            )
              continue;
            throw error;
          }
        } else if (!includeFiles && !externalIcon)
          value = unwrappedAssetPath(value);
        if (isHistory) history.push(value);
        else ref.set(value);
      }
      if (data.avatarHistory) data.avatarHistory = [...new Set(history)];
      if (wbIds.length && agent.worldbookIds?.length) {
        const bundled = [];
        for (const id of new Set(agent.worldbookIds)) {
          const content = books.get(id)!;
          const base = {
            id: bookKeys.get(id)!,
            name: content.metadata?.name ?? "Worldbook",
          };
          if (command.embedWorldbooks) bundled.push({ ...base, content });
          else {
            const fileName = wbNames.get(id)!;
            const output =
              (command.separateFolders ? name + "/" : "") + fileName;
            if (!entries.has(output)) add(output, encode(content));
            bundled.push({ ...base, fileName });
          }
        }
        Object.assign(data, { bundledWorldbooks: bundled });
      }
      const bundle = command.legacyMessageContent
        ? createLegacyAgentPackage(data)
        : createAgentPackage(data);
      const configPath =
        (command.separateFolders ? name + "/" : "") + name + ".agent." + format;
      add(configPath, encode(bundle));
      if (multiFile) {
        const target = path.join(directory, ...configPath.split("/"));
        await guard([target]);
        const current = await stat(target);
        if (current && !current.isFile())
          fail("导出配置目标需为普通文件：" + target);
        expected.set(target, current ? version(current) : null);
      }
      context.reportProgress(
        "正在整理智能体导出",
        (++index / snapshots.length) * 0.6
      );
    }
    if (type === "folder") {
      await publishGeneratedDirectory(
        destination,
        entries,
        guard,
        context.signal
      );
      outputs.push(destination);
    } else if (multiFile) {
      try {
        for (const [relative, content] of entries) {
          const target = path.join(directory, ...relative.split("/"));
          await publishGeneratedFile(
            target,
            content,
            expected.get(target)!,
            guard,
            context.signal
          );
          outputs.push(target);
          context.reportProgress(
            "正在保存智能体配置",
            0.6 + (outputs.length / entries.size) * 0.4,
            { paths: [...outputs] }
          );
        }
      } catch (error) {
        if (outputs.length)
          throw new ToolRecoveryError(
            error instanceof ToolRecoveryError
              ? error.code
              : "AGENT_EXPORT_PARTIAL",
            "已保存部分配置，请查看完成路径后继续处理。" +
              (error instanceof Error ? error.message : String(error)),
            {
              paths: outputs,
              reason: error instanceof Error ? error.message : String(error),
              ...(error instanceof ToolRuntimeError
                ? {
                    causeCode: error.code,
                    ...(error.details ? { causeDetails: error.details } : {}),
                  }
                : {}),
            }
          );
        throw error;
      }
    } else {
      let bytes: Uint8Array | AsyncIterable<Uint8Array>;
      if (type === "file") bytes = [...entries.values()][0];
      else {
        const zip = new JSZip();
        for (const [name, content] of entries) zip.file(name, content);
        context.signal.throwIfAborted();
        let lastPercent = -1;
        const compression = {
          compression: "DEFLATE",
          compressionOptions: { level: 6 },
        } as const;
        const progress: JSZip.OnUpdateCallback = ({ percent }) => {
          if (Math.floor(percent) === lastPercent) return;
          lastPercent = Math.floor(percent);
          context.reportProgress(
            "正在打包智能体",
            0.6 + (percent / 100) * 0.25
          );
        };
        if (type === "zip") {
          // JSZip's legacy readable needs wrapping for the publisher's async iterator.
          bytes = new Readable().wrap(
            zip.generateNodeStream(
              { ...compression, streamFiles: true },
              progress
            )
          );
        } else {
          const archive = await zip.generateAsync(
            { ...compression, type: "uint8array" },
            (update) => {
              context.signal.throwIfAborted();
              progress(update);
            }
          );
          const preview = command.preview!;
          let image: Uint8Array;
          if (preview.kind === "bytes") {
            image = Buffer.from(preview.data, "base64");
            checkPreviewSize(image.byteLength);
          } else {
            const agent = snapshots.find((a) => a.id === preview.agentId)!;
            let icon = agent.icon ?? "";
            for (const prefix of [
              "appdata://agent-manager/agents/" + agent.id + "/",
              "appdata://llm-chat/agents/" + agent.id + "/",
            ])
              if (icon.startsWith(prefix)) icon = icon.slice(prefix.length);
            image = await this.readAsset(
              agent.id,
              icon,
              context.signal,
              checkPreviewSize
            );
          }
          if (!isPng(image)) {
            const buffer = new ArrayBuffer(image.byteLength);
            new Uint8Array(buffer).set(image);
            image = new Uint8Array(
              await this.images.encodeImage(buffer, "png", context.signal)
            );
            if (image.byteLength > MAX_FILE)
              fail("转换后的预览图过大，请缩小图片");
          }
          bytes = embedAgentBundle(image, archive);
        }
      }
      await guard([destination]);
      await publishGeneratedFile(
        destination,
        bytes,
        initialTarget ? version(initialTarget) : null,
        guard,
        context.signal
      );
      outputs.push(destination);
    }
    return { count: snapshots.length, paths: outputs };
  }
  tool(): ToolService {
    return {
      id: AGENT_EXPORT_TOOL,
      name: "智能体导出",
      initialize: () => {
        if (this.closing)
          this.images =
            this.suppliedImages ?? new NodeContextImages(this.runtimeRoot);
        this.closing = false;
      },
      methods: [
        {
          timeoutPolicy: "domain" as const,
          completionBound: true,
          summarizeRequest: () => null,
          metadata: {
            name: "export",
            displayName: "导出智能体",
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          invoke: async (value, context) => {
            const command = validateAgentExport(value);
            if (this.closing || this.active >= 2)
              throw new ToolRuntimeError(
                "AGENT_EXPORT_BUSY",
                "正在导出的任务较多，请稍后重试"
              );
            this.active++;
            try {
              const result = await this.run(command, context);
              return { count: result.count, paths: result.paths };
            } finally {
              this.active--;
            }
          },
        },
      ],
      dispose: async () => {
        this.closing = true;
        await this.images.shutdown();
      },
    };
  }
}
