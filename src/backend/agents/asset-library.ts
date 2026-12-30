// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import {
  AGENT_ASSET_PROTOCOL,
  buildLibraryAssetRef,
  parseLibraryAssetRef,
  isAssetReference,
  buildAgentAssetRef,
  canReadAgentAsset,
  effectiveAssetGroup,
  loadAssetLibraries,
  syncRelativePresetAssets,
} from "../../shared/agents/asset-refs";
import { assetGroupIdIssue } from "../../shared/agents/assetGroupId";
import type { AgentAsset, ChatAgent } from "../../shared/agents/types";
import {
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_TOOL,
} from "../../shared/runtime/agent-assets";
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
  type ToolMethod,
  type ToolService,
} from "../tools/types";
import {
  appendAgentAssets,
  copyAgentAssets,
  readAssetImage,
} from "./asset-write";
import type { AgentPrivateAssets } from "./private-assets";
import { AgentRepositoryError, type AgentRepository } from "./repository";

import {
  isImageLibrary,
  PUBLIC_LIBRARY,
  type AssetCatalog,
  type LibraryEdit as PictureEdit,
} from "../../shared/agents/library";
import type { ImageLibraries } from "./image-libraries";
const unified = (agent: ChatAgent) =>
  agent.toolCallConfig?.toolSettings?.[AGENT_ASSET_TOOL]?.allLibraries === true;
function refFor(viewer: ChatAgent, owner: AssetCatalog, asset: AgentAsset) {
  return unified(viewer)
    ? buildLibraryAssetRef(
        asset,
        owner,
        owner.id === viewer.id ? "self" : owner.shortId
      )
    : buildAgentAssetRef(asset, owner);
}
async function writeOwner(ports: Ports, viewer: ChatAgent, code?: JsonValue) {
  if (code === undefined || code === "self" || code === viewer.shortId)
    return viewer;
  if (!unified(viewer)) invalid("请在素材工具设置中确认跨库操作范围");
  const id = await ports.libraries.find(text(code, "library"));
  const owner = await ports.libraries.get(id);
  if (!owner) invalid("目标库已删除");
  return owner;
}
interface Ports {
  libraries: ImageLibraries;
  agents: AgentRepository;
  assets: AgentPrivateAssets;
  readImage?: MediaAgentPorts["readReferenceImage"];
  readWorkspaceJson(source: string, context: ToolCallContext): Promise<unknown>;
  readWorkspaceImage?(
    source: string,
    context: ToolCallContext
  ): Promise<{ bytes: Buffer; mimeType: string; ext: string }>;
}

function invalid(message: string): never {
  throw new ToolRuntimeError("INVALID_ARGUMENTS", message);
}
function text(value: JsonValue | undefined, field: string) {
  if (typeof value !== "string" || !value.trim()) invalid(`请提供 ${field}`);
  return value.trim();
}
function itemError(index: number, error: unknown): never {
  if (
    error instanceof ToolRuntimeError &&
    !(error instanceof ToolRecoveryError)
  )
    throw new ToolRuntimeError(
      error.code,
      `第 ${index + 1} 项：${error.message}`,
      error.details
    );
  throw error;
}

function batchUpdateError(
  rows: readonly unknown[],
  index: number,
  error: unknown,
  fallback = "修改失败，请检查素材后重试"
): never {
  const failure =
    error instanceof ToolRuntimeError
      ? error
      : new ToolRuntimeError("ASSET_EDIT_FAILED", fallback);
  const items = rows.map((row, i): ToolArguments => {
    const item: ToolArguments = { index: i + 1, status: "skipped" };
    if (
      row &&
      typeof row === "object" &&
      "ref" in row &&
      typeof row.ref === "string"
    )
      item.ref = row.ref;
    if (i === index) {
      item.status = "failed";
      item.code = failure.code;
      item.message = failure.message;
    }
    return item;
  });
  throw new ToolRuntimeError(
    failure.code,
    `第 ${index + 1} 项：${failure.message}`,
    {
      items,
      ...(failure.details === undefined ? {} : { cause: failure.details }),
    }
  );
}

async function batchItems(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext,
  action: "collect" | "update"
): Promise<ToolArguments[] | undefined> {
  if (args.items === undefined && args.sourceFile === undefined) return;
  if (args.items !== undefined && args.sourceFile !== undefined)
    invalid("items 和 sourceFile 请二选一");
  const allowed = ["items", "sourceFile", "allLibraries", "library"];
  if (Object.keys(args).some((key) => !allowed.includes(key)))
    invalid("批量提交时，请把单条参数放在各自的清单项中");
  let rows: unknown = args.items;
  if (args.sourceFile !== undefined) {
    const json = await ports.readWorkspaceJson(
      text(args.sourceFile, "sourceFile"),
      context
    );
    rows =
      json && typeof json === "object" && "items" in json ? json.items : json;
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 256)
    invalid('请提供 1 至 256 项的数组，JSON 文件也可以用 { "items": [...] }');
  const fields =
    action === "update"
      ? ["ref", "name", "description", "group", "source"]
      : ["source", "asset_id", "name", "description", "group"];
  return rows.map((row, i) => {
    try {
      if (!row || typeof row !== "object" || Array.isArray(row))
        invalid("请传入对象");
      const extra = Object.keys(row).find((key) => !fields.includes(key));
      if (extra !== undefined)
        invalid(`无效字段 ${extra}，请只传 ${fields.join("、")}`);
      if (action === "update") text(row.ref, "完整 ref");
      return row;
    } catch (error) {
      if (action === "update") batchUpdateError(rows, i, error);
      itemError(i, error);
    }
  });
}

