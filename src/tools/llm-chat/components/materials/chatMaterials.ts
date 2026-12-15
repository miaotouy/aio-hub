// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import type { ChatAgent } from "@/shared/agents/types";
import { convertFileSrc } from "@/platform/native/core";
import {
  readDir,
  readFile,
  writeFile,
  exists,
  mkdir,
  remove,
} from "@/platform/native/fs";
import { join, basename } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { getAgentPrivateAssetPath } from "@/tools/agent-manager/services/agentPrivateAssetClient";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";

export type Library = { kind: "public" } | { kind: "profile"; id: string };
export interface Material {
  path: string;
  src: string;
  name: string;
  group?: string;
}
export const imageFilters = [
  {
    name: "图片",
    extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"],
  },
];
export function useMaterialOwners() {
  const { currentAgentId } = useLlmChatUiState();
  const agents = useAgentStore(),
    profiles = useUserProfileStore();
  const agent = computed(() =>
    currentAgentId.value ? agents.getAgentById(currentAgentId.value) : undefined
  );
  const profile = computed(() =>
    profiles.getEffectiveProfile(agent.value?.userProfileId)
  );
  return { agent, profile };
}
async function directory(owner: Library) {
  return join(
    await getAppConfigDir(),
    "llm-chat",
    "materials",
    owner.kind === "public"
      ? "public"
      : "profile-" + encodeURIComponent(owner.id)
  );
}
// 目录本身就是图库；每张图单独存放，多个窗口可同时添加。
const filePattern = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
export async function listMaterials(owner: Library) {
  const root = await directory(owner);
  if (!(await exists(root))) return [];
  const files = (await readDir(root)).filter(
    (entry) => entry.isFile && !entry.isSymlink && filePattern.test(entry.name)
  );
  return Promise.all(
    files.map(async (entry) => {
      const path = await join(root, entry.name);
      return { path, name: entry.name, src: convertFileSrc(path) };
    })
  );
}
export async function addMaterial(
  owner: Library,
  name: string,
  bytes: Uint8Array
) {
  const root = await directory(owner);
  const filename = (await basename(name))
    .replace(/[<>:"|?*\\/]/g, "_")
    .slice(-100);
  if (!filePattern.test(filename)) throw Error("请选择支持的图片格式");
  await mkdir(root, { recursive: true });
  const ext = filename.lastIndexOf(".");
  let path = await join(root, filename);
  for (let i = 2; await exists(path); i++)
    path = await join(
      root,
      filename.slice(0, ext) + " (" + i + ")" + filename.slice(ext)
    );
  await writeFile(path, bytes, { createNew: true });
}
export async function removeMaterial(owner: Library, path: string) {
  const name = await basename(path);
  if (
    !filePattern.test(name) ||
    path !== (await join(await directory(owner), name))
  )
    throw Error("素材已切换，请刷新图库");
  await remove(path);
}
export async function importMaterials(owner: Library, paths: string[]) {
  for (const path of paths)
    await addMaterial(owner, path, await readFile(path));
}
export async function listAgentImages(agent: ChatAgent): Promise<Material[]> {
  const groups = new Map(agent.assetGroups?.map((g) => [g.id, g.displayName]));
  return Promise.all(
    (agent.assets ?? [])
      .filter((a) => a.type === "image")
      .map(async (asset) => {
        const path = await getAgentPrivateAssetPath(agent.id, asset.path);
        return {
          path,
          name: asset.id,
          group:
            asset.group && asset.group !== "default"
              ? (groups.get(asset.group) ?? asset.group)
              : undefined,
          src: convertFileSrc(path),
        };
      })
  );
}
