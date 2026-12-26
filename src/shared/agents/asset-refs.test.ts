// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import {
  bindMessageAssets,
  exportMessageAssets,
  exportedAssetOwnerIds,
  resolveExportedAssets,
  resolveMessageAsset,
} from "./asset-bindings";
import type { ChatMessageNode } from "../chat/types/message";
import { textMessageParts } from "../chat/message-parts";
import type { AgentAsset } from "./types";
import {
  type AssetViewer,
  buildAgentAssetRef,
  buildLibraryAssetRef,
  ensureAgentAssetEntryIds,
  parseLibraryAssetRef,
  resolveAgentAssetRef,
  resolveOwnedAssetRef,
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

it("round-trips relative and short-code paths and matches only the original group and handle", () => {
  const asset = image("雨夜.v2/1 (%2F)#", "a/b");
  const owner = {
    id: "profile:a",
    shortId: "m7k3p9xa",
    assetGroups,
    assets: [asset],
  };
  const ref = buildLibraryAssetRef(asset, owner);
  expect(ref).toBe("aio-asset:/a%2Fb/雨夜.v2%2F1%20%28%252F%29%23");
  expect(parseLibraryAssetRef(new URL(ref).href)).toEqual({
    namespace: "self",
    group: "a/b",
    handle: asset.id,
  });
  expect(resolveOwnedAssetRef(ref, owner, [])).toEqual({ owner, asset });
  expect(
    resolveOwnedAssetRef("aio-asset:/a%2Fb/portrait.webp", owner, [], "message")
  ).toBeUndefined();
  expect(
    resolveOwnedAssetRef("aio-asset://a%2Fb/雨夜", owner, [])
  ).toBeUndefined();

  const viewer: AssetViewer = {
    id: "agent-a",
    assetLibraries: [{ agentId: owner.id, groupIds: ["a/b"] }],
  };
  const external = buildLibraryAssetRef(asset, owner, owner.shortId);
  expect(resolveOwnedAssetRef(external, viewer, [owner])).toEqual({
    owner,
    asset,
  });
  expect(
    resolveOwnedAssetRef<AssetViewer>(external, { id: viewer.id }, [owner])
  ).toBeUndefined();
  expect(
    resolveOwnedAssetRef(external, viewer, [owner, { ...owner, id: "public:" }])
  ).toBeUndefined();
});

it.each(["agent-asset://self/scenes/歪头", "aio-asset:/scenes/歪头"])(
  "keeps a user-role greeting bound to the authoring agent after a rename (%s)",
  (ref) => {
    const content = `![歪头](${ref})`;
    const node: ChatMessageNode = {
      id: "greeting",
      parentId: null,
      childrenIds: [],
      role: "user",
      status: "complete",
      timestamp: "",
      content: textMessageParts(content),
      metadata: { isGreeting: true, agentId: "author", userProfileId: "other" },
    };
    const asset = { ...image("歪头"), entryId: "original" };
    const agent = { id: "author", assetGroups, assets: [asset] };
    bindMessageAssets(node, agent);
    asset.id = "侧头";
    expect(
      exportMessageAssets(
        content,
        node.metadata,
        (id) => (id === agent.id ? agent : undefined),
        node.role
      )
    ).toBe("![歪头](agent-asset-entry://author/original)");
  }
);

it("binds and exports User images using the profile captured on the message", () => {
  const ref = "aio-asset:/scenes/歪头";
  const content = `![歪头](${ref})`;
  const node = {
    id: "msg",
    parentId: null,
    childrenIds: [],
    role: "user",
    status: "complete",
    timestamp: "",
    content: textMessageParts(content),
    metadata: { agentId: "agent-a", userProfileId: "original" },
  } satisfies ChatMessageNode;
  const asset = { ...image("歪头"), entryId: "entry-original" };
  const profile = { id: "profile:original", assetGroups, assets: [asset] };
  bindMessageAssets(node, profile);
  expect(node).toHaveProperty(["metadata", "assetBindings", ref], {
    agentId: "profile:original",
    entryId: "entry-original",
  });
  asset.id = "侧头";
  const exported = exportMessageAssets(
    content,
    node.metadata,
    (id) => (id === profile.id ? profile : undefined),
    node.role
  );
  expect(exported).toBe(
    "![歪头](agent-asset-entry://profile%3Aoriginal/entry-original)"
  );
  expect([...exportedAssetOwnerIds(exported)]).toEqual(["profile:original"]);
  expect(resolveExportedAssets(exported, (id, entry) => `${id}/${entry}`)).toBe(
    "![歪头](profile:original/entry-original)"
  );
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
