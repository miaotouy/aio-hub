// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import {
  AGENT_ASSET_PROTOCOL,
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

interface Ports {
  agents: AgentRepository;
  assets: AgentPrivateAssets;
  readImage?: MediaAgentPorts["readReferenceImage"];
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
function libraryIdentity(agent: ChatAgent, namespace = "self") {
  return {
    namespace,
    name: agent.displayName || agent.name,
    shortId: agent.shortId ?? null,
  };
}

function ownGroupId(agent: ChatAgent, group: string) {
  return group.startsWith("self/") &&
    !agent.assetGroups?.some((g) => g.id === group)
    ? text(group.slice("self/".length), "group")
    : group;
}

async function queryAssets(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext
) {
  const namespace =
    args.library === undefined ? "self" : text(args.library, "library");
  let group = args.group === undefined ? undefined : text(args.group, "group");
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
  if (ownLibrary && group) group = ownGroupId(agent, group);
  const groups = new Set(ownLibrary ? agent.assetGroups?.map((g) => g.id) : []);
  if (ownLibrary) groups.add("default");
  const matches = (agent.assets ?? []).filter((asset) => {
    if (!canReadAgentAsset(viewer, agent, asset)) return false;
    const current = effectiveAssetGroup(asset, agent);
    groups.add(current);
    if (group && current !== group) return false;
    return (
      asset.id.toLowerCase().includes(name) &&
      (asset.description ?? "").toLowerCase().includes(description)
    );
  });
  // 筛选落空时也列出自己的分组，便于从显示名找到正确的 ID。
  const showGroups = !group || (ownLibrary && !matches.length);
  const items = matches.slice(offset, offset + limit).map((asset) => ({
    ref: buildAgentAssetRef(asset, agent, namespace),
    group: effectiveAssetGroup(asset, agent),
    name: asset.id,
    type: asset.type,
    description: asset.description ?? "",
  }));
  return {
    library: libraryIdentity(agent, namespace),
    ...(ownLibrary && showGroups
      ? {
          group_details: (agent.assetGroups ?? []).map(
            ({ id, displayName, description }) => ({
              id,
              name: displayName,
              ...(description ? { description } : {}),
            })
          ),
          libraries: libraries.map((owner) =>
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

function checkCollection(agent: ChatAgent, group: string, manual: boolean) {
  if (!manual)
    assertAgentBinding(
      admitAgentSnapshot(agent).policy,
      AGENT_ASSET_TOOL,
      "collect_asset"
    );
  checkGroup(agent, group, manual);
}
function checkGroup(agent: ChatAgent, group: string, manual = false) {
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
  let agent = await load(ports, caller(context));
  for (let attempt = 0; ; attempt++) {
    context.signal.throwIfAborted();
    assertAgentBinding(
      admitAgentSnapshot(agent).policy,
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

async function collect(
  ports: Ports,
  args: ToolArguments,
  context: ToolCallContext,
  manual: boolean
) {
  const agentId = manual ? text(args.agentId, "agentId") : caller(context);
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
          !["source", "asset_id", "group", "name", "description"].includes(key)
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
  let agent = await load(ports, agentId);
  const group = manual ? requestedGroup : ownGroupId(agent, requestedGroup);
  checkCollection(agent, group, manual);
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
      const latest = await saveOrReloadLibrary(
        ports,
        appendAgentAssets(agent, copied),
        `asset-collect-${context.taskId}`,
        attempt
      );
      if (!latest)
        return {
          status: "created",
          ref: buildAgentAssetRef(entry, agent),
          library: libraryIdentity(agent),
        };
      agent = latest;
      checkCollection(agent, group, manual);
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

// 写入只接受查询给出的完整地址，避免正文的近似匹配和去后缀规则选错条目。
function ownAssetLookup(agent: ChatAgent) {
  const byRef = new Map<string, AgentAsset | null>();
  for (const asset of agent.assets ?? []) {
    const ref = buildAgentAssetRef(asset, agent);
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
  if (source.startsWith(AGENT_ASSET_PROTOCOL)) {
    const asset = lookup(source);
    if (asset.type !== "image") invalid("请选择图片素材作为替换来源");
    const image = await ports.assets.readImage(agent.id, asset, context.signal);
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
  retired?: AgentAsset[];
  published?: AgentAsset;
}

async function updateAsset(
  ports: Ports,
  agent: ChatAgent,
  args: ToolArguments,
  context: ToolCallContext
): Promise<LibraryEdit> {
  const lookup = ownAssetLookup(agent);
  const current = lookup(args.ref);
  if (Object.keys(args).length === 1) invalid("请提供要修改的字段");
  let next = { ...current };
  if (args.name !== undefined) {
    next.id = assetName(args.name);
    if (agent.assets?.some((item) => item !== current && item.id === next.id))
      throw new ToolRuntimeError(
        "ASSET_NAME_CONFLICT",
        "角色已有同名素材，请换一个名称"
      );
  }
  if (next.id !== current.id)
    syncRelativePresetAssets(
      agent.presetMessages,
      new Map([[current.id, next.id]])
    );
  if (args.description !== undefined)
    next.description = description(args.description);
  if (args.group !== undefined) {
    next.group = ownGroupId(agent, text(args.group, "group"));
    checkGroup(agent, next.group);
  }
  if (args.source !== undefined) {
    if (current.type !== "image") invalid("仅图片素材支持换图");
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
    next = { ...copied.assets[0], entryId: current.entryId };
  }
  agent.assets = agent.assets!.map((item) => (item === current ? next : item));
  return {
    result: { status: "updated", ref: buildAgentAssetRef(next, agent) },
    ...(args.source !== undefined
      ? { retired: [current], published: next }
      : {}),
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
    retired: [...selected],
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
  if (Object.keys(args).length === 1) invalid("请提供要修改的分组字段");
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
export function createAgentAssetTool(ports: Ports): ToolService {
  const service = ports.assets.tool();
  function editMethod(
    name: string,
    displayName: string,
    description: string,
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
        description,
        agentCallable: true,
        parameters,
        returnType: "object",
      },
      summarizeRequest: () => null,
      async invoke(args, context) {
        if (
          Object.keys(args).some(
            (key) => !parameters.some((p) => p.name === key)
          )
        )
          invalid(
            `仅支持自己的素材库，参数为 ${parameters.map((p) => p.name).join("、")}`
          );
        const agent = await load(ports, caller(context));
        assertAgentBinding(
          admitAgentSnapshot(agent).policy,
          AGENT_ASSET_TOOL,
          name
        );
        context.signal.throwIfAborted();
        let change: LibraryEdit | undefined;
        let recycle;
        try {
          change = await edit(agent, args, context);
          if (change.retired)
            recycle = await ports.assets.prepareRecycle(
              agent.id,
              change.retired,
              context
            );
          context.signal.throwIfAborted();
          // 与追加不同，重新按名称执行可能误改同名的新条目。
          await ports.agents.save({
            agent,
            operationId: `asset-edit-${context.taskId}`,
            expectedRevision: agent.repositoryRevision!,
          });
        } catch (error) {
          if (change?.published) {
            try {
              const discard = await ports.assets.prepareRecycle(
                agent.id,
                [change.published],
                context
              );
              await discard(await load(ports, agent.id));
            } catch {
              /* 保留原始保存错误 */
            }
          }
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
              "素材库已更新，请用 query_assets 重新确认后再操作"
            );
          throw new ToolRuntimeError(
            "ASSET_EDIT_FAILED",
            "修改失败，请检查素材和角色配置后重试"
          );
        }
        if (recycle) {
          const cleaned = await load(ports, agent.id)
            .then(recycle)
            .catch(() => false);
          if (!cleaned)
            change.result.warning = "素材库已更新，部分旧文件未能移入回收站";
        }
        return change.result;
      },
    };
  }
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
            "查自己的全部分组时直接调用 query_assets({})。groups 列出分组 ID，group_details 提供自有分组的名称和用途，libraries 列出可读外库短码。素材可直接使用 ref。翻页请将 next_offset 传给 offset。",
          parameters: [
            field("library", "默认 self，也可填写角色素材库短码"),
            field(
              "group",
              "仅筛选某组时填分组 ID，未分组用 default。列出所有分组时省略此参数"
            ),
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
          name: "create_asset_group",
          displayName: "创建角色素材分组",
          agentCallable: true,
          description:
            "在自己的素材库建组，随后用返回的 group 收藏图片。已有同 ID 的分组会直接返回。",
          parameters: [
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
          displayName: "收藏图片到角色库",
          agentCallable: true,
          description:
            "将当前对话可读的图片或工作区图片存入自己的素材库。相同内容返回已有 ref，同名异图请改名。",
          parameters: [
            field("source", "当前对话可读的图片资产 ID，或 workspace:相对路径"),
            field("asset_id", "旧版参数，可代替 source 传入聊天图片资产 ID"),
            field(
              "group",
              "自己的分组 ID，省略时存入未分组（default）。可先用 create_asset_group 建组"
            ),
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
      editMethod(
        "update_asset",
        "编辑角色素材",
        "修改自己的素材。只传 ref 和 source 可换图并保留原地址；改名或移动后请使用返回的新 ref。省略的字段保留原值。",
        [
          field("ref", "query_assets 返回的自有素材完整地址", true),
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
        "删除角色素材",
        "删除自己素材库中的指定条目。请从 query_assets 复制完整地址，单个用 ref，批量用 refs。任一地址无效则整批保留。删除关联的跟随型预设附件需用户确认。",
        [
          field("ref", "单个素材完整地址"),
          field("refs", "1 至 256 个素材完整地址", false, "string[]"),
        ],
        deleteAssets
      ),
      editMethod(
        "update_asset_group",
        "编辑素材分组",
        "修改自己分组的显示信息，保留分组 ID 和素材地址。",
        [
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
        "删除自己的分组，组内素材移至未分组（default），保留所有素材。",
        [field("group", "要删除的分组 ID", true)],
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
