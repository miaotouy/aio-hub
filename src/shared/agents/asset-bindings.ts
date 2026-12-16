// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AgentAsset, ChatAgent } from "./types";
import { resolveAgentAssetRef } from "./asset-refs";
import type { ChatMessageNode } from "../chat/types/message";
import { getMessageText } from "../chat/message-parts";

export type AgentAssetBindings = Record<
  string,
  { agentId: string; entryId: string }
>;
type Library = Pick<ChatAgent, "id" | "assets" | "assetGroups">;

/** Use the literal address as the key: encoded slashes belong to the handle. */
export const messageAssetPattern = /agent-asset:\/\/[^"'\s<>`)\]]+/g;

export function resolveMessageAsset(
  ref: string,
  agent: Library,
  bindings?: AgentAssetBindings
): AgentAsset | undefined {
  const binding = bindings?.[ref];
  if (!binding) return resolveAgentAssetRef(ref, agent);
  if (binding.agentId !== agent.id || !binding.entryId) return;
  return agent.assets?.find((item) => item.entryId === binding.entryId);
}

/** Called before recording the history delta. A copied or edited address keeps its original identity. */
export function bindMessageAssets(
  node: ChatMessageNode,
  agent?: Library | null,
  previous?: ChatMessageNode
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
      const entry = resolveAgentAssetRef(ref, agent);
      if (entry?.entryId)
        next[ref] = { agentId: agent.id, entryId: entry.entryId };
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

/** Reading exports have no current speaker. Qualify every resolved reference before concatenation. */
export function exportMessageAssets(
  text: string,
  metadata: ChatMessageNode["metadata"],
  getAgent: (id: string) => Library | undefined
) {
  if (!text.includes("agent-asset://")) return text;
  const agent = metadata?.agentId ? getAgent(metadata.agentId) : undefined;
  return text.replace(messageAssetPattern, (ref) => {
    const asset =
      agent && resolveMessageAsset(ref, agent, metadata?.assetBindings);
    if (!agent || !asset?.entryId) return ref;
    return `agent-asset-entry://${encodeLocator(agent.id)}/${encodeLocator(asset.entryId)}`;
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
