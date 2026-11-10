// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  applicationPath,
  relativeApplicationPath,
} from "../../background-runtime/host/application-files";
import {
  agentResourceReferences,
  applyAgentResourceChanges,
} from "../../shared/agents/resource-references";
import { isAgentId } from "../../shared/agents/identity";
import {
  AGENT_ASSET_MAX_BYTES,
  type AgentAssetRestoreFile,
} from "../../shared/runtime/agent-assets";
import {
  AGENT_PRESET_ASSET_TOOL,
  type AgentPresetAssetResult,
} from "../../shared/runtime/agent-preset-assets";
import type { JsonValue } from "../../shared/runtime/tools";
import type { AgentRepository } from "./repository";
import type { AgentPrivateAssets } from "./private-assets";
import { FileOperationLanes } from "../file-operator/lanes";
import {
  assertArguments,
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolCallContext,
  type ToolService,
} from "../tools/types";
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
function invalid(message: string): never {
  throw new ToolRuntimeError("AGENT_PRESET_ASSET_INVALID", message);
}
/** Legacy icon and asset URLs follow their original distinct translations. Paths stay relative to the host-selected bundle. */
function resourcePath(value: string, avatar: boolean): string | undefined {
  if (value.startsWith("/agent-icons/")) {
    const legacy = value.slice("/agent-icons/".length);
    const match = avatar
      ? /^(.+)\.(?:jpg|png|webp|gif)$/i.exec(legacy)
      : /^(.+)\.([^.]+)$/.exec(legacy);
    if (!match) invalid("旧版预设资源路径无效，请重新选择预设");
    value =
      "/agent-presets/" + match[1] + "/" + (avatar ? "icon.jpg" : match[2]);
  }
  if (!value.startsWith("/agent-presets/")) return;
  try {
    const relative = relativeApplicationPath(
      decodeURIComponent(value.slice("/agent-presets/".length))
    );
    if (!relative.includes("/")) invalid("预设资源缺少所属目录");
    return relative;
  } catch {
    invalid("预设资源路径无效，请重新选择预设");
  }
}
/** Read a bounded snapshot without trusting file extensions, links or a changing pathname. */
async function readResource(
  root: string,
  relative: string,
  remaining: number,
  signal: AbortSignal
) {
  const target = await applicationPath(root, relative);
  const stamp = (s: import("node:fs").BigIntStats) =>
    [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode].join(":");
  const entry = await fs.lstat(target, { bigint: true });
  if (!entry.isFile() || entry.isSymbolicLink())
    invalid("预设资源包含链接或特殊文件，请检查应用资源");
  const handle = await fs.open(target, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (stamp(entry) !== stamp(before))
      invalid("预设资源正在变化，请重新加载后重试");
    if (before.size > BigInt(remaining))
      invalid("预设资源总量需在 256 MiB 以内");
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const read = await handle.read(
        bytes,
        offset,
        Math.min(bytes.length - offset, 1024 * 1024),
        offset
      );
      if (!read.bytesRead) invalid("预设资源正在变化，请重新加载后重试");
      offset += read.bytesRead;
    }
    const extra = await handle.read(Buffer.alloc(1), 0, 1, offset);
    await applicationPath(root, relative);
    const current = await fs.lstat(target, { bigint: true });
    if (
      extra.bytesRead ||
      current.isSymbolicLink() ||
      stamp(current) !== stamp(before) ||
      stamp(await handle.stat({ bigint: true })) !== stamp(before)
    )
      invalid("预设资源正在变化，请重新加载后重试");
    signal.throwIfAborted();
    return bytes;
  } finally {
    await handle.close();
  }
}
/** Saved configuration and bundled bytes are resolved here; a page cannot supply a resource root or save a partial result. */
export class AgentPresetAssets {
  private lanes = new FileOperationLanes();
  private closing = false;
  private active = 0;
  constructor(
    private root: string,
    private agents: AgentRepository,
    private assets: AgentPrivateAssets,
    private resourceRoot?: string
  ) {}
  private async execute(
    value: unknown,
    context: ToolCallContext
  ): Promise<JsonValue> {
    assertArguments(value);
    if (
      Object.keys(value).some((k) => !["id", "expectedRevision"].includes(k)) ||
      !isAgentId(value.id) ||
      !Number.isSafeInteger(value.expectedRevision) ||
      (value.expectedRevision as number) < 1
    )
      invalid("请选择当前保存版本的智能体");
    if (this.closing)
      throw new ToolRuntimeError(
        "AGENT_PRESET_ASSET_UNAVAILABLE",
        "预设资源服务正在退出"
      );
    const id = value.id;
    return this.lanes.run(
      [await applicationPath(this.root, "agent-manager/agents/" + id)],
      context.signal,
      async () => {
        if (this.active >= 2)
          throw new ToolRuntimeError(
            "AGENT_PRESET_ASSET_BUSY",
            "正在导入其他预设资源，请稍后重试"
          );
        this.active++;
        let directory: string | null = null;
        let saved: AgentPresetAssetResult | undefined;
        try {
          const current = await this.agents.get(id);
          if (!current || current.repositoryRevision !== value.expectedRevision)
            throw new ToolRuntimeError(
              "AGENT_REVISION_CONFLICT",
              "智能体已更新，请重新加载后导入预设资源"
            );
          if (Buffer.byteLength(JSON.stringify(current)) > 8 * 1024 * 1024)
            invalid("智能体配置需在 8 MiB 以内");
          const config = plain(current),
            originals = new Map<string, string>(),
            resources = new Set<string>();
          for (const ref of agentResourceReferences(config)) {
            const relative = resourcePath(ref.value, ref.avatar);
            if (!relative) continue;
            originals.set(ref.slot, ref.value);
            resources.add(relative);
            ref.set(relative);
          }
          if (!resources.size)
            return {
              id,
              revision: current.repositoryRevision!,
              directory: null,
              resources: 0,
            };
          if (!this.resourceRoot)
            throw new ToolRuntimeError(
              "AGENT_PRESET_ASSET_UNAVAILABLE",
              "内置预设资源尚未就绪，请重新启动应用"
            );
          if (resources.size > 4096) invalid("预设资源较多，请精简后重试");
          const files: AgentAssetRestoreFile[] = [],
            chunks: Buffer[] = [];
          let total = 0;
          for (const relative of resources) {
            context.signal.throwIfAborted();
            const bytes = await readResource(
              this.resourceRoot,
              relative,
              AGENT_ASSET_MAX_BYTES - total,
              context.signal
            ).catch((error) => {
              if (context.signal.aborted || error instanceof ToolRuntimeError)
                throw error;
              throw new ToolRuntimeError(
                "AGENT_PRESET_ASSET_READ_FAILED",
                "预设资源无法读取：" + relative + "，请检查应用资源后重试"
              );
            });
            files.push({ path: relative, offset: total, size: bytes.length });
            chunks.push(bytes);
            total += bytes.length;
          }
          const restored = await this.assets.restoreBytes(
            id,
            config,
            files,
            Buffer.concat(chunks, total),
            context
          );
          directory = restored.directory;
          // Use only the selected preset slots, even when a local relative reference happens to match a bundle member.
          const changes = restored.changes
            .filter((change) => originals.has(change.slot))
            .map((change) => ({
              ...change,
              expected: originals.get(change.slot)!,
            }));
          const agent = applyAgentResourceChanges(current, changes);
          context.signal.throwIfAborted();
          const receipt = await this.agents.save({
            operationId: randomUUID(),
            expectedRevision: current.repositoryRevision!,
            agent,
          });
          saved = {
            id,
            revision: receipt.revision,
            directory,
            resources: resources.size,
          };
          context.reportProgress("预设资源已导入", 1, { ...saved });
          context.signal.throwIfAborted();
          return { ...saved };
        } catch (error) {
          if (error instanceof ToolRecoveryError)
            throw new ToolRecoveryError(error.code, error.message, {
              id,
              ...(directory ? { directory } : {}),
              recovery: error.details ?? null,
            });
          if (directory)
            throw new ToolRecoveryError(
              "AGENT_PRESET_ASSET_RETAINED",
              saved
                ? "预设资源与配置已保存，请查看导入结果"
                : "预设资源目录已保留，请查看任务详情后重试",
              {
                id,
                directory,
                ...(saved ? { saved: { ...saved } } : {}),
                reason: error instanceof Error ? error.message : String(error),
              }
            );
          throw error;
        } finally {
          this.active--;
        }
      }
    );
  }
  tool(): ToolService {
    return {
      id: AGENT_PRESET_ASSET_TOOL,
      name: "预设资源本地化",
      initialize: () => {
        this.closing = false;
      },
      dispose: () => {
        this.closing = true;
      },
      methods: [
        {
          timeoutMs: null,
          completionBound: true,
          summarizeRequest: () => null,
          metadata: {
            name: "import",
            displayName: "导入预设资源",
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          invoke: (args, context) => this.execute(args, context),
        },
      ],
    };
  }
}
