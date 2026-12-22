// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatAgent } from "@/shared/agents/types";

export interface LobbyGroup {
  id: string;
  name: string;
  agentIds: string[];
}
export interface LobbyPreferences {
  skin: "hall" | "desk";
  sort: "recent" | "name";
  pinnedIds: string[];
  groups: LobbyGroup[];
  collapsedIds: string[];
}

const builtinIds = new Set(["pinned", "ungrouped", "results"]);
export function lobbyPreferences(
  raw: Partial<LobbyPreferences> = {}
): LobbyPreferences {
  const ids = (list: unknown): string[] =>
    Array.isArray(list)
      ? [
          ...new Set(
            list.filter((id): id is string => typeof id === "string" && !!id)
          ),
        ]
      : [];
  const seen = new Set(builtinIds);
  const groups: LobbyGroup[] = [];
  if (Array.isArray(raw.groups)) {
    for (const group of raw.groups) {
      if (
        typeof group?.id !== "string" ||
        !group.id ||
        seen.has(group.id) ||
        typeof group.name !== "string" ||
        !group.name.trim()
      )
        continue;
      seen.add(group.id);
      groups.push({
        id: group.id,
        name: group.name.trim(),
        agentIds: ids(group.agentIds),
      });
    }
  }
  return {
    skin: raw.skin === "desk" ? "desk" : "hall",
    sort: raw.sort === "name" ? "name" : "recent",
    pinnedIds: ids(raw.pinnedIds),
    groups,
    collapsedIds: ids(raw.collapsedIds),
  };
}

export function moveToGroup(
  groups: LobbyGroup[],
  agentId: string,
  target: string
) {
  return groups.map((group) => {
    const agentIds = group.agentIds.filter((id) => id !== agentId);
    if (group.id === target) agentIds.push(agentId);
    return { ...group, agentIds };
  });
}

export function removeGroup(prefs: LobbyPreferences, id: string) {
  return {
    groups: prefs.groups.filter((group) => group.id !== id),
    collapsedIds: prefs.collapsedIds.filter((key) => key !== id),
  };
}

export function toggleId(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((key) => key !== id) : [...ids, id];
}

export function swap<T>(items: T[], a: number, b: number) {
  const result = [...items];
  [result[a], result[b]] = [result[b], result[a]];
  return result;
}

type Summary = Pick<
  ChatAgent,
  | "id"
  | "shortId"
  | "name"
  | "displayName"
  | "description"
  | "category"
  | "agentVersion"
>;
interface Section<T> {
  id: string;
  kind: "pinned" | "custom" | "ungrouped" | "results";
  name: string;
  collapsed: boolean;
  agents: T[];
}

export function projectLobby<T extends Summary>(
  recent: readonly T[],
  prefs: LobbyPreferences,
  search: string,
  category: string
) {
  const byId = new Map<string, T>();
  for (const agent of recent)
    if (!byId.has(agent.id)) byId.set(agent.id, agent);
  const agents = [...byId.values()];
  if (prefs.sort === "name") {
    const collator = new Intl.Collator("zh-CN", { numeric: true });
    agents.sort((a, b) =>
      collator.compare(a.displayName || a.name, b.displayName || b.name)
    );
  }
  const pinned = new Map<string, T>();
  for (const id of prefs.pinnedIds) {
    const agent = byId.get(id);
    if (agent) pinned.set(id, agent);
  }
  const sections: Section<T>[] = [];
  const query = search.trim().toLowerCase();
  if (query || category) {
    const matches = agents.filter(
      (agent) =>
        (!category || agent.category === category) &&
        (!query ||
          [
            agent.name,
            agent.shortId,
            agent.displayName,
            agent.description,
            agent.agentVersion,
          ].some((value) => value?.toLowerCase().includes(query)))
    );
    if (matches.length)
      sections.push({
        id: "results",
        kind: "results",
        name: "筛选结果",
        collapsed: false,
        agents: matches,
      });
    return { sections, pinned };
  }

  const collapsed = new Set(prefs.collapsedIds);
  function add(
    id: string,
    kind: Section<T>["kind"],
    name: string,
    agents: T[] = []
  ) {
    sections.push({ id, kind, name, agents, collapsed: collapsed.has(id) });
    return agents;
  }
  add("pinned", "pinned", "已固定", [...pinned.values()]);
  const membership = new Map<string, T[]>();
  for (const group of prefs.groups) {
    const items = add(group.id, "custom", group.name);
    for (const id of group.agentIds)
      if (!membership.has(id)) membership.set(id, items);
  }
  const rest = add(
    "ungrouped",
    "ungrouped",
    prefs.groups.length || pinned.size ? "未分组" : "全部智能体"
  );
  for (const agent of agents) {
    if (!pinned.has(agent.id)) (membership.get(agent.id) ?? rest).push(agent);
  }
  return {
    sections: sections.filter((section) => section.agents.length),
    pinned,
  };
}
