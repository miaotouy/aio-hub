// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { extension } from "mime-types";
import { ensureAgentAssetEntryIds } from "../../shared/agents/asset-refs";
import { applyAgentResourceChanges } from "../../shared/agents/resource-references";
import type { AgentAsset, ChatAgent } from "../../shared/agents/types";
import { AGENT_ASSET_MAX_BYTES } from "../../shared/runtime/agent-assets";
import type { MediaAgentPorts } from "../media-generation/tool";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type { AgentPrivateAssets } from "./private-assets";

/** The caller authorizes the source ID before asking the media owner for bytes. */
export async function readAssetImage(
  read: MediaAgentPorts["readReferenceImage"] | undefined,
  id: string,
  signal: AbortSignal
) {
  const image = await read?.(id, signal);
  signal.throwIfAborted();
  const match =
    image?.type === "image" && image.b64
      ? /^data:(image\/[\w.+-]+);base64,([\s\S]+)$/i.exec(image.b64)
      : null;
  if (!match)
    throw new ToolRuntimeError(
      "MEDIA_ASSET_UNAVAILABLE",
      "图片已移除或无法读取，请重新选择图片"
    );
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.length > AGENT_ASSET_MAX_BYTES)
    throw new ToolRuntimeError(
      "INVALID_ARGUMENTS",
      "请选择有内容且在 256 MiB 以内的图片"
    );
  const mimeType = match[1].toLowerCase();
  return { bytes, mimeType, ext: extension(mimeType) || "png" };
}

/** Publish once. A retried repository append can reuse the same localized entries. */
export async function copyAgentAssets(
  storage: AgentPrivateAssets,
  agentId: string,
  entries: AgentAsset[],
  bytes: Uint8Array,
  context: ToolCallContext,
  asAvatar = false
) {
  const additions = {
    assets: entries.map((asset) => ({ ...asset, entryId: randomUUID() })),
    ...(asAvatar ? { icon: entries[0].path } : {}),
  };
  let offset = 0;
  const files = entries.map(({ path, size }) => {
    const item = { path, offset, size: size! };
    offset += item.size;
    return item;
  });
  const restored = await storage.restoreBytes(
    agentId,
    additions,
    files,
    bytes,
    context
  );
  return {
    ...applyAgentResourceChanges(additions, restored.changes),
    directory: restored.directory,
  };
}

export function appendAgentAssets(
  previous: ChatAgent,
  { assets, icon }: Awaited<ReturnType<typeof copyAgentAssets>>
): ChatAgent {
  return ensureAgentAssetEntryIds({
    ...previous,
    assets: [...(previous.assets ?? []), ...assets],
    ...(icon
      ? {
          icon,
          avatarHistory: [
            ...new Set([icon, ...(previous.avatarHistory ?? [])]),
          ],
        }
      : {}),
  });
}
