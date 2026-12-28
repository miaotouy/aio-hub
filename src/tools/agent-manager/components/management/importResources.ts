// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ChatAgent, AssetGroup } from "@/shared/agents/types";

interface ResourceRow {
  name: string;
  path: string;
  filename: string;
  description?: string;
  thumbnail?: string;
  group: string;
}

interface ResourceGroup {
  name: string;
  description?: string;
  icon?: string;
  emoji?: string;
  rows: ResourceRow[];
}

export function buildImportResources(
  agent: Pick<ChatAgent, "assets" | "assetGroups" | "icon" | "avatarHistory">,
  files: Record<string, ArrayBuffer>
) {
  const remaining = new Set(Object.keys(files));
  // Match the package reader's relative paths, including legacy short names.
  function resolve(value?: string) {
    if (typeof value !== "string" || !value) return;
    const path = value.replace(/\\/g, "/");
    return [path, `assets/${path}`].find((key) => Object.hasOwn(files, key));
  }

  const groups = new Map<string, ResourceGroup>();
  const configured: AssetGroup[] = Array.isArray(agent.assetGroups)
    ? agent.assetGroups.filter((g) => g?.id && g.id !== "default")
    : [];
  for (const group of configured.sort(
    (a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)
  )) {
    const icon = resolve(group.icon);
    if (icon) remaining.delete(icon);
    groups.set(group.id, {
      name: group.displayName || group.id,
      description: group.description,
      icon,
      emoji: group.icon && !/[/:.\\]/.test(group.icon) ? group.icon : undefined,
      rows: [],
    });
  }

  const ungrouped: ResourceGroup = { name: "未分组", rows: [] };
  const counts = { image: 0, audio: 0, video: 0, file: 0 };
  for (const asset of Array.isArray(agent.assets) ? agent.assets : []) {
    if (typeof asset?.path !== "string" || !asset.path) continue;
    counts[Object.hasOwn(counts, asset.type) ? asset.type : "file"]++;
    const group = groups.get(asset.group ?? "") ?? ungrouped;
    const path = resolve(asset.path) ?? asset.path;
    const thumbnail = resolve(asset.thumbnailPath);
    remaining.delete(path);
    if (thumbnail) remaining.delete(thumbnail);
    const filename = asset.filename || path.split("/").pop() || path;
    group.rows.push({
      name: asset.id || filename,
      filename,
      description: asset.description,
      path,
      thumbnail,
      group: group.name,
    });
  }

  const sections = [...groups.values()];
  if (ungrouped.rows.length) sections.push(ungrouped);
  const showGroups = sections.length > 0;
  if (remaining.size) {
    const avatar = resolve(agent.icon);
    const history = new Set(
      Array.isArray(agent.avatarHistory) ? agent.avatarHistory.map(resolve) : []
    );
    const name = "其他文件";
    sections.push({
      name,
      rows: [...remaining].map((path) => ({
        path,
        name:
          path === avatar ? "当前头像" : history.has(path) ? "历史头像" : path,
        filename: path.split("/").pop() || path,
        group: name,
      })),
    });
  }
  const rows = sections.flatMap((section) => section.rows);
  const summary = [
    counts.image && `${counts.image} 张图片`,
    counts.audio && `${counts.audio} 段音频`,
    counts.video && `${counts.video} 段视频`,
    counts.file && `${counts.file} 个文件`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { sections, rows, showGroups, summary };
}
