// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { changedAgentFields, mergeAgentConfig } from "./config-merge";

it("reports changed JSON fields and their missing companions for a partial write", () => {
  const base = {
    profileId: "profile",
    description: "remove",
    parameters: { topP: 1, temperature: 0.5 },
    shortId: "before",
    repositoryRevision: 1,
  };
  const draft = {
    profileId: "new-profile",
    parameters: { temperature: 0.5, topP: 1 },
    shortId: "after",
    repositoryRevision: 2,
    presetMessages: [{ id: "one" }],
  };
  expect(changedAgentFields(base, draft)).toEqual([
    "profileId",
    "modelId",
    "description",
    "presetMessages",
    "presetGroups",
    "presetSources",
  ]);
});

it("keeps the model binding together and takes repository metadata from latest", () => {
  const base = {
    id: "agent",
    shortId: "old",
    createdAt: "old",
    lastUsedAt: "old",
    repositoryRevision: 1,
    profileId: "profile",
    modelId: "model",
  };
  const draft = { ...base, profileId: "mine", shortId: "draft" };
  const latest = {
    ...base,
    id: "new-agent",
    shortId: "remote",
    createdAt: "new",
    lastUsedAt: "new",
    repositoryRevision: 2,
    modelId: "remote-model",
  };
  expect(mergeAgentConfig(base, draft, latest)).toEqual({
    merged: { ...latest, profileId: "mine", modelId: "model" },
    differences: [
      {
        key: "profileId",
        mine: "mine",
        latest: "profile",
        conflict: true,
        local: true,
      },
      {
        key: "modelId",
        mine: "model",
        latest: "remote-model",
        conflict: true,
        local: true,
      },
    ],
    overlaps: true,
  });
});

it("merges JSON keys and keeps only overlapping changes on the draft side", () => {
  const base = {
    description: "remove this",
    parameters: { temperature: 0.5, topP: 1, stop: ["stop"] },
    toolCallConfig: {
      toolToggles: { a: false, b: false, obsolete: true },
      methodToggles: { a_read: false, a_write: false },
    },
  };
  const draft = {
    parameters: { temperature: 0.8, topP: 1 },
    toolCallConfig: {
      toolToggles: { a: true, b: false },
      methodToggles: { a_read: true, a_write: false },
    },
  };
  const latest = {
    ...base,
    parameters: { temperature: 0.2, topP: 0.7, stop: ["remote stop"] },
    toolCallConfig: {
      toolToggles: { a: false, b: true, obsolete: true },
      methodToggles: { a_read: false, a_write: true },
    },
  };
  const result = mergeAgentConfig(base, draft, latest);
  expect(result.merged).toEqual({
    parameters: { temperature: 0.8, topP: 0.7 },
    toolCallConfig: {
      toolToggles: { a: true, b: true },
      methodToggles: { a_read: true, a_write: true },
    },
  });
  expect(Object.keys(result.merged)).not.toContain("description");
  expect(result.overlaps).toBe(true);
  expect(result.differences).toEqual([
    {
      key: "description",
      mine: undefined,
      latest: "remove this",
      conflict: false,
      local: true,
    },
    {
      key: "parameters",
      mine: draft.parameters,
      latest: latest.parameters,
      conflict: true,
      local: true,
    },
    {
      key: "toolCallConfig",
      mine: draft.toolCallConfig,
      latest: latest.toolCallConfig,
      conflict: false,
      local: true,
    },
  ]);
});

it("combines independent parameter toggles without re-enabling a disabled setting", () => {
  const result = mergeAgentConfig(
    { parameters: { enabledParameters: ["maxTokens"] } },
    { parameters: { enabledParameters: ["temperature"] } },
    { parameters: { enabledParameters: ["maxTokens", "topP"] } }
  );
  expect(result.overlaps).toBe(false);
  expect(result.merged.parameters.enabledParameters).toEqual([
    "topP",
    "temperature",
  ]);
});

