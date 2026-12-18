// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { assetGroupIdIssue } from "@/shared/agents/assetGroupId";
import { restoreAgentPrivateAssets } from "@/tools/agent-manager/services/agentPrivateAssetClient";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { applyAgentResourceChanges } from "@/shared/agents/resource-references";
import type { AgentAsset, AssetGroup } from "@/shared/agents/types";
import { writeFile, mkdir } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { addMaterial, type Library } from "@/services/imageLibrary";

export interface SheetPiece {
  name: string;
  key: string;
  bytes: ArrayBuffer;
}
export type SheetTarget =
  | Library
  | { kind: "export"; directory: string }
  | { kind: "agent"; id: string; group: string; createGroup?: boolean };

export function groupProblem(
  groups: AssetGroup[] = [],
  group: string,
  create: boolean
) {
  if (group === "default" && !create) return "";
  if (create) {
    const issue = assetGroupIdIssue(group);
    if (issue) return issue;
  }
  const exists = groups.some((item) => item.id === group);
  if (create ? exists || group === "default" : !exists)
    return "素材分组已变更，请重新选择";
  return "";
}

export interface SaveProgress {
  completed: Set<string>;
  folder?: string;
}
export async function savePieces(
  pieces: SheetPiece[],
  target: SheetTarget,
  progress: SaveProgress
) {
  if (target.kind === "export") {
    const dir =
      progress.folder ??
      (await join(target.directory, "表情拼图-" + Date.now()));
    if (!progress.folder) {
      await mkdir(dir);
      progress.folder = dir;
    }
    for (const { name, bytes, key } of pieces) {
      await writeFile(await join(dir, name + ".png"), new Uint8Array(bytes), {
        createNew: true,
      });
      progress.completed.add(key);
    }
    return "已导出到 " + dir;
  }
  if (target.kind !== "agent") {
    let library = "Chat 公共图库";
    if (target.kind === "profile") {
      const profile = useUserProfileStore().getProfileById(target.id);
      if (!profile) throw Error("目标用户已删除，请重新选择");
      library = `${profile.displayName || profile.name} 的用户资产`;
    }
    for (const { name, bytes, key } of pieces) {
      await addMaterial(target, name + ".png", new Uint8Array(bytes));
      progress.completed.add(key);
    }
    return "已保存到 " + library;
  }
  const store = useAgentStore();
  const agent = store.getAgentById(target.id);
  if (!agent) throw Error("目标角色已删除，请重新选择");
  const { group, createGroup = false } = target;
  // 编码和写入私有文件期间，其他窗口也可能修改分组。
  function checkGroup(groups?: AssetGroup[]) {
    const problem = groupProblem(groups, group, createGroup);
    if (problem) throw Error(problem);
  }
  checkGroup(agent.assetGroups);
  const names = new Set(agent.assets?.map((asset) => asset.id.toLowerCase()));
  const requested = new Set(pieces.map((piece) => piece.name.toLowerCase()));
  let renamed = 0;
  const files: Record<string, ArrayBuffer> = {};
  const assets: AgentAsset[] = pieces.map(({ name, bytes }) => {
    if (names.has(name.toLowerCase())) {
      const original = name;
      let index = 2;
      do {
        const suffix = "_" + index++;
        name =
          Array.from(original)
            .slice(0, 80 - suffix.length)
            .join("") + suffix;
      } while (
        names.has(name.toLowerCase()) ||
        requested.has(name.toLowerCase())
      );
      renamed++;
    }
    names.add(name.toLowerCase());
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
    const incoming = new Set(
      localized.assets.map((asset) => asset.id.toLowerCase())
    );
    if (current.assets?.some((asset) => incoming.has(asset.id.toLowerCase())))
      throw Error("角色素材已更新，请检查重复名称");
    const groups = current.assetGroups ?? [];
    checkGroup(groups);
    return {
      assets: [...(current.assets ?? []), ...localized.assets],
      ...(createGroup
        ? { assetGroups: [...groups, { id: group, displayName: group }] }
        : {}),
    };
  });
  return (
    "已导入 " +
    (agent.displayName || agent.name) +
    " 的素材库" +
    (renamed ? `，${renamed} 张同名图片已追加序号` : "")
  );
}
