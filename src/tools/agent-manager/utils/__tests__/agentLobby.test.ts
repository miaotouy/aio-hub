// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AgentCategory } from "@/shared/agents/types";
import {
  lobbyPreferences,
  moveToGroup,
  projectLobby,
  removeGroup,
  toggleId,
  type LobbyPreferences,
} from "../agentLobby";

const agents = Object.freeze(
  [
    {
      id: "A",
      name: "test",
      displayName: "Zulu",
      category: AgentCategory.Expert,
      agentVersion: "RC1",
    },
    {
      id: "B",
      name: "beta",
      description: "TEST",
      category: AgentCategory.Expert,
    },
    { id: "C", name: "alpha" },
    { id: "D", name: "beta" },
  ].map((agent) => Object.freeze({ ...agent, repositoryRevision: 5 }))
);
function sections(prefs: LobbyPreferences, query = "", category = "") {
  return projectLobby(agents, prefs, query, category).sections.map(
    (section) => [
      section.id,
      section.collapsed,
      section.agents.map((a) => a.id).join(""),
    ]
  );
}

describe("桌面大厅投影", () => {
  it("固定从原组扣除，筛选临时展开，取消固定及删除组均保留角色", () => {
    const prefs = lobbyPreferences({
      groups: [{ id: "G", name: "开发", agentIds: ["A", "B"] }],
      pinnedIds: ["B", "C"],
    });
    expect(sections(prefs)).toEqual([
      ["pinned", false, "BC"],
      ["G", false, "A"],
      ["ungrouped", false, "D"],
    ]);
    prefs.collapsedIds = ["G"];
    expect(sections(prefs, " Test ")).toEqual([["results", false, "AB"]]);
    expect(sections(prefs)[1]).toEqual(["G", true, "A"]);
    prefs.pinnedIds = toggleId(prefs.pinnedIds, "B");
    prefs.collapsedIds = toggleId(prefs.collapsedIds, "G");
    expect(sections(prefs)[1]).toEqual(["G", false, "AB"]);
    expect(sections({ ...prefs, ...removeGroup(prefs, "G") })).toEqual([
      ["pinned", false, "C"],
      ["ungrouped", false, "ABD"],
    ]);
  });
  it("名称排序只作用于普通分区和结果，版本及显示名与分类取交集", () => {
    const prefs = lobbyPreferences({
      sort: "name",
      pinnedIds: ["A", "C"],
      collapsedIds: ["pinned"],
    });
    expect(sections(prefs)).toEqual([
      ["pinned", true, "AC"],
      ["ungrouped", false, "BD"],
    ]);
    expect(sections(prefs, "", AgentCategory.Expert)).toEqual([
      ["results", false, "BA"],
    ]);
    expect(sections(prefs, "rc1", AgentCategory.Expert)).toEqual([
      ["results", false, "A"],
    ]);
    expect(sections(prefs, "zulu", AgentCategory.Other)).toEqual([]);
    expect(sections(prefs, "zulu")).toEqual([["results", false, "A"]]);
    expect(sections(lobbyPreferences())).toEqual([
      ["ungrouped", false, "ABCD"],
    ]);
  });
  it("移组只改归属，缺失、重复 ID 和空列表不会破坏原固定顺序", () => {
    const prefs = lobbyPreferences({
      pinnedIds: ["C", "B", "D"],
      groups: [
        { id: "G", name: "一", agentIds: ["B", "A"] },
        { id: "H", name: "二", agentIds: ["A"] },
      ],
    });
    prefs.groups = moveToGroup(prefs.groups, "B", "H");
    expect(projectLobby([], prefs, "", "").sections).toEqual([]);
    const partial = projectLobby(
      [...agents.slice(0, 3), agents[0]],
      prefs,
      "",
      ""
    );
    expect(partial.sections.flatMap((s) => s.agents.map((a) => a.id))).toEqual([
      "C",
      "B",
      "A",
    ]);
    expect(sections(prefs)[0]).toEqual(["pinned", false, "CBD"]);
    expect(sections({ ...prefs, pinnedIds: [] })).toEqual([
      ["G", false, "A"],
      ["H", false, "B"],
      ["ungrouped", false, "CD"],
    ]);
  });
});
