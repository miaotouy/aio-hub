// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  loadAssetLibraries,
  resolveAssetBinding,
  resolveOwnedAssetRef,
  type AssetViewer,
} from "./asset-refs";
import type { ChatAgent } from "./types";
import type { ChatMessageNode } from "../chat/types/message";
import { getMessageText } from "../chat/message-parts";

export type AgentAssetBindings = Record<
  string,
  { agentId: string; entryId: string }
>;

/** Use the literal address as the key: encoded slashes belong to the handle. */
export const messageAssetPattern = /agent-asset:\/\/[^"'\s<>`)\]]+/g;

export function resolveMessageAsset<T extends AssetViewer>(
  ref: string,
  agent: T,
  bindings?: AgentAssetBindings,
  libraries: readonly T[] = []
) {
  const binding = bindings?.[ref];
  if (binding) {
    const original = resolveAssetBinding(binding, agent, libraries);
    if (original) return original;
  }
  // 覆盖导入会重建条目 ID。沿用正文地址查找，但短码改绑后不能串到另一个角色。
  const match = resolveOwnedAssetRef(ref, agent, libraries, "message");
  if (!binding || match?.owner.id === binding.agentId) return match;
}

/** Called before recording the history delta. A copied or edited address keeps its original identity. */
export function bindMessageAssets(
  node: ChatMessageNode,
  agent?: AssetViewer | null,
  previous?: ChatMessageNode,
  libraries: readonly AssetViewer[] = []
) {
  const existing =
    previous?.metadata?.assetBindings ?? node.metadata?.assetBindings;
  const refs = new Set(getMessageText(node).match(messageAssetPattern));
  const prior = previous
    ? new Set(getMessageText(previous).match(messageAssetPattern))
    : undefined;
  const next: AgentAssetBindings = {};
  for (const ref of refs) {
    if (existing?.[ref]) next[ref] = existing[ref];
    else if (agent && !prior?.has(ref) && agent.id === node.metadata?.agentId) {
      // 三段地址的模糊结果仅用于显示，避免把猜中的近似名称永久写进历史。
      const match = resolveOwnedAssetRef(ref, agent, libraries);
      if (match?.asset.entryId)
        next[ref] = { agentId: match.owner.id, entryId: match.asset.entryId };
    }
  }
  if (Object.keys(next).length) (node.metadata ??= {}).assetBindings = next;
  else if (node.metadata) delete node.metadata.assetBindings;
}

const encodeLocator = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*~]/g,
    (char) => `%${char.charCodeAt(0).toString(16)}`
  );

/** Load one hop of grants only. A library owner is not another speaker in the export. */
export async function createExportAssetResolver(
  speakers: ReadonlyMap<string, ChatAgent | null>,
  getAgent: ((id: string) => Promise<ChatAgent | null>) | undefined,
  signal: AbortSignal
) {
  const owners = new Map(speakers);
  if (getAgent)
    for (const speaker of speakers.values()) {
      if (!speaker?.assetLibraries?.length) continue;
      signal.throwIfAborted();
      const libraries = await loadAssetLibraries(speaker, (id) =>
        owners.has(id) ? Promise.resolve(owners.get(id)) : getAgent(id)
      );
      for (const owner of libraries) owners.set(owner.id, owner);
    }
  return (text: string, metadata: ChatMessageNode["metadata"]) =>
    exportMessageAssets(text, metadata, (id) => owners.get(id) ?? undefined);
}

/** Reading exports have no current speaker. Qualify every resolved reference before concatenation. */
export function exportMessageAssets(
  text: string,
  metadata: ChatMessageNode["metadata"],
  getAgent: (id: string) => AssetViewer | undefined
) {
  if (!text.includes("agent-asset://")) return text;
  const agent = metadata?.agentId ? getAgent(metadata.agentId) : undefined;
  if (!agent) return text;
  const libraries = agent.assetLibraries
    ?.map((grant) => getAgent(grant.agentId))
    .filter((owner): owner is AssetViewer => !!owner);
  return text.replace(messageAssetPattern, (ref) => {
    const match = resolveMessageAsset(
      ref,
      agent,
      metadata?.assetBindings,
      libraries
    );
    if (!match?.asset.entryId) return ref;
    return `agent-asset-entry://${encodeLocator(match.owner.id)}/${encodeLocator(match.asset.entryId)}`;
  });
}

/** The export-only locator is never a model input or an authorization to read bytes. */
export function resolveExportedAssets(
  text: string,
  preview: (agentId: string, entryId: string) => string | null
) {
  return text.replace(
    /agent-asset-entry:\/\/([\w.%-]+)\/([\w.%-]+)/g,
    (_, author, entry) => {
      try {
        return (
          preview(decodeURIComponent(author), decodeURIComponent(entry)) ??
          "agent-asset://missing"
        );
      } catch {
        return "agent-asset://missing";
      }
    }
  );
}
