// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { v5 as uuidv5 } from "uuid";
import type { PresetAttachmentRef } from "../chat/types/message";
import type { AgentAsset, ChatAgent } from "./types";

export const AGENT_ASSET_PROTOCOL = "agent-asset://";
const ENTRY_NAMESPACE = "6d31b8cf-21fa-422a-a11b-a9f679ced4cc";

type Library = Pick<ChatAgent, "assets" | "assetGroups" | "shortId">;
export type AssetViewer = Library & Pick<ChatAgent, "id" | "assetLibraries">;
export type OwnedAsset<T extends AssetViewer = ChatAgent> = {
  owner: T;
  asset: AgentAsset;
};
type Handle = Pick<AgentAsset, "id" | "group">;

/** 旧配置只在内存补齐，沿用角色下一次正常保存。路径和名称都取首次加载时的值。 */
export function ensureAgentAssetEntryIds<
  T extends Pick<ChatAgent, "id" | "assets">,
>(agent: T): T {
  if (!Array.isArray(agent.assets)) return agent;
  const used = new Set<string>();
  for (const asset of agent.assets) {
    if (!asset || typeof asset !== "object") continue;
    if (
      typeof asset.entryId !== "string" ||
      !asset.entryId.trim() ||
      used.has(asset.entryId)
    ) {
      const key = JSON.stringify([agent.id, asset.path, asset.id]);
      let candidate = uuidv5(key, ENTRY_NAMESPACE);
      for (let i = 1; used.has(candidate); i++) {
        candidate = uuidv5(`${key}:${i}`, ENTRY_NAMESPACE);
      }
      asset.entryId = candidate;
    }
    used.add(asset.entryId);
  }
  return agent;
}

export function effectiveAssetGroup(
  asset: Pick<AgentAsset, "group">,
  agent: Library
): string {
  const group = asset.group;
  return group && agent.assetGroups?.some((g) => g.id === group)
    ? group
    : "default";
}

