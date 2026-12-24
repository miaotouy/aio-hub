// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { resolveMessageAsset } from "./asset-bindings";
import type { AgentAsset } from "./types";
import {
  type AssetViewer,
  buildAgentAssetRef,
  ensureAgentAssetEntryIds,
  resolveAgentAssetRef,
} from "./asset-refs";

function image(id: string, group = "scenes"): AgentAsset {
  return {
    id,
    group,
    filename: "portrait.webp",
    path: "assets/portrait.webp",
    type: "image",
  };
}
const assetGroups = ["scenes", "self", "a/b"].map((id) => ({
  id,
  displayName: id,
}));

it("round-trips literal slashes, percent escapes and Markdown boundaries in a readable ref", () => {
  const asset = image("雨夜.v2/1 (%2F)#", "a/b");
  const agent = { assetGroups, assets: [asset] };
  const ref = buildAgentAssetRef(asset, agent);
  expect(ref).toBe("agent-asset://self/a%2Fb/雨夜.v2%2F1%20%28%252F%29%23");
  expect(resolveAgentAssetRef(ref, agent)).toBe(asset);
});

it("keeps self refs strict and prefers a complete handle before a known suffix", () => {
  const assets = [
    image("雨夜"),
    image("雨夜.png"),
    image("雨夜.v2"),
    image("失效", "removed"),
  ];
  const agent = { assetGroups, assets };
  const resolve = (path: string) =>
    resolveAgentAssetRef(`agent-asset://${path}`, agent);
  expect(resolve("self/scenes/雨夜.png")).toBe(assets[1]);
  expect(resolve("self/scenes/雨夜.v2.WEBP")).toBe(assets[2]);
  expect(resolve("self/default/失效")).toBe(assets[3]);
  for (const path of [
    "self/removed/失效",
    "self/self/雨夜",
    "other/scenes/雨夜",
    "self/scenes/雨夜.v3",
    "self/scenes/portrait.webp",
    "self/scenes/雨夜%",
    "self/scenes/雨夜/1",
    "self//雨夜",
  ]) {
    expect(resolve(path), path).toBeUndefined();
  }
});

it("retains old group self, filename, fuzzy and cross-group exact fallbacks", () => {
  const asset = image("歪头", "self");
  const agent = { assetGroups, assets: [asset] };
  for (const path of [
    "self/portrait.webp",
    "self/歪头看.png",
    "portrait",
    "歪头看",
    "scenes/歪头.webp",
  ]) {
    expect(resolveAgentAssetRef(`agent-asset://${path}`, agent), path).toBe(
      asset
    );
  }
});

it("recovers stale message bindings by filename and cross-group name before fuzzy matching", () => {
  const ref = "agent-asset://self/scenes/检查清单.png";
  const bindings = { [ref]: { agentId: "author", entryId: "retired" } };
  const similar = image("检查清单中");
  const moved = image("检查清单", "self");
  const renamed = { ...image("新名字"), filename: "检查清单.webp" };
  const resolve = (assets: AgentAsset[]) =>
    resolveMessageAsset(ref, { id: "author", assetGroups, assets }, bindings)
      ?.asset;
  expect(resolve([similar, moved, renamed])).toBe(renamed);
  expect(resolve([similar, moved])).toBe(moved);
  expect(resolve([similar])).toBe(similar);
  expect(resolve([image("检查清单中", "self")])).toBeUndefined();
});

it("limits message recovery to the original library and its readable groups", () => {
  const ref = "agent-asset://k7m3x9pa/scenes/喝水";
  const bindings = { [ref]: { agentId: "library", entryId: "old" } };
  const viewer: AssetViewer = {
    id: "author",
    assetLibraries: ["library", "other"].map((agentId) => ({
      agentId,
      groupIds: ["scenes"],
    })),
  };
  const visible = image("喝水中");
  const owner = {
    id: "library",
    shortId: "k7m3x9pa",
    assetGroups,
    assets: [image("喝水", "self"), visible],
  };
  expect(resolveMessageAsset(ref, viewer, bindings, [owner])?.asset).toBe(
    visible
  );
  expect(
    resolveMessageAsset(ref, viewer, bindings, [{ ...owner, id: "other" }])
  ).toBeUndefined();
  expect(
    resolveMessageAsset<AssetViewer>(
      ref,
      { ...viewer, assetLibraries: [] },
      bindings,
      [owner]
    )
  ).toBeUndefined();
});

it("keeps old entry identities stable across reload, rename and moves, and repairs duplicates", () => {
  const load = (id: string) =>
    ensureAgentAssetEntryIds({ id, assets: [image("歪头")] });
  const agent = load("agent-1");
  const entry = agent.assets[0];
  const initial = entry.entryId;
  expect(initial).toBeTruthy();
  expect(load("agent-1").assets[0].entryId).toBe(initial);
  expect(load("agent-2").assets[0].entryId).not.toBe(initial);
  Object.assign(entry, { id: "侧头", group: "self" });
  agent.assets.push({ ...entry, id: "歪头" });
  ensureAgentAssetEntryIds(agent);
  expect(entry.entryId).toBe(initial);
  expect(agent.assets[1].entryId).toBeTruthy();
  expect(agent.assets[1].entryId).not.toBe(initial);
});
