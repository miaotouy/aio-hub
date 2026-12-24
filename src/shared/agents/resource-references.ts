// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { agentModuleContributions } from "./module-contributions";

/** Compare private paths with avatar and module URLs before recycling a file. */
export function agentResourceKey(agentId: string) {
  const appdataPrefixes = ["agent-manager", "llm-chat"].map(
    (tool) => `appdata://${tool}/agents/${agentId.toLowerCase()}/`
  );
  return (path: string) => {
    const normalized = path.trim().replace(/\\/g, "/").toLowerCase();
    const prefix = appdataPrefixes.find((base) => normalized.startsWith(base));
    return prefix
      ? normalized.slice(prefix.length).split("?", 1)[0]
      : normalized;
  };
}

/** Explicit resource slots only; prompts, descriptions and extension data remain opaque. */
export interface AgentResourceChange {
  slot: string;
  expected: string;
  value: string;
}
interface Reference {
  slot: string;
  value: string;
  avatar: boolean;
  set(value: string): void;
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function agentResourceReferences(source: object): Reference[] {
  const result: Reference[] = [];
  const add = (
    owner: Record<string, unknown> | unknown[],
    key: string | number,
    slot: string,
    avatar: boolean
  ) => {
    const value = (owner as Record<string, unknown>)[key];
    if (typeof value === "string" && value) {
      if (result.length >= 8192) throw Error("导入资产引用较多，请先精简资源");
      result.push({
        slot,
        value,
        avatar,
        set: (next) => {
          (owner as Record<string, unknown>)[key] = next;
        },
      });
    }
  };
  if (!record(source)) return result;
  add(source, "icon", "icon", true);
  if (Array.isArray(source.avatarHistory))
    source.avatarHistory.forEach((_, index) =>
      add(
        source.avatarHistory as unknown[],
        index,
        "avatarHistory." + index,
        true
      )
    );
  if (Array.isArray(source.assetGroups))
    source.assetGroups.forEach((group, index) => {
      if (record(group))
        add(group, "icon", "assetGroups." + index + ".icon", true);
    });
  if (Array.isArray(source.assets))
    source.assets.forEach((asset, index) => {
      if (record(asset)) {
        add(asset, "path", "assets." + index + ".path", false);
        add(
          asset,
          "thumbnailPath",
          "assets." + index + ".thumbnailPath",
          false
        );
      }
    });
  if (record(source.moduleConfig))
    for (const { moduleId, exchange } of agentModuleContributions) {
      const config = source.moduleConfig[moduleId];
      if (!exchange || !record(config)) continue;
      for (const [key, mode] of Object.entries(exchange.fields))
        if (mode === "resource")
          add(config, key, `moduleConfig.${moduleId}.${key}`, false);
    }
  return result;
}
export function applyAgentResourceChanges<T extends object>(
  source: T,
  changes: readonly AgentResourceChange[]
): T {
  const copy = JSON.parse(JSON.stringify(source)) as T;
  const slots = new Map(
    agentResourceReferences(copy).map((ref) => [ref.slot, ref])
  );
  const seen = new Set<string>();
  for (const change of changes) {
    const ref = slots.get(change.slot);
    if (
      !ref ||
      seen.has(change.slot) ||
      ref.value !== change.expected ||
      typeof change.value !== "string"
    )
      throw Error("资产引用已变化，请重新导入");
    seen.add(change.slot);
    ref.set(change.value);
  }
  return copy;
}