/** 中文名称保持可读，分隔符和 Markdown/HTML 边界按段转义。 */
export function encodeAssetSegment(value: string): string {
  return value.replace(/[\s\x00-\x1f\x7f%\/\\?#"'<>()[\]`{}&]/gu, (char) =>
    encodeURIComponent(char).replace(
      /[()']/g,
      (c) => `%${c.charCodeAt(0).toString(16)}`
    )
  );
}

export function buildAgentAssetRef(
  asset: Handle,
  agent: Library,
  namespace = "self"
): string {
  return `${AGENT_ASSET_PROTOCOL}${namespace}/${encodeAssetSegment(effectiveAssetGroup(asset, agent))}/${encodeAssetSegment(asset.id)}`;
}

const mediaSuffix =
  /\.(?:png|apng|jpe?g|gif|webp|avif|bmp|tiff?|svg|ico|heic|heif|mp3|wav|flac|ogg|oga|m4a|aac|opus|wma|mp4|m4v|webm|mov|mkv|avi|ogv|wmv|flv)$/i;

/** 先切段再解码，避免名称中的 %2F 变成路径层级。工具只按组内名称读取三段地址，消息正文还可按文件名和相似度查找。 */
export function resolveAgentAssetRef(
  ref: string,
  agent: Library,
  mode: "address" | "message" = "address"
): AgentAsset | undefined {
  if (!ref.startsWith(AGENT_ASSET_PROTOCOL) || !agent.assets?.length) return;
  const parts = ref.slice(AGENT_ASSET_PROTOCOL.length).split("/");
  if (parts.length > 3 || parts.some((part) => !part)) return;
  let segments: string[];
  try {
    segments = parts.map(decodeURIComponent);
  } catch {
    return;
  }
  if (segments.length === 3) {
    const [namespace, group, handle] = segments;
    if (namespace !== "self" && namespace !== agent.shortId) return;
    const stem = handle.replace(mediaSuffix, "") || handle;
    const inGroup = (asset: AgentAsset) =>
      effectiveAssetGroup(asset, agent) === group;
    if (mode === "message")
      return matchMessageName(
        agent.assets,
        agent.assets.filter(inGroup),
        handle,
        stem
      );
    const exact = (id: string) =>
      agent.assets?.find((a) => a.id === id && inGroup(a));
    return exact(handle) ?? (stem !== handle ? exact(stem) : undefined);
  }
  const [group, id] = segments.length === 2 ? segments : ["", segments[0]];
  const candidates = group
    ? agent.assets.filter((a) => (a.group || "default") === group)
    : agent.assets;
  return matchMessageName(
    agent.assets,
    candidates,
    group ? withoutExtension(id) : id
  );
}

/** 外库只按完整角色 ID 授权。每次读取按条目当前所在分组判断范围。 */
export function canReadAgentAsset(
  viewer: AssetViewer,
  owner: AssetViewer,
  asset: AgentAsset
): boolean {
  return (
    viewer.id === owner.id ||
    !!viewer.assetLibraries?.some(
      (grant) =>
        grant.agentId === owner.id &&
        (grant.groupIds === undefined ||
          grant.groupIds.includes(effectiveAssetGroup(asset, owner)))
    )
  );
}

export async function loadAssetLibraries(
  viewer: ChatAgent,
  getAgent: (id: string) => Promise<ChatAgent | null | undefined>
): Promise<ChatAgent[]> {
  const ids = new Set(
    viewer.assetLibraries
      ?.filter((grant) => grant.groupIds?.length !== 0)
      .map((grant) => grant.agentId)
  );
  ids.delete(viewer.id);
  const libraries = await Promise.all([...ids].map((id) => getAgent(id)));
  return libraries.filter(
    (owner): owner is ChatAgent => !!owner && ids.has(owner.id)
  );
}

/** 只有三段式短码地址可以切换归属。旧地址及 self 只查当前角色。 */
export function resolveOwnedAssetRef<T extends AssetViewer>(
  ref: string,
  viewer: T,
  libraries: readonly T[],
  mode: "address" | "message" = "address"
): OwnedAsset<T> | undefined {
  const namespace = /^agent-asset:\/\/([^/]+)\/[^/]+\/[^/]+$/.exec(ref)?.[1];
  let owner = viewer;
  if (namespace && namespace !== "self" && namespace !== viewer.shortId) {
    if (!/^[a-z0-9]{8}$/.test(namespace)) return;
    const candidates = libraries.filter((item) => item.shortId === namespace);
    if (candidates.length !== 1) return;
    owner = candidates[0];
  }
  // 先限定候选范围，避免未授权分组的同名素材抢先命中。
  const library =
    mode === "message" && owner.id !== viewer.id
      ? {
          shortId: owner.shortId,
          assetGroups: owner.assetGroups,
          assets: owner.assets?.filter((a) =>
            canReadAgentAsset(viewer, owner, a)
          ),
        }
      : owner;
  const asset = resolveAgentAssetRef(ref, library, mode);
  if (asset && canReadAgentAsset(viewer, owner, asset)) return { owner, asset };
}

/** 只查指定条目。固定预设附件直接使用结果，消息正文还可继续按地址找。 */
export function resolveAssetBinding<T extends AssetViewer>(
  binding: NonNullable<PresetAttachmentRef["binding"]>,
  viewer: T,
  libraries: readonly T[]
): OwnedAsset<T> | undefined {
  if (!binding?.agentId || !binding.entryId) return;
  const owner =
    binding.agentId === viewer.id
      ? viewer
      : libraries.find((item) => item.id === binding.agentId);
  const asset = owner?.assets?.find((item) => item.entryId === binding.entryId);
  if (owner && asset && canReadAgentAsset(viewer, owner, asset))
    return { owner, asset };
}

/** 只联动本角色按名称查找的预设附件。固定附件始终按原条目身份解析。 */
export function syncRelativePresetAssets(
  messages: ChatAgent["presetMessages"],
  changes: ReadonlyMap<string, string | undefined>
) {
  let affected = 0;
  if (changes.size)
    for (const message of messages ?? []) {
      if (
        !message.presetAttachments?.some(
          (ref) => ref.binding === undefined && changes.has(ref.assetId)
        )
      )
        continue;
      affected++;
      const updated = message.presetAttachments.flatMap((ref) => {
        if (ref.binding !== undefined || !changes.has(ref.assetId))
          return [ref];
        const assetId = changes.get(ref.assetId);
        return assetId ? [{ ...ref, assetId }] : [];
      });
      if (updated.length) message.presetAttachments = updated;
      else delete message.presetAttachments;
    }
  return affected;
}

export function resolvePresetAsset<T extends AssetViewer>(
  ref: PresetAttachmentRef,
  viewer: T,
  libraries: readonly T[]
): OwnedAsset<T> | undefined {
  if (ref.binding !== undefined)
    return resolveAssetBinding(ref.binding, viewer, libraries);
  const matches = viewer.assets?.filter((item) => item.id === ref.assetId);
  if (matches?.length === 1) return { owner: viewer, asset: matches[0] };
}

function withoutExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}

/** 原组精确 → 跨组精确 → 原组模糊。完整名称优先于去掉媒体后缀的名称。 */
function matchMessageName(
  assets: AgentAsset[],
  candidates: AgentAsset[],
  handle: string,
  stem = handle
) {
  const exact = (items: AgentAsset[]) =>
    items.find((a) => a.id === handle) ??
    (handle !== stem ? items.find((a) => a.id === stem) : undefined) ??
    items.find((a) => withoutExtension(a.filename) === stem);
  const found =
    exact(candidates) ?? (candidates !== assets ? exact(assets) : undefined);
  if (found) return found;
  let best: AgentAsset | undefined;
  let threshold = 0.7;
  for (const asset of candidates) {
    const score = Math.max(
      similarity(stem, asset.id),
      similarity(stem, withoutExtension(asset.filename))
    );
    if (score > threshold) {
      best = asset;
      threshold = score;
    }
  }
  return best;
}

/** 保留旧子串评分和 Levenshtein 距离，只保存上一行。 */
function similarity(query: string, target: string) {
  const a = query.toLowerCase(),
    b = target.toLowerCase();
  if (a === b) return 1;
  const length = Math.max(a.length, b.length);
  if (a.includes(b) || b.includes(a))
    return 0.7 + (0.3 * Math.min(a.length, b.length)) / length;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const previous = row[j];
      row[j] = Math.min(
        previous + 1,
        row[j - 1] + 1,
        diagonal + Number(a[i - 1] !== b[j - 1])
      );
      diagonal = previous;
    }
  }
  return 1 - row[b.length] / length;
}
