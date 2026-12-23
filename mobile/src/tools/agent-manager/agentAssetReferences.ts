import {
  normalizeAgentAttachmentRefs,
  normalizeRelativePath,
  resolveAgentAttachmentRef,
} from "@/tools/llm-chat/core/context-utils/preset-attachment-resolver";
import type { AgentAsset } from "./types/agent";

export function referencesAgentAsset(
  attachment: unknown,
  asset: AgentAsset,
  assets: AgentAsset[]
): boolean {
  const [ref] = normalizeAgentAttachmentRefs([attachment]);
  if (!ref) return false;
  const byId = assets.find((item) => item.id === ref.assetId);
  if (byId) return byId.id === asset.id;

  const path = normalizeRelativePath(asset.path);
  if (resolveAgentAttachmentRef(ref, assets)?.path !== path) return false;

  // 旧记录可能共用一个文件，沿用仍能解析到该文件的路径或文件名引用。
  const remaining = assets.filter((item) => item.id !== asset.id);
  return !(
    remaining.some((item) => normalizeRelativePath(item.path) === path) &&
    resolveAgentAttachmentRef(ref, remaining)?.path === path
  );
}
