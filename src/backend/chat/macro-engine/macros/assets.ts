// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * 资产相关宏
 * 提供 {{assets}} 宏，用于向 LLM 注入可用的资产列表
 */

import type { MacroRegistry } from "../runtime/registry";
import {
  MacroPhase,
  MacroType,
  type MacroDefinition,
} from "../../../../shared/chat/macros/definitions";
import type { AgentAsset, AssetType } from "../../../../shared/agents/types";
import type { MacroContext } from "../../../../shared/chat/macros/context";
import {
  buildAgentAssetRef,
  effectiveAssetGroup,
  encodeAssetSegment,
} from "../../../../shared/agents/asset-refs";

const typeLabels: Record<AssetType, string> = {
  image: "图片",
  audio: "音频",
  video: "视频",
  file: "文件",
};

function compactNames(items: AgentAsset[]) {
  const names = items.map((asset) => encodeAssetSegment(asset.id));
  const lines: string[] = [];
  for (let i = 0; i < names.length; i += 16) {
    const row = names.slice(i, i + 16);
    lines.push(
      row.some((name) => /[、，,]/.test(name))
        ? JSON.stringify(row)
        : row.join("、")
    );
  }
  return lines.join("\n");
}

function listAssets(
  context: MacroContext,
  [filter, format]: string[] = []
): string {
  const { agent } = context;
  const empty = "No assets available for this agent.";
  if (!agent) return empty;
  const collection = agent.assetCollection;
  const queryGroup =
    !filter &&
    collection?.enabled &&
    agent.assetGroups?.some((g) => g.id === collection.group)
      ? collection.group
      : undefined;
  const sections = new Map<string, AgentAsset[]>();
  for (const asset of agent.assets ?? []) {
    if (!asset.id || !asset.path) continue;
    const group = effectiveAssetGroup(asset, agent);
    if ((filter && filter !== group) || group === queryGroup) continue;
    const header = `[self/${encodeAssetSegment(group)} · ${typeLabels[asset.type]}]`;
    const section = sections.get(header) ?? [];
    section.push(asset);
    sections.set(header, section);
  }
  const lines: string[] = [];
  const first = sections.values().next().value?.[0];
  if (first && format !== "full" && !context.assetList?.exampleShown) {
    const link = `[${encodeAssetSegment(first.id)}](${buildAgentAssetRef(first, agent)})`;
    lines.push(`引用示例：${first.type === "image" ? "!" : ""}${link}`);
    if (context.assetList) context.assetList.exampleShown = true;
  }
  for (const [header, items] of sections) {
    const body =
      format === "desc" || format === "full"
        ? items
            .map((asset) => {
              const name =
                format === "full"
                  ? buildAgentAssetRef(asset, agent)
                  : encodeAssetSegment(asset.id);
              return `- ${name}${asset.description ? `：${asset.description}` : ""}`;
            })
            .join("\n")
        : compactNames(items);
    lines.push(`${header}\n${body}`);
  }
  if (queryGroup) lines.push(`可查询：self/${encodeAssetSegment(queryGroup)}`);
  return (
    lines.join("\n\n") || (filter ? `No assets in group "${filter}".` : empty)
  );
}

export function registerAssetMacros(registry: MacroRegistry): void {
  const assetMacros: MacroDefinition[] = [
    {
      name: "asset_image",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description: "按分组和资产 ID 插入图片。当前角色缺少该图片时留空。",
      example: "{{asset_image::scenes::club}}",
      acceptsArgs: true,
      argCount: 2,
      priority: 100,
      supported: true,
      contextFree: false,
      execute: ({ agent }, args) => {
        const [group, id] = args ?? [];
        if (!agent || !group || !id) return "";
        // 保留只带原组名、未附分组定义的旧开场白。新引用使用有效组。
        const image = agent.assets?.find(
          (asset) =>
            asset.type === "image" &&
            asset.id === id &&
            asset.path &&
            (effectiveAssetGroup(asset, agent) === group ||
              asset.group === group)
        );
        if (!image) return "";
        const src = buildAgentAssetRef(image, agent);
        const alt = (image.description || id)
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        return `<img src="${src}" alt="${alt}" style="max-width:100%;height:auto" />`;
      },
    },
    {
      name: "assets",
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      description:
        "按分组和类型列出角色素材。第一参数选分组，第二参数选 compact（名称）、desc（描述）或 full（完整地址）。",
      example: "{{assets}}",
      acceptsArgs: true,
      argsOptional: true,
      perOccurrence: true,
      priority: 100,
      supported: true,
      contextFree: false,
      execute: listAssets,
    },
  ];
  registry.registerMany(assetMacros);
}
