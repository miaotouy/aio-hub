// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from "node:util";
import { changedAgentFields } from "../../shared/agents/config-merge";
import { migrateAgent } from "../../shared/agents/migration";
import type { ChatAgent } from "../../shared/agents/types";

// File editors can change prose, generation settings and asset descriptions in place.
// Binding a new channel, tool, private resource or executable hook requires review.
const automatic = new Set([
  "name",
  "displayName",
  "description",
  "category",
  "tags",
  "agentVersion",
  "presetMessages",
  "presetGroups",
  "presetSources",
  "displayPresetCount",
  "greetings",
  "defaultGreetingId",
  "parameters",
  "visualGuideline",
]);
const assetSources = (agent: ChatAgent) =>
  agent.assets?.map(({ description: _description, ...source }) => source);

export function acceptsFileEdit(previous: ChatAgent, next: ChatAgent) {
  if (
    next.shortId !== previous.shortId ||
    next.createdAt !== previous.createdAt
  )
    return false;
  const keys = changedAgentFields(previous, next);
  if (
    keys.includes("assets") &&
    (!isDeepStrictEqual(previous.assetGroups, next.assetGroups) ||
      !isDeepStrictEqual(assetSources(previous), assetSources(next)))
  )
    return false;
  return keys.every(
    (key) => automatic.has(key) || key === "assets" || key === "assetGroups"
  );
}

const permissions = {
  toolCallConfig: "工具权限与自动批准",
  extensionConfig: "扩展能力",
  subAgentConfig: "子智能体",
  assetLibraries: "素材库授权",
  assetCollection: "自主收藏",
  knowledgeAccess: "知识库访问",
  moduleConfig: "模块配置",
  recallConfig: "记忆访问",
} as const;
export function permissionChanges(previous: ChatAgent, next: ChatAgent) {
  // Compare effective defaults, so an old file with omitted defaults does not prompt.
  const before = structuredClone(previous);
  migrateAgent(before);
  return (Object.keys(permissions) as (keyof typeof permissions)[])
    .filter((key) => !isDeepStrictEqual(before[key], next[key]))
    .map((key) => permissions[key]);
}
