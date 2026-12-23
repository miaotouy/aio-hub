// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  canReadAgentAsset,
  effectiveAssetGroup,
  resolvePresetAsset,
} from "@/shared/agents/asset-refs";
import type { AgentAsset, ChatAgent } from "@/shared/agents/types";
import type { PresetAttachmentRef } from "@/shared/chat/types/message";

type AssetOwner = Partial<
  Pick<
    ChatAgent,
    "id" | "name" | "displayName" | "shortId" | "assets" | "assetGroups"
  >
>;
export type PresetAssetChoice = { owner: AssetOwner; asset: AgentAsset };

export function listPresetAssets(
  viewer: ChatAgent | undefined,
  libraries: readonly ChatAgent[],
  fallback: AssetOwner
): PresetAssetChoice[] {
  if (!viewer)
    return (fallback.assets ?? []).map((asset) => ({ owner: fallback, asset }));
  return [viewer, ...libraries.filter(({ id }) => id !== viewer.id)].flatMap(
    (owner) =>
      (owner.assets ?? [])
        .filter((asset) => canReadAgentAsset(viewer, owner, asset))
        .map((asset) => ({ owner, asset }))
  );
}

export function resolveEditorPresetAsset(
  ref: PresetAttachmentRef,
  viewer: ChatAgent | undefined,
  libraries: readonly ChatAgent[],
  fallback: AssetOwner
): PresetAssetChoice | undefined {
  if (viewer) return resolvePresetAsset(ref, viewer, libraries);
  if (ref.binding !== undefined) {
    const binding = ref.binding;
    if (!binding?.entryId || binding.agentId !== fallback.id) return;
    const asset = fallback.assets?.find(
      ({ entryId }) => entryId === binding.entryId
    );
    if (asset) return { owner: fallback, asset };
    return;
  }
  const matches = fallback.assets?.filter(({ id }) => id === ref.assetId);
  if (matches?.length === 1) return { owner: fallback, asset: matches[0] };
}

export function fixedPresetAsset({
  owner,
  asset,
}: PresetAssetChoice): PresetAttachmentRef | undefined {
  if (!owner.id || !asset.entryId) return;
  return {
    assetId: asset.id,
    binding: {
      agentId: owner.id,
      entryId: asset.entryId,
      shortId: owner.shortId,
      name: owner.displayName || owner.name,
    },
  };
}

export function presetAssetOwnerLabel(owner: AssetOwner) {
  return [owner.displayName || owner.name || "当前角色", owner.shortId]
    .filter(Boolean)
    .join(" · ");
}

export function presetAssetGroupLabel({ owner, asset }: PresetAssetChoice) {
  const groupId = effectiveAssetGroup(asset, owner);
  return (
    owner.assetGroups?.find(({ id }) => id === groupId)?.displayName ??
    "默认分组"
  );
}

export function isPresetAttachmentRef(
  value: unknown
): value is PresetAttachmentRef {
  if (!value || typeof value !== "object") return false;
  const { assetId, binding, description } = value as PresetAttachmentRef;
  return (
    typeof assetId === "string" &&
    !!assetId.trim() &&
    (description === undefined || typeof description === "string") &&
    (binding === undefined ||
      (!!binding &&
        typeof binding.agentId === "string" &&
        !!binding.agentId.trim() &&
        typeof binding.entryId === "string" &&
        !!binding.entryId.trim() &&
        (binding.shortId === undefined ||
          typeof binding.shortId === "string") &&
        (binding.name === undefined || typeof binding.name === "string")))
  );
}