function assetName(value: JsonValue) {
  const name = text(value, "name");
  if (Array.from(name).length > 128 || /[\x00-\x1f\x7f]/.test(name))
    invalid("名称限 128 个字符，请使用单行文字");
  return name;
}
function groupIcon(value: JsonValue) {
  const icon = text(value, "icon");
  if (/[/:\\]/.test(icon)) invalid("分组图标请使用 emoji");
  return icon;
}
function description(value: JsonValue) {
  if (typeof value !== "string") invalid("description 需要字符串");
  return value;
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
function libraryIdentity(
  agent: Pick<ChatAgent, "name" | "displayName" | "shortId">,
  namespace = "self"
) {
  return {
    namespace,
    name: agent.displayName || agent.name,
    shortId: agent.shortId ?? null,
  };
}

function ownGroupId(agent: AssetCatalog, group: string) {
  return group.startsWith("self/") &&
    !agent.assetGroups?.some((g) => g.id === group)
    ? text(group.slice("self/".length), "group")
    : group;
}

async function queryAssets(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext
): Promise<JsonValue> {
  const namespace =
    args.library === undefined ? "self" : text(args.library, "library");
  let group = args.group === undefined ? undefined : text(args.group, "group");
  const name =
    args.name === undefined ? "" : text(args.name, "name").toLowerCase();
  if (
    args.names !== undefined &&
    (!Array.isArray(args.names) || !args.names.length)
  )
    invalid("names 请传入至少一个完整素材名");
  const names = Array.isArray(args.names)
    ? new Set(args.names.map((value) => text(value, "names")))
    : undefined;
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
  const expanded = unified(viewer);
  const all = expanded
    ? (await ports.libraries.identities()).filter((i) => i.id !== viewer.id)
    : [];
  const userId = expanded
    ? await ports.libraries.resolveUser(
        context.effectiveUserProfileId === undefined
          ? viewer.userProfileId
          : context.effectiveUserProfileId
      )
    : null;
  const libraries = expanded
    ? []
    : (await loadAssetLibraries(viewer, (id) => ports.agents.get(id))).filter(
        (owner) => owner.shortId
      );
  const user = all.find((a) => a.id === userId),
    publicOwner = all.find((a) => a.id === PUBLIC_LIBRARY);
  context.signal.throwIfAborted();
  const ownLibrary = namespace === "self" || namespace === viewer.shortId;
  const candidates = ownLibrary
    ? [viewer]
    : expanded
      ? [await writeOwner(ports, viewer, namespace)]
      : libraries.filter((owner) => owner.shortId === namespace);
  if (candidates.length !== 1)
    throw new ToolRuntimeError(
      "ASSET_LIBRARY_UNAVAILABLE",
      "素材库不可用，请查询 self 获取可读素材库的短码"
    );
  const [agent] = candidates;
  if (ownLibrary && group) group = ownGroupId(agent, group);
  const groups = new Set(
    ownLibrary || expanded ? agent.assetGroups?.map((g) => g.id) : []
  );
  if (ownLibrary || expanded) groups.add("default");
  const matches = (agent.assets ?? []).filter((asset) => {
    if (!expanded && !canReadAgentAsset(viewer, agent, asset)) return false;
    const current = effectiveAssetGroup(asset, agent);
    groups.add(current);
    if (group && current !== group) return false;
    return (
      (!names || names.has(asset.id)) &&
      asset.id.toLowerCase().includes(name) &&
      (asset.description ?? "").toLowerCase().includes(description)
    );
  });
  // 筛选落空时也列出自己的分组，便于从显示名找到正确的 ID。
  const showGroups = !group || (ownLibrary && !matches.length);
  const items = matches.slice(offset, offset + limit).map((asset) => ({
    ref: expanded
      ? buildLibraryAssetRef(asset, agent, namespace)
      : buildAgentAssetRef(asset, agent, namespace),
    group: effectiveAssetGroup(asset, agent),
    name: asset.id,
    type: asset.type,
    description: asset.description ?? "",
  }));
  return {
    library: libraryIdentity(agent, namespace),
    ...((ownLibrary || expanded) && showGroups
      ? {
          group_details: (agent.assetGroups ?? []).map(
            ({ id, displayName, description }) => ({
              id,
              name: displayName,
              ...(description ? { description } : {}),
            })
          ),
          ...(expanded
            ? {
                user_library: user ? libraryIdentity(user, user.shortId) : null,
                public_library: publicOwner
                  ? libraryIdentity(publicOwner, publicOwner.shortId)
                  : null,
              }
            : {}),
          libraries: (expanded ? all : libraries).map((owner) =>
            libraryIdentity(owner, owner.shortId)
          ),
        }
      : {}),
    ...(showGroups ? { groups: [...groups] } : {}),
    items,
    total: matches.length,
    next_offset:
      offset + items.length < matches.length ? offset + items.length : null,
  };
}

function checkCollection(
  agent: ChatAgent,
  group: string,
  manual: boolean,
  viewer: ChatAgent
) {
  if (!manual)
    assertAgentBinding(
      admitAgentSnapshot(viewer).policy,
      AGENT_ASSET_TOOL,
      "collect_asset"
    );
  checkGroup(agent, group, manual);
}
function checkGroup(agent: AssetCatalog, group: string, manual = false) {
  if (group !== "default" && !agent.assetGroups?.some((g) => g.id === group))
    invalid(
      manual
        ? "分组已删除，请重新选择分组"
        : "分组不存在，请用 query_assets 查看分组或用 create_asset_group 建组"
    );
}

// 并发编辑时，用最新角色重做一次追加；收图复用已复制的文件。
async function saveOrReloadLibrary(
  ports: Ports,
  agent: ChatAgent,
  operationId: string,
  attempt: number
) {
  try {
    await ports.agents.save({
      agent,
      operationId,
      expectedRevision: agent.repositoryRevision!,
    });
  } catch (error) {
    if (
      attempt ||
      !(error instanceof AgentRepositoryError) ||
      error.code !== "AGENT_REVISION_CONFLICT"
    )
      throw error;
    return load(ports, agent.id);
  }
}

async function createGroup(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext
) {
  const id = text(args.group, "group");
  const issue = assetGroupIdIssue(id);
  if (issue) invalid(issue);
  const displayName = args.name === undefined ? id : text(args.name, "name");
  const icon = args.icon === undefined ? undefined : groupIcon(args.icon);
  const details =
    args.description === undefined ? undefined : description(args.description);
  const group = {
    id,
    displayName,
    ...(icon ? { icon } : {}),
    ...(details ? { description: details } : {}),
  };
  const viewer = await load(ports, caller(context));
  let agent = await writeOwner(ports, viewer, args.library);
  if (isImageLibrary(agent.id))
    return (await ports.libraries.edit(
      agent.id,
      {
        action: "createGroup",
        group: id,
        name: displayName,
        icon,
        description: details,
      },
      viewer.displayName || viewer.name
    )) as unknown as JsonValue;
  for (let attempt = 0; ; attempt++) {
    context.signal.throwIfAborted();
    assertAgentBinding(
      admitAgentSnapshot(viewer).policy,
      AGENT_ASSET_TOOL,
      "create_asset_group"
    );
    const groups = agent.assetGroups ?? [];
    const existing = groups.find((g) => g.id === id);
    if (existing)
      return { status: "existing", group: id, name: existing.displayName };
    const latest = await saveOrReloadLibrary(
      ports,
      { ...agent, assetGroups: [...groups, group] },
      `asset-group-${context.taskId}`,
      attempt
    );
    if (!latest) return { status: "created", group: id, name: displayName };
    agent = latest;
  }
}

/** Return an existing reference before checking the requested handle. */
async function checkAddition(
  storage: AgentPrivateAssets,
  agent: ChatAgent,
  entry: AgentAsset,
  signal: AbortSignal,
  viewer: ChatAgent,
  planned: Iterable<AgentAsset> = []
) {
  const names = new Set<string>();
  for (const item of planned) names.add(item.id);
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
      return {
        ref: refFor(viewer, agent, asset),
        name: asset.id,
        group: effectiveAssetGroup(asset, agent),
      };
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
}

async function readWorkspaceImage(
  ports: Ports,
  source: string,
  context: ToolCallContext
) {
  if (!ports.readWorkspaceImage)
    throw new ToolRuntimeError(
      "RUNTIME_UNAVAILABLE",
      "当前环境无法读取工作区图片"
    );
  const image = await ports.readWorkspaceImage(source, context);
  context.signal.throwIfAborted();
  if (!image.bytes.length || image.bytes.length > AGENT_ASSET_MAX_BYTES)
    invalid("请选择有内容且在 256 MiB 以内的图片");
  return image;
}

function imageFields(
  { bytes, mimeType, ext }: { bytes: Buffer; mimeType: string; ext: string },
  collectionSource: AgentAsset["collectionSource"]
) {
  const filename = `${randomUUID()}.${ext}`;
  return {
    filename,
    path: filename,
    type: "image" as const,
    mimeType,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    collectedAt: Date.now(),
    collectionSource,
  };
}

async function collectionInput(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext,
  manual: boolean,
  viewer: ChatAgent,
  agent: ChatAgent
) {
  const sourceField = manual
    ? "assetId"
    : args.source === undefined && args.asset_id !== undefined
      ? "asset_id"
      : "source";
  const source = text(args[sourceField], sourceField);
  const requestedGroup =
    manual || args.group !== undefined ? text(args.group, "group") : "default";
  const name = assetName(args.name);
  const details =
    args.description === undefined ? undefined : description(args.description);
  const workspace = sourceField === "source" && source.startsWith("workspace:");
  if (!manual) {
    if (
      Object.keys(args).some(
        (key) =>
          ![
            "source",
            "asset_id",
            "group",
            "name",
            "description",
            "library",
            "allLibraries",
          ].includes(key)
      )
    )
      invalid("自主收藏只接受 source、asset_id、group、name 和 description");
    if (
      args.source !== undefined &&
      args.asset_id !== undefined &&
      (workspace || text(args.asset_id, "asset_id") !== source)
    )
      invalid(
        "请用 source 或 asset_id 指定同一张聊天图片，工作区图片请用 source"
      );
    if (!workspace) assertChatMedia([source], context);
  }
  const group = manual ? requestedGroup : ownGroupId(agent, requestedGroup);
  const needsGroup =
    group !== "default" && !agent.assetGroups?.some((g) => g.id === group);
  if (needsGroup && !manual && unified(viewer)) {
    const issue = assetGroupIdIssue(group);
    if (issue) invalid(issue);
    assertAgentBinding(
      admitAgentSnapshot(viewer).policy,
      AGENT_ASSET_TOOL,
      "create_asset_group"
    );
    (agent.assetGroups ??= []).push({ id: group, displayName: group });
  }
  checkCollection(agent, group, manual, viewer);
  const { bytes, mimeType, ext } = workspace
    ? await readWorkspaceImage(ports, source, context)
    : await readAssetImage(ports.readImage, source, context.signal);
  const entry: AgentAsset = {
    id: name,
    group,
    ...(details ? { description: details } : {}),
    ...imageFields(
      { bytes, mimeType, ext },
      manual ? "manual" : workspace ? "workspace" : "chat"
    ),
  };
  return { entry, bytes, needsGroup };
}

async function discardCopies(
  ports: Ports,
  id: string,
  assets: AgentAsset[],
  context: ToolCallContext
) {
  try {
    const discard = await ports.assets.prepareRecycle(id, assets, {
      ...context,
      signal: new AbortController().signal,
    });
    await discard(await load(ports, id));
  } catch {
    /* 保留原始保存错误 */
  }
}

async function collectBatch(
  ports: Ports,
  rows: ToolArguments[],
  context: ToolCallContext,
  viewer: ChatAgent,
  agent: ChatAgent
) {
  const pictures = isImageLibrary(agent.id);
  const pending: { entry: AgentAsset; bytes: Buffer }[] = [];
  const items = [];
  const planned = new Map<string, AgentAsset>();
  let total = 0;
  for (const [i, row] of rows.entries()) {
    context.signal.throwIfAborted();
    try {
      const { entry, bytes } = await collectionInput(
        ports,
        row,
        context,
        false,
        viewer,
        agent
      );
      total += bytes.length;
      if (total > AGENT_ASSET_MAX_BYTES)
        invalid("每批图片合计最多 256 MiB，请分批收藏");
      if (pictures) {
        pending.push({ entry, bytes });
        continue;
      }
      const same = planned.get(entry.sha256!);
      const existing = same
        ? {
            ref: refFor(viewer, agent, same),
            name: same.id,
            group: same.group!,
          }
        : await checkAddition(
            ports.assets,
            agent,
            entry,
            context.signal,
            viewer,
            planned.values()
          );
      if (existing) {
        items.push({ status: "existing", ...existing });
        continue;
      }
      pending.push({ entry, bytes });
      planned.set(entry.sha256!, entry);
      items.push({
        status: "created",
        ref: refFor(viewer, agent, entry),
        name: entry.id,
        group: entry.group!,
      });
    } catch (error) {
      itemError(i, error);
    }
  }
  if (pictures)
    return ports.libraries.collectImages(
      agent.id,
      pending,
      viewer.displayName || viewer.name,
      agent.repositoryRevision,
      context.signal
    );
  if (pending.length) {
    const copies = await copyAgentAssets(
      ports.assets,
      agent.id,
      pending.map((item) => item.entry),
      Buffer.concat(pending.map((item) => item.bytes)),
      context
    );
    try {
      context.signal.throwIfAborted();
      await ports.agents.save({
        agent: appendAgentAssets(agent, copies),
        operationId: `asset-collect-${context.taskId}`,
        expectedRevision: agent.repositoryRevision!,
      });
    } catch (error) {
      await discardCopies(ports, agent.id, copies.assets, context);
      if (
        error instanceof AgentRepositoryError &&
        error.code === "AGENT_REVISION_CONFLICT"
      )
        throw new ToolRuntimeError(
          error.code,
          "素材库已更新，请用 query_assets 重新确认后再收藏"
        );
      throw error;
    }
  }
  return { status: "collected", count: items.length, items };
}

async function collect(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext,
  manual: boolean
): Promise<JsonValue> {
  const viewer = manual
    ? await ports.libraries.get(text(args.agentId, "agentId"))
    : await load(ports, caller(context));
  if (!viewer) invalid("目标库已移除");
  let agent = await writeOwner(ports, viewer, args.library);
  const agentId = agent.id;
  const rows = manual
    ? undefined
    : await batchItems(ports, args, context, "collect");
  if (rows) return collectBatch(ports, rows, context, viewer, agent);
  const { entry, bytes, needsGroup } = await collectionInput(
    ports,
    args,
    context,
    manual,
    viewer,
    agent
  );
  const group = entry.group!;
  if (isImageLibrary(agentId)) {
    const result = await ports.libraries.edit(
      agentId,
      { action: "add", group, name: entry.id, description: entry.description },
      viewer.displayName || viewer.name,
      bytes,
      false,
      needsGroup
    );
    if (!("entry" in result) || !result.entry || !result.ref)
      invalid("图片收藏失败");
    return {
      status: result.status,
      ref: result.ref,
      library: libraryIdentity(agent, agent.shortId),
      name: result.entry!.id,
      group: result.entry!.group ?? "default",
    };
  }
  let copied: Awaited<ReturnType<typeof copyAgentAssets>> | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      const existing = await checkAddition(
        ports.assets,
        agent,
        entry,
        context.signal,
        viewer
      );
      if (existing) {
        if (copied) await discardCopies(ports, agentId, copied.assets, context);
        return {
          status: "existing",
          ...existing,
          library: libraryIdentity(
            agent,
            agent.id === viewer.id ? "self" : agent.shortId
          ),
        };
      }
      copied ??= await copyAgentAssets(
        ports.assets,
        agentId,
        [entry],
        bytes,
        context
      );
      context.signal.throwIfAborted();
      const latest = await saveOrReloadLibrary(
        ports,
        appendAgentAssets(agent, copied),
        `asset-collect-${context.taskId}`,
        attempt
      );
      if (!latest)
        return {
          status: "created",
          ref: refFor(viewer, agent, entry),
          name: entry.id,
          group,
          library: libraryIdentity(
            agent,
            agent.id === viewer.id ? "self" : agent.shortId
          ),
        };
      agent = latest;
      checkCollection(
        agent,
        group,
        manual,
        agent.id === viewer.id ? agent : viewer
      );
    }
  } catch (error) {
    if (!copied) throw error;
    const message =
      error instanceof ToolRuntimeError
        ? error.message
        : "角色保存失败，请刷新角色后重试";
    if (!manual) {
      await discardCopies(ports, agentId, copied.assets, context);
      throw new ToolRuntimeError(
        error instanceof ToolRuntimeError
          ? error.code
          : "ASSET_COLLECTION_FAILED",
        `收藏未完成：${message}`
      );
    }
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

// 写入只接受查询给出的完整地址，避免正文的近似匹配和去后缀规则选错条目。
function ownAssetLookup(agent: AssetCatalog) {
  const byRef = new Map<string, AgentAsset | null>();
  for (const asset of agent.assets ?? []) {
    for (const ref of new Set([
      buildAgentAssetRef(asset, agent),
      buildLibraryAssetRef(asset, agent),
      buildLibraryAssetRef(asset, agent, agent.shortId),
    ]))
      byRef.set(ref, byRef.has(ref) ? null : asset);
  }
  return (value: JsonValue) => {
    const ref = text(value, "ref");
    const prefix = `${AGENT_ASSET_PROTOCOL}${agent.shortId}/`;
    const key =
      agent.shortId && ref.startsWith(prefix)
        ? AGENT_ASSET_PROTOCOL + "self/" + ref.slice(prefix.length)
        : ref;
    const asset = byRef.get(key);
    if (!asset) invalid("请用 query_assets 查询自己素材库中的唯一完整 ref");
    return asset;
  };
}

async function replacementImage(
  ports: Ports,
  agent: ChatAgent,
  source: string,
  lookup: ReturnType<typeof ownAssetLookup>,
  context: ToolCallContext
) {
  if (isAssetReference(source)) {
    const address = parseLibraryAssetRef(source);
    if (address) {
      const viewer = await load(ports, caller(context));
      agent = await writeOwner(ports, viewer, address.namespace);
      lookup = ownAssetLookup(agent);
    }
    const asset = lookup(source);
    if (asset.type !== "image") invalid("请选择图片素材作为替换来源");
    const image = await (
      isImageLibrary(agent.id) ? ports.libraries : ports.assets
    ).readImage(agent.id, asset, context.signal);
    return { ...image, ext: image.extension, origin: asset.collectionSource };
  }
  if (source.startsWith("workspace:"))
    return {
      ...(await readWorkspaceImage(ports, source, context)),
      origin: "workspace" as const,
    };
  assertChatMedia([source], context);
  return {
    ...(await readAssetImage(ports.readImage, source, context.signal)),
    origin: "chat" as const,
  };
}

interface LibraryEdit {
  result: ToolArguments;
  published?: AgentAsset[];
}

// Resolve every reference against the original library, then validate final names
// together so renames can swap handles and preset attachments follow only once.
function updateMetadata(
  agent: AssetCatalog,
  rows: ToolArguments[],
  batch: boolean,
  lookup = ownAssetLookup(agent)
) {
  const changed = new Map<AgentAsset, AgentAsset>();
  const renames = new Map<string, string>();
  const pictures = isImageLibrary(agent.id);
  const key = (asset: AgentAsset) =>
    pictures
      ? JSON.stringify([effectiveAssetGroup(asset, agent), asset.id])
      : asset.id;
  for (const [i, row] of rows.entries()) {
    try {
      const current = lookup(row.ref);
      if (changed.has(current)) invalid("同一素材请合并为一项");
      if (
        !["name", "description", "source", "group"].some(
          (k) => row[k] !== undefined
        )
      )
        invalid("请提供要修改的字段");
      if (row.source !== undefined && current.type !== "image")
        invalid("仅图片素材支持换图");
      const next = { ...current };
      if (row.name !== undefined) next.id = assetName(row.name);
      if (row.description !== undefined)
        next.description = description(row.description);
      if (row.group !== undefined) {
        next.group = ownGroupId(agent, text(row.group, "group"));
        checkGroup(agent, next.group);
      }
      if (next.id !== current.id) renames.set(current.id, next.id);
      changed.set(current, next);
    } catch (error) {
      if (batch) batchUpdateError(rows, i, error);
      throw error;
    }
  }
  const assets = agent.assets!;
  const occupied = new Set(assets.filter((a) => !changed.has(a)).map(key));
  const updated = [...changed.values()];
  for (const [i, next] of updated.entries()) {
    const name = key(next);
    if (occupied.has(name)) {
      const error = new ToolRuntimeError(
        "ASSET_NAME_CONFLICT",
        `已有同名素材「${next.id}」，请换一个名称`
      );
      if (batch) batchUpdateError(rows, i, error);
      throw error;
    }
    occupied.add(name);
  }
  syncRelativePresetAssets(agent.presetMessages, renames);
  agent.assets = assets.map((a) => changed.get(a) ?? a);
  return updated;
}

function updateBatchResult(
  viewer: ChatAgent,
  library: AssetCatalog,
  rows: ToolArguments[],
  updated: AgentAsset[]
) {
  return {
    status: "updated",
    count: updated.length,
    items: updated.map((asset, i): ToolArguments => {
      const ref = refFor(viewer, library, asset);
      return {
        status: "updated",
        ref,
        ...(ref === rows[i].ref ? {} : { previous_ref: rows[i].ref }),
      };
    }),
  };
}

async function updateBatch(
  ports: Ports,
  viewer: ChatAgent,
  agent: ChatAgent,
  rows: ToolArguments[],
  context: ToolCallContext,
  actor: string
): Promise<LibraryEdit> {
  const pictures = isImageLibrary(agent.id);
  const lookup = ownAssetLookup(agent);
  const updated = updateMetadata(agent, rows, true, lookup);
  const replacements: {
    index: number;
    image: Awaited<ReturnType<typeof replacementImage>>;
  }[] = [];
  let total = 0;
  for (const [index, row] of rows.entries()) {
    if (row.source === undefined) continue;
    context.signal.throwIfAborted();
    try {
      const image = await replacementImage(
        ports,
        agent,
        text(row.source, "source"),
        lookup,
        context
      );
      total += image.bytes.length;
      if (total > AGENT_ASSET_MAX_BYTES)
        invalid("每批图片合计最多 256 MiB，请分批换图");
      if (pictures) await ports.libraries.validateImage(image.bytes);
      replacements.push({ index, image });
    } catch (error) {
      context.signal.throwIfAborted();
      batchUpdateError(
        rows,
        index,
        error,
        "无法读取换图来源，请检查图片后重试"
      );
    }
  }
  if (pictures) {
    const result = await ports.libraries.updateEntries(
      agent.id,
      agent.repositoryRevision,
      actor,
      async (library, replace) => {
        const entries = updateMetadata(library, rows, true);
        for (const { index, image } of replacements) {
          context.signal.throwIfAborted();
          try {
            await replace(entries[index], image.bytes);
          } catch (error) {
            context.signal.throwIfAborted();
            batchUpdateError(rows, index, error);
          }
        }
        context.signal.throwIfAborted();
        return updateBatchResult(viewer, library, rows, entries);
      }
    );
    return { result };
  }
  let published: AgentAsset[] | undefined;
  if (replacements.length) {
    const entries = replacements.map(({ index, image }) => {
      const entry = { ...updated[index], ...imageFields(image, image.origin) };
      delete entry.thumbnailPath;
      return entry;
    });
    const copied = await copyAgentAssets(
      ports.assets,
      agent.id,
      entries,
      Buffer.concat(
        replacements.map(({ image }) => image.bytes),
        total
      ),
      context
    );
    published = copied.assets;
    for (const [i, { index }] of replacements.entries()) {
      const next = updated[index];
      Object.assign(next, published[i], { entryId: next.entryId });
      delete next.thumbnailPath;
    }
  }
  return { result: updateBatchResult(viewer, agent, rows, updated), published };
}

async function updateAsset(
  ports: Ports,
  agent: ChatAgent,
  args: ToolArguments,
  context: ToolCallContext
): Promise<LibraryEdit> {
  const lookup = ownAssetLookup(agent);
  const current = lookup(args.ref);
  const [next] = updateMetadata(agent, [args], false, lookup);
  if (args.source !== undefined) {
    const image = await replacementImage(
      ports,
      agent,
      text(args.source, "source"),
      lookup,
      context
    );
    const entry = { ...next, ...imageFields(image, image.origin) };
    delete entry.thumbnailPath;
    const copied = await copyAgentAssets(
      ports.assets,
      agent.id,
      [entry],
      image.bytes,
      context
    );
    Object.assign(next, copied.assets[0], { entryId: current.entryId });
    delete next.thumbnailPath;
  }
  return {
    result: { status: "updated", ref: buildAgentAssetRef(next, agent) },
    ...(args.source !== undefined ? { published: [next] } : {}),
  };
}

async function deleteAssets(
  agent: ChatAgent,
  args: ToolArguments,
  context: ToolCallContext
): Promise<LibraryEdit> {
  if (args.ref !== undefined && args.refs !== undefined)
    invalid("请任选 ref 或 refs");
  const refs = args.ref !== undefined ? [args.ref] : args.refs;
  if (!Array.isArray(refs) || !refs.length || refs.length > 256)
    invalid("请提供单个 ref 或包含 1 至 256 个地址的 refs 数组");
  const selected = new Set(refs.map(ownAssetLookup(agent)));
  const affected = syncRelativePresetAssets(
    agent.presetMessages,
    new Map([...selected].map((asset) => [asset.id, undefined]))
  );
  if (affected) {
    await context.requestApproval(
      {
        kind: "permission",
        title: "删除素材并移除关联的预设附件？",
        details: {
          角色: agent.displayName || agent.name,
          涉及预设消息数: affected,
          待删除素材: [...selected].map((asset) => asset.id),
        },
      },
      context.signal,
      true
    );
  }
  agent.assets = agent.assets!.filter((item) => !selected.has(item));
  return {
    result: { status: "deleted", count: selected.size },
  };
}

function editGroup(
  agent: ChatAgent,
  args: ToolArguments,
  remove: boolean
): LibraryEdit {
  const id = ownGroupId(agent, text(args.group, "group"));
  const group = agent.assetGroups?.find((item) => item.id === id);
  if (!group || id === "default" || id === "all")
    invalid("请用 query_assets 查询自己的可编辑分组 ID");
  if (remove) {
    agent.assetGroups = agent.assetGroups!.filter((item) => item !== group);
    let moved = 0;
    for (const asset of agent.assets ?? []) {
      if (asset.group !== id) continue;
      asset.group = "default";
      moved++;
    }
    return { result: { status: "deleted", group: id, moved } };
  }
  if (!["name", "description", "icon"].some((key) => args[key] !== undefined))
    invalid("请提供要修改的分组字段");
  if (args.name !== undefined) group.displayName = text(args.name, "name");
  if (args.description !== undefined)
    group.description = description(args.description);
  if (args.icon === "") delete group.icon;
  else if (args.icon !== undefined) group.icon = groupIcon(args.icon);
  return { result: { status: "updated", group: id, name: group.displayName } };
}

const field = (
  name: string,
  description: string,
  required = false,
  type = "string"
): ToolParameter => ({ name, description, required, type });
function batchFields(action: "collect" | "update") {
  return [
    field(
      "items",
      action === "update"
        ? "同库 1–256 项，每项传 ref 和要改的 name、group、description 或换图 source。图片合计最多 256 MiB。整批校验通过后一次保存，按顺序返回结果；换图共用一个恢复批次。"
        : "同库 1–256 项，每项传 source、name，可选 group、description。整批一次保存，按顺序返回状态和 ref。",
      false,
      "array"
    ),
    field(
      "sourceFile",
      '用当前会话的 workspace:清单.json 代替 items，内容为数组或 {"items":[...]}，最大 4 MiB'
    ),
  ];
}
export function createAgentAssetTool(ports: Ports): ToolService {
  const service = ports.assets.tool();
  function editMethod(
    name: string,
    displayName: string,
    summary: string,
    parameters: ToolParameter[],
    edit: (
      agent: ChatAgent,
      args: ToolArguments,
      context: ToolCallContext
    ) => LibraryEdit | Promise<LibraryEdit>
  ): ToolMethod {
    return {
      completionBound: true,
      metadata: {
        name,
        displayName,
        description: summary,
        nativeDirectory: {
          group: "assets",
          keywords: ["素材管理", "整理素材分组", "图库"],
        },
        agentCallable: true,
        parameters,
        returnType: "object",
      },
      summarizeRequest: () => null,
      async invoke(args, context) {
        if (
          Object.keys(args).some(
            (key) =>
              key !== "allLibraries" && !parameters.some((p) => p.name === key)
          )
        )
          invalid(`参数为 ${parameters.map((p) => p.name).join("、")}`);
        const viewer = await load(ports, caller(context));
        const rows =
          name === "update_asset"
            ? await batchItems(ports, args, context, "update")
            : undefined;
        const references =
          rows?.map((row) => row.ref) ??
          args.refs ??
          (args.ref !== undefined ? [args.ref] : []);
        if (!Array.isArray(references)) invalid("请选择素材地址");
        const namespaces = references.map((r) => {
          const code =
            parseLibraryAssetRef(text(r, "ref"))?.namespace ?? "self";
          return code === viewer.shortId ? "self" : code;
        });
        const [refLibrary] = namespaces;
        const outside = namespaces.findIndex((code) => code !== refLibrary);
        if (outside !== -1) {
          const error = new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            "请按素材库分批提交"
          );
          if (rows) batchUpdateError(rows, outside, error);
          throw error;
        }
        // An explicit library may confirm the target but never redirect a ref.
        if (name === "update_asset" && args.library !== undefined) {
          const canonical = (key: JsonValue) =>
            key === viewer.shortId ? "self" : key;
          if (canonical(args.library) !== canonical(refLibrary))
            invalid("library 和 ref 指向不同的素材库，请核对后再提交");
        }
        const code = refLibrary ?? args.library;
        const agent = await writeOwner(ports, viewer, code);
        assertAgentBinding(
          admitAgentSnapshot(viewer).policy,
          AGENT_ASSET_TOOL,
          name
        );
        context.signal.throwIfAborted();
        let change: LibraryEdit | undefined;
        const actor = viewer.displayName || viewer.name;
        if (isImageLibrary(agent.id)) {
          if (rows)
            return (
              await updateBatch(ports, viewer, agent, rows, context, actor)
            ).result;
          const lookup = ownAssetLookup(agent);
          const entries = references.map(lookup);
          const action: PictureEdit["action"] =
            name === "delete_assets"
              ? "delete"
              : name === "update_asset"
                ? "update"
                : name === "update_asset_group"
                  ? "updateGroup"
                  : "deleteGroup";
          if (
            (action === "update" && entries.length !== 1) ||
            (action === "delete" &&
              (!entries.length ||
                entries.length > 256 ||
                (args.ref !== undefined && args.refs !== undefined)))
          )
            invalid("请选择素材");
          const bytes =
            args.source === undefined
              ? undefined
              : (
                  await replacementImage(
                    ports,
                    agent,
                    text(args.source, "source"),
                    lookup,
                    context
                  )
                ).bytes;
          const { entry, ...result } = await ports.libraries.edit(
            agent.id,
            {
              action,
              entryIds: entries.map((a) => a.entryId!),
              group:
                args.group === undefined
                  ? undefined
                  : text(args.group, "group"),
              name: args.name === undefined ? undefined : assetName(args.name),
              description:
                args.description === undefined
                  ? undefined
                  : description(args.description),
              icon:
                args.icon === undefined
                  ? undefined
                  : args.icon === ""
                    ? ""
                    : groupIcon(args.icon),
            },
            actor,
            bytes,
            false,
            false,
            agent.repositoryRevision
          );
          return {
            ...result,
            library: libraryIdentity(agent, agent.shortId),
            ...(entry ? { name: entry.id, group: entry.group } : {}),
          } as unknown as JsonValue;
        }
        try {
          change = rows
            ? await updateBatch(ports, viewer, agent, rows, context, actor)
            : await edit(agent, args, context);
          context.signal.throwIfAborted();
          // 与追加不同，重新按名称执行可能误改同名的新条目。
          const receipt = await ports.agents.save(
            {
              agent,
              operationId: `asset-edit-${context.taskId}`,
              expectedRevision: agent.repositoryRevision!,
            },
            undefined,
            actor
          );
          if (receipt.trash) change.result.trash = receipt.trash;
          if (name === "update_asset" && !rows && unified(viewer))
            change.result.ref = refFor(
              viewer,
              agent,
              ownAssetLookup(agent)(change.result.ref)
            );
        } catch (error) {
          if (change?.published)
            await discardCopies(ports, agent.id, change.published, context);
          context.signal.throwIfAborted();
          if (
            error instanceof ToolRuntimeError &&
            !(error instanceof ToolRecoveryError)
          )
            throw error;
          if (
            error instanceof AgentRepositoryError &&
            error.code === "AGENT_REVISION_CONFLICT"
          )
            throw new ToolRuntimeError(
              error.code,
              name === "update_asset" && !rows
                ? "素材库已更新，请用 query_assets 重新确认。同库多条修改请用 items 一次提交"
                : "素材库已更新，请用 query_assets 重新确认后再操作"
            );
          throw new ToolRuntimeError(
            "ASSET_EDIT_FAILED",
            "修改失败，请检查素材和角色配置后重试"
          );
        }
        return change.result;
      },
    };
  }
  return {
    ...service,
    name: "资产库",
    settingsFields: [
      {
        name: "allLibraries",
        type: "boolean",
        label: "允许管理其他素材库",
        description:
          "已开启的操作也可用于本机其他角色、用户的素材库和公共图库。看图和生成可将原图发给模型；若启用删除或换图，也可更改这些库中的素材。",
      },
    ],
    methods: [
      ...service.methods,
      ...ports.libraries.methods(ports.assets),
      {
        completionBound: true,
        metadata: {
          name: "restore_assets",
          nativeDirectory: {
            group: "assets",
            keywords: ["素材管理", "整理素材分组", "图库"],
          },
          displayName: "恢复已删除素材",
          description:
            "按删除或换图回执的批次恢复，传 item_ids 只恢复指定项，省略时恢复剩余整批。",
          agentCallable: true,
          parameters: [
            field("batch_id", "删除回执中的批次", true),
            field("item_ids", "本次要恢复的条目", false, "string[]"),
          ],
          returnType: "object",
        },
        summarizeRequest: () => null,
        async invoke(args, context) {
          const viewer = await load(ports, caller(context));
          assertAgentBinding(
            admitAgentSnapshot(viewer).policy,
            AGENT_ASSET_TOOL,
            "restore_assets"
          );
          const batch = (
            await ports.libraries.batches(
              unified(viewer) ? undefined : viewer.id
            )
          ).find((b) => b.id === args.batch_id);
          if (!batch) invalid("批次已处理或已清理，请查看最近删除");
          if (
            args.item_ids !== undefined &&
            (!Array.isArray(args.item_ids) ||
              !args.item_ids.length ||
              args.item_ids.some(
                (i) =>
                  typeof i !== "string" ||
                  !batch.items.some((item) => item.id === i)
              ))
          )
            invalid("请从同一批次选择待恢复项");
          return ports.libraries.process(
            batch,
            { itemIds: args.item_ids as string[] | undefined },
            context.taskId
          );
        },
      },
      {
        kind: "query",
        metadata: {
          name: "query_assets",
          nativeDirectory: {
            group: "assets",
            keywords: ["素材管理", "整理素材分组", "图库"],
          },
          displayName: "查询素材",
          agentCallable: true,
          description:
            "query_assets({}) 查自身，groups 列出分组。允许管理其他素材库后，user_library 为本轮用户，public_library 为公共图库，libraries 列出可用短码。素材可直接使用 ref。翻页请将 next_offset 传给 offset。",
          parameters: [
            field("library", "默认 self，也可填写素材库短码"),
            field(
              "group",
              "仅筛选某组时填分组 ID，未分组用 default。列出所有分组时省略此参数"
            ),
            field("name", "名称包含的文字"),
            field("names", "已知多个完整名称时精确匹配", false, "string[]"),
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
          name: "create_asset_group",
          nativeDirectory: {
            group: "assets",
            keywords: ["素材管理", "整理素材分组", "图库"],
          },
          displayName: "创建素材分组",
          agentCallable: true,
          description:
            "在指定素材库建组，随后用返回的 group 收藏图片。已有同 ID 的分组会直接返回。",
          parameters: [
            field("library", "目标库短码，默认自身"),
            field(
              "group",
              "分组 ID，可用中英文、数字、短横线、下划线，最长 80 字，保留 all 和 default",
              true
            ),
            field("name", "显示名称，默认用分组 ID"),
            field("icon", "分组图标（emoji）"),
            field("description", "分组用途"),
          ],
          returnType: "object",
        },
        summarizeRequest: () => null,
        invoke: (args, context) => createGroup(ports, args, context),
      },
      {
        completionBound: true,
        metadata: {
          name: "collect_asset",
          nativeDirectory: {
            group: "assets",
            keywords: ["素材管理", "整理素材分组", "图库"],
          },
          displayName: "收藏图片到素材库",
          agentCallable: true,
          description:
            "单张传 source、name，批量用 items 或 sourceFile，图片合计最多 256 MiB。相同内容返回已有 ref，同名异图请改名。",
          parameters: [
            field("library", "目标库短码，默认自身"),
            field("source", "当前对话可读的图片资产 ID，或 workspace:相对路径"),
            field("asset_id", "旧版参数，可代替 source 传入聊天图片资产 ID"),
            field(
              "group",
              "分组 ID，默认未分组（default）。允许管理其他素材库并启用建组后可自动创建"
            ),
            field("name", "单张收藏时的素材名称，角色内唯一"),
            ...batchFields("collect"),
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
      editMethod(
        "update_asset",
        "编辑素材",
        "单条传 ref，换图用 source。多条修改或换图用 items 或 sourceFile 一次提交，按库分批。改名或移动后请使用返回的新 ref。省略的字段保留原值。",
        [
          field("ref", "单条编辑时填 query_assets 返回的完整地址"),
          field("library", "可省略，填写时须与 ref 指向同一个库"),
          ...batchFields("update"),
          field("name", "新名称，角色内唯一"),
          field("description", "新描述，空字符串清除"),
          field("group", "目标分组 ID，未分组用 default"),
          field(
            "source",
            "换图来源：当前聊天可读的图片资产 ID、workspace:相对路径或自己的图片 ref"
          ),
        ],
        (agent, args, context) => updateAsset(ports, agent, args, context)
      ),
      editMethod(
        "delete_assets",
        "删除素材",
        "移除指定条目并保留 30 天。请从 query_assets 复制完整地址，单个用 ref，批量用 refs。任一地址无效则整批保留。删除关联的跟随型预设附件需用户确认。",
        [
          field("ref", "单个素材完整地址"),
          field("refs", "1 至 256 个素材完整地址", false, "string[]"),
        ],
        deleteAssets
      ),
      editMethod(
        "update_asset_group",
        "编辑素材分组",
        "修改指定分组的显示信息，保留分组 ID 和素材地址。",
        [
          field("library", "目标库短码，默认自身"),
          field("group", "现有分组 ID", true),
          field("name", "新显示名称"),
          field("icon", "新图标（emoji），空字符串清除"),
          field("description", "新用途，空字符串清除"),
        ],
        (agent, args) => editGroup(agent, args, false)
      ),
      editMethod(
        "delete_asset_group",
        "删除素材分组",
        "删除指定分组，组内素材移至未分组（default），保留所有素材。",
        [
          field("library", "目标库短码，默认自身"),
          field("group", "要删除的分组 ID", true),
        ],
        (agent, args) => editGroup(agent, args, true)
      ),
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