it("merges independent asset and message entries by their stable identities", () => {
  const first = { entryId: "one", id: "handle", description: "before" };
  const second = { entryId: "two", id: "other", description: "before" };
  const added = { entryId: "three", id: "added", description: "new" };
  const a = { id: "a", content: "first" };
  const b = { id: "b", content: "second" };
  const base = { assets: [first, second], presetMessages: [a, b] };
  const mine = { entryId: "one", id: "renamed", description: "mine" };
  const latestSecond = { ...second, description: "latest" };
  const draft = {
    assets: [mine, second],
    presetMessages: [{ ...a, content: "mine" }, b],
  };
  const latest = {
    assets: [first, latestSecond, added],
    presetMessages: [a, { ...b, content: "latest" }],
  };
  const result = mergeAgentConfig(base, draft, latest);
  expect(result.overlaps).toBe(false);
  expect(result.merged).toEqual({
    assets: [mine, latestSecond, added],
    presetMessages: [
      { ...a, content: "mine" },
      { ...b, content: "latest" },
    ],
  });
});

it("keeps a draft item on edit/delete conflict while merging independent deletions and additions", () => {
  const a = { id: "a", content: "before" };
  const b = { id: "b", content: "remove" };
  const c = { id: "c", content: "append" };
  const mine = { ...a, content: "mine" };
  const result = mergeAgentConfig(
    { presetMessages: [a, b] },
    { presetMessages: [mine, b] },
    { presetMessages: [c] }
  );
  expect(result.merged.presetMessages).toEqual([mine, c]);
  expect(result.overlaps).toBe(true);
});

it("keeps the local asset group and its members together when the group changes", () => {
  const asset = { entryId: "one", group: "old", description: "before" };
  const base = { assets: [asset], assetGroups: [{ id: "old" }] };
  const draft = { ...base, assets: [{ ...asset, description: "mine" }] };
  const latest = {
    assets: [{ ...asset, group: "new" }],
    assetGroups: [{ id: "new" }],
  };
  const result = mergeAgentConfig(base, draft, latest);
  expect(result.merged).toEqual(draft);
  expect(
    result.differences.filter((row) => row.conflict).map((row) => row.key)
  ).toEqual(["assets", "assetGroups"]);
});

it("falls back to the draft list for legacy assets without unique entry IDs", () => {
  const base = { assets: [{ id: "a", description: "before" }] };
  const draft = { assets: [{ id: "a", description: "mine" }] };
  const latest = {
    assets: [...base.assets, { id: "b", description: "remote" }],
  };
  expect(mergeAgentConfig(base, draft, latest)).toMatchObject({
    merged: draft,
    overlaps: true,
  });
});

it("keeps tree edits atomic when a concurrent draft still edits a removed child", () => {
  const parent = {
    id: "a",
    parentId: null,
    childrenIds: ["b"],
    content: "parent",
  };
  const child = { id: "b", parentId: "a", childrenIds: [], content: "child" };
  const base = { presetMessages: [parent, child] };
  const draft = { presetMessages: [parent, { ...child, content: "mine" }] };
  const latest = { presetMessages: [{ ...parent, childrenIds: [] }] };
  expect(mergeAgentConfig(base, draft, latest)).toMatchObject({
    merged: draft,
    overlaps: true,
  });
});

it.each(["checkbox", "radio"])(
  "merges preset selections according to %s group semantics",
  (selectionMode) => {
    const a = { id: "a", groupId: "group", isEnabled: false };
    const b = { id: "b", groupId: "group", isEnabled: false };
    const first = { ...a, isEnabled: true };
    const second = { ...b, isEnabled: true };
    const base = {
      presetGroups: [{ id: "group", selectionMode }],
      presetMessages: [a, b],
    };
    const result = mergeAgentConfig(
      base,
      { ...base, presetMessages: [first, b] },
      { ...base, presetMessages: [a, second] }
    );
    expect(result.overlaps).toBe(selectionMode === "radio");
    expect(result.merged.presetMessages).toEqual(
      selectionMode === "radio" ? [first, b] : [first, second]
    );
  }
);

it("keeps independent content edits through one reorder and reports competing orders", () => {
  const a = { id: "a", content: "first" };
  const b = { id: "b", content: "second" };
  const c = { id: "c", content: "third" };
  const base = { presetMessages: [a, b, c] };
  const draft = { presetMessages: [b, a, c] };
  expect(
    mergeAgentConfig(base, draft, {
      presetMessages: [a, b, { ...c, content: "remote" }],
    })
  ).toMatchObject({
    merged: { presetMessages: [b, a, { ...c, content: "remote" }] },
    overlaps: false,
  });
  expect(
    mergeAgentConfig(base, draft, { presetMessages: [a, c, b] })
  ).toMatchObject({ merged: draft, overlaps: true });
});
