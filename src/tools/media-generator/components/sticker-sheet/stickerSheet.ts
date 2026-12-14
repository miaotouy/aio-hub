// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { restoreAgentPrivateAssets } from "@/tools/agent-manager/services/agentPrivateAssetClient";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { applyAgentResourceChanges } from "@/shared/agents/resource-references";
import type { AgentAsset } from "@/shared/agents/types";
import { writeFile, mkdir } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import {
  addMaterial,
  type Library,
} from "@/tools/llm-chat/components/materials/chatMaterials";

export interface SheetPiece {
  name: string;
  bytes: ArrayBuffer;
}
export async function savePieces(
  pieces: SheetPiece[],
  target:
    | Library
    | { kind: "export"; directory: string }
    | { kind: "agent"; id: string; group: string }
) {
  if (target.kind === "export") {
    const dir = await join(target.directory, "表情拼图-" + Date.now());
    await mkdir(dir);
    for (const { name, bytes } of pieces)
      await writeFile(await join(dir, name + ".png"), new Uint8Array(bytes), {
        createNew: true,
      });
    return "已导出到 " + dir;
  }
  if (target.kind !== "agent") {
    for (const { name, bytes } of pieces)
      await addMaterial(target, name + ".png", new Uint8Array(bytes));
    return (
      "已保存到" + (target.kind === "public" ? "公共图库" : "用户档案图库")
    );
  }
  const store = useAgentStore();
  const agent = store.getAgentById(target.id);
  if (!agent) throw Error("请先选择智能体");
  const names = new Set(agent.assets?.map((asset) => asset.id));
  const files: Record<string, ArrayBuffer> = {};
  const assets: AgentAsset[] = pieces.map(({ name, bytes }) => {
    if (names.has(name))
      throw Error("角色已有同名素材：" + name + "，请修改名称");
    const filename = name + ".png";
    files[filename] = bytes;
    return {
      id: name,
      filename,
      path: filename,
      type: "image",
      mimeType: "image/png",
      group: target.group,
      usage: "inline",
      size: bytes.byteLength,
    };
  });
  const restored = await restoreAgentPrivateAssets(agent.id, { assets }, files);
  const localized = applyAgentResourceChanges({ assets }, restored.changes);
  if (
    !restored.directory ||
    localized.assets.some((asset) => !asset.path.startsWith("assets/"))
  )
    throw Error("角色图片导入未完成，请检查素材目录");
  await store.saveAgentDraft(agent.id, (current) => {
    if (current.assets?.some((asset) => !!files[asset.id + ".png"]))
      throw Error("角色素材已更新，请检查重复名称");
    const groups = current.assetGroups ?? [];
    const group = target.group;
    return {
      assets: [...(current.assets ?? []), ...localized.assets],
      ...(group !== "default" && !groups.some((g) => g.id === group)
        ? { assetGroups: [...groups, { id: group, displayName: group }] }
        : {}),
    };
  });
  return "已导入 " + agent.name + " 的素材库";
}
