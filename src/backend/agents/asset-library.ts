// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import {
  buildAgentAssetRef,
  canReadAgentAsset,
  effectiveAssetGroup,
  loadAssetLibraries,
} from "../../shared/agents/asset-refs";
import type { AgentAsset, ChatAgent } from "../../shared/agents/types";
import { AGENT_ASSET_TOOL } from "../../shared/runtime/agent-assets";
import type {
  JsonValue,
  ToolArguments,
  ToolParameter,
} from "../../shared/runtime/tools";
import { assertChatMedia } from "../file-operator/inspect-media";
import type { MediaAgentPorts } from "../media-generation/tool";
import { admitAgentSnapshot, assertAgentBinding } from "../tools/agent-policy";
import {
  ToolRecoveryError,
  ToolRuntimeError,
  type ToolCallContext,
  type ToolService,
} from "../tools/types";
import {
  appendAgentAssets,
  copyAgentAssets,
  readAssetImage,
} from "./asset-write";
import type { AgentPrivateAssets } from "./private-assets";
import { AgentRepositoryError, type AgentRepository } from "./repository";

interface Ports {
  agents: AgentRepository;
  assets: AgentPrivateAssets;
  readImage?: MediaAgentPorts["readReferenceImage"];
}

function invalid(message: string): never {
  throw new ToolRuntimeError("INVALID_ARGUMENTS", message);
}
function text(value: JsonValue | undefined, field: string) {
  if (typeof value !== "string" || !value.trim()) invalid(`请提供 ${field}`);
  return value.trim();
}
function caller(context: ToolCallContext) {
  if (!context.agent)
    throw new ToolRuntimeError("AGENT_REQUIRED", "请从当前角色发起素材操作");
  return context.agent.id;
}
async function load(ports: Ports, id: string) {
  const agent = await ports.agents.get(id);
  if (!agent)
    throw new ToolRuntimeError("AGENT_NOT_FOUND", "角色已删除，请重新选择角色");
  return agent;
}
function collectionGroup(agent: ChatAgent) {
  const config = agent.assetCollection;
  return config?.enabled === true &&
    agent.assetGroups?.some((g) => g.id === config.group)
    ? config.group
    : undefined;
}

function libraryIdentity(agent: ChatAgent, namespace = "self") {
  return {
    namespace,
    name: agent.displayName || agent.name,
    shortId: agent.shortId ?? null,
  };
}

async function usage(
  storage: AgentPrivateAssets,
  agent: ChatAgent,
  group: string,
  signal: AbortSignal
) {
  let usedCount = 0,
    usedBytes = 0;
  for (const asset of agent.assets ?? []) {
    if (effectiveAssetGroup(asset, agent) !== group) continue;
    usedCount++;
    usedBytes +=
      Number.isSafeInteger(asset.size) && asset.size! >= 0
        ? asset.size!
        : ((await storage.inspectContent(agent.id, asset, signal))?.size ?? 0);
  }
  const { maxCount, maxBytes } = agent.assetCollection!;
  return {
    usedCount,
    usedBytes,
    ...(maxCount !== undefined
      ? { maxCount, remainingCount: Math.max(0, maxCount - usedCount) }
      : {}),
    ...(maxBytes !== undefined
      ? { maxBytes, remainingBytes: Math.max(0, maxBytes - usedBytes) }
      : {}),
  };
}

async function queryAssets(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext
) {
  const namespace =
    args.library === undefined ? "self" : text(args.library, "library");
  const group =
    args.group === undefined ? undefined : text(args.group, "group");
  const name =
    args.name === undefined ? "" : text(args.name, "name").toLowerCase();
  const description =
    args.description === undefined
      ? ""
      : text(args.description, "description").toLowerCase();
  const { offset = 0, limit = 20 } = args;
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    invalid("offset 需为非负整数，limit 需为 1 至 100 的整数");
  const viewer = await load(ports, caller(context));
  const libraries = (
    await loadAssetLibraries(viewer, (id) => ports.agents.get(id))
  ).filter((owner) => owner.shortId);
  context.signal.throwIfAborted();
  const ownLibrary = namespace === "self" || namespace === viewer.shortId;
  const candidates = ownLibrary
    ? [viewer]
    : libraries.filter((owner) => owner.shortId === namespace);
  if (candidates.length !== 1)
    throw new ToolRuntimeError(
      "ASSET_LIBRARY_UNAVAILABLE",
      "素材库不可用，请查询 self 获取可读素材库的短码"
    );
  const [agent] = candidates;
  const collection = collectionGroup(agent);
  const groups = new Set(ownLibrary ? agent.assetGroups?.map((g) => g.id) : []);
  const matches = (agent.assets ?? []).filter((asset) => {
    if (!canReadAgentAsset(viewer, agent, asset)) return false;
    const current = effectiveAssetGroup(asset, agent);
    groups.add(current);
    if (group ? current !== group : current === collection) return false;
    return (
      asset.id.toLowerCase().includes(name) &&
      (asset.description ?? "").toLowerCase().includes(description)
    );
  });
  const items = matches.slice(offset, offset + limit).map((asset) => ({
    ref: buildAgentAssetRef(asset, agent, namespace),
    group: effectiveAssetGroup(asset, agent),
    name: asset.id,
    type: asset.type,
    description: asset.description ?? "",
  }));
  return {
    library: libraryIdentity(agent, namespace),
    ...(ownLibrary && !group
      ? {
          libraries: libraries.map((owner) =>
            libraryIdentity(owner, owner.shortId)
          ),
        }
      : {}),
    ...(group
      ? {}
      : {
          groups: [...groups],
          ...(collection && groups.has(collection)
            ? { collectionGroup: collection }
            : {}),
        }),
    ...(ownLibrary && group && group === collection
      ? { usage: await usage(ports.assets, agent, group, context.signal) }
      : {}),
    items,
    total: matches.length,
    next_offset:
      offset + items.length < matches.length ? offset + items.length : null,
  };
}

function checkTarget(agent: ChatAgent, group: string, manual: boolean) {
  if (!manual) {
    assertAgentBinding(
      admitAgentSnapshot(agent).policy,
      AGENT_ASSET_TOOL,
      "collect_asset"
    );
    if (collectionGroup(agent) !== group)
      throw new ToolRuntimeError(
        "ASSET_COLLECTION_DENIED",
        "请让用户启用自主收藏并确认可写分组"
      );
  } else if (
    group !== "default" &&
    !agent.assetGroups?.some((g) => g.id === group)
  ) {
    invalid("分组已删除，请重新选择分组");
  }
}

/** Return an existing reference before checking the requested handle or quota. */
async function checkAddition(
  storage: AgentPrivateAssets,
  agent: ChatAgent,
  entry: AgentAsset,
  signal: AbortSignal
) {
  const names = new Set<string>();
  for (const asset of agent.assets ?? []) {
    names.add(asset.id);
    if (
      asset.type !== "image" ||
      (asset.size !== undefined && asset.size !== entry.size) ||
      (asset.sha256 && asset.sha256 !== entry.sha256)
    )
      continue;
    const content = await storage.inspectContent(
      agent.id,
      asset,
      signal,
      entry.size
    );
    if (content?.size === entry.size && content?.sha256 === entry.sha256)
      return buildAgentAssetRef(asset, agent);
  }
  if (names.has(entry.id)) {
    let suffix = 2,
      suggestion: string;
    do {
      const tail = `_${suffix++}`;
      suggestion =
        Array.from(entry.id)
          .slice(0, 128 - tail.length)
          .join("") + tail;
    } while (names.has(suggestion));
    throw new ToolRuntimeError(
      "ASSET_NAME_CONFLICT",
      `角色已有同名素材，请改用「${suggestion}」`,
      { suggestedName: suggestion }
    );
  }
  if (entry.group && entry.group === collectionGroup(agent)) {
    const { remainingCount, remainingBytes } = await usage(
      storage,
      agent,
      entry.group,
      signal
    );
    if (remainingCount === 0)
      throw new ToolRuntimeError(
        "ASSET_COUNT_LIMIT",
        "收藏组条数已满，请让用户整理分组或提高条数上限"
      );
    if (remainingBytes !== undefined && remainingBytes < entry.size!)
      throw new ToolRuntimeError(
        "ASSET_BYTES_LIMIT",
        `收藏组剩余 ${remainingBytes} 字节，图片需要 ${entry.size} 字节，请让用户整理分组或提高容量上限`
      );
  }
}

async function collect(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext,
  manual: boolean
) {
  const agentId = manual ? text(args.agentId, "agentId") : caller(context);
  const sourceId = manual
    ? text(args.assetId, "assetId")
    : text(args.asset_id, "asset_id");
  const group = text(args.group, "group"),
    name = text(args.name, "name");
  if (Array.from(name).length > 128 || /[\x00-\x1f\x7f]/.test(name))
    invalid("名称限 128 个字符，请使用单行文字");
  if (args.description !== undefined && typeof args.description !== "string")
    invalid("description 需要字符串");
  if (!manual) {
    if (
      Object.keys(args).some(
        (key) => !["asset_id", "group", "name", "description"].includes(key)
      )
    )
      invalid("自主收藏只接受 asset_id、group、name 和 description");
    assertChatMedia([sourceId], context);
    if (!context.collectibleMediaAssetIds?.includes(sourceId))
      throw new ToolRuntimeError(
        "ASSET_NOT_COLLECTIBLE",
        "请选择自己在当前对话生成的图片，其他图片可由用户手动收藏"
      );
  }
  let agent = await load(ports, agentId);
  checkTarget(agent, group, manual);
  const { bytes, mimeType, ext } = await readAssetImage(
    ports.readImage,
    sourceId,
    context.signal
  );
  const filename = `${randomUUID()}.${ext}`;
  const entry: AgentAsset = {
    id: name,
    group,
    filename,
    path: filename,
    type: "image",
    mimeType,
    size: bytes.length,
    ...(args.description ? { description: args.description } : {}),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    collectedAt: Date.now(),
    collectionSource: manual ? "manual" : "generated",
  };
  let copied: Awaited<ReturnType<typeof copyAgentAssets>> | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      const existing = await checkAddition(
        ports.assets,
        agent,
        entry,
        context.signal
      );
      if (existing)
        return {
          status: "existing",
          ref: existing,
          library: libraryIdentity(agent),
        };
      copied ??= await copyAgentAssets(
        ports.assets,
        agentId,
        [entry],
        bytes,
        context
      );
      context.signal.throwIfAborted();
      try {
        await ports.agents.save({
          agent: appendAgentAssets(agent, copied),
          operationId: `asset-collect-${context.taskId}`,
          expectedRevision: agent.repositoryRevision!,
        });
        return {
          status: "created",
          ref: buildAgentAssetRef(entry, agent),
          library: libraryIdentity(agent),
        };
      } catch (error) {
        if (
          attempt ||
          !(error instanceof AgentRepositoryError) ||
          error.code !== "AGENT_REVISION_CONFLICT"
        )
          throw error;
        agent = await load(ports, agentId);
        checkTarget(agent, group, manual);
      }
    }
  } catch (error) {
    if (!copied) throw error;
    const message =
      error instanceof ToolRuntimeError
        ? error.message
        : "角色保存失败，请刷新角色后重试";
    if (!manual)
      throw new ToolRuntimeError(
        error instanceof ToolRuntimeError
          ? error.code
          : "ASSET_COLLECTION_FAILED",
        `收藏未完成：${message}`
      );
    throw new ToolRecoveryError(
      "AGENT_ASSET_SAVED",
      `素材文件已保存，收藏未完成：${message}`,
      {
        directory: copied.directory,
        asset: JSON.parse(JSON.stringify(copied.assets[0])),
        reason: error instanceof Error ? error.message : String(error),
      }
    );
  }
}

const field = (
  name: string,
  description: string,
  required = false,
  type = "string"
): ToolParameter => ({ name, description, required, type });
export function createAgentAssetTool(ports: Ports): ToolService {
  const service = ports.assets.tool();
  return {
    ...service,
    methods: [
      ...service.methods,
      {
        kind: "query",
        metadata: {
          name: "query_assets",
          displayName: "查询角色素材",
          agentCallable: true,
          description:
            "查询当前角色或已授权的素材库。默认查询 self，回执中的 libraries 列出可查询的外库短码。直接使用结果中的 ref。省略 group 时收藏组只列组名，指定当前角色的收藏组可查看额度。next_offset 非空时传给 offset 继续查询。",
          parameters: [
            field("library", "默认 self，也可填写角色素材库短码"),
            field("group", "分组 ID，未分组用 default"),
            field("name", "名称包含的文字"),
            field("description", "描述包含的文字"),
            field("offset", "起始位置，默认 0", false, "number"),
            field("limit", "每页 1–100 条，默认 20", false, "number"),
          ],
          returnType: "object",
        },
        summarizeRequest: () => null,
        invoke: (args, context) => queryAssets(ports, args, context),
      },
      {
        completionBound: true,
        metadata: {
          name: "collect_asset",
          displayName: "收藏自己生成的图片",
          agentCallable: true,
          description:
            "将当前对话中自己生成的一张图片追加到获准的收藏组。相同内容返回已有 ref，同名异图请改名。",
          parameters: [
            field("asset_id", "当前对话生成结果的图片资产 ID", true),
            field("group", "已授权的分组 ID", true),
            field("name", "素材名称，角色内唯一", true),
            field("description", "内容或适用场景"),
          ],
          returnType: "object",
        },
        summarizeRequest: () => null,
        async invoke(args, context) {
          try {
            return await collect(ports, args, context, false);
          } catch (error) {
            context.signal.throwIfAborted();
            if (
              error instanceof ToolRuntimeError &&
              !(error instanceof ToolRecoveryError)
            )
              throw error;
            throw new ToolRuntimeError(
              "ASSET_COLLECTION_FAILED",
              "收藏未完成，请让用户检查角色素材后重试"
            );
          }
        },
      },
      {
        completionBound: true,
        metadata: {
          name: "collect",
          displayName: "收进角色库",
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        summarizeRequest: () => null,
        invoke: (args, context) => collect(ports, args, context, true),
      },
    ],
  };
}
