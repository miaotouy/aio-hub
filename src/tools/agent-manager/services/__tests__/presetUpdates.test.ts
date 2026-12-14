// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { ChatAgent } from "@/shared/agents/types";
import { createDefaultAgentTemplate } from "../../config/defaultAgentTemplate";
import {
  hasPresetUpdate,
  presetEditorData,
  presetUpdatePatch,
  suggestedPresetId,
  type VersionedPreset,
} from "../presetUpdates";

const preset: VersionedPreset = {
  id: "translator",
  name: "翻译",
  description: "",
  icon: "",
  agentVersion: "2.10.0",
  presetMessages: [
    {
      id: "old",
      parentId: null,
      childrenIds: [],
      role: "system",
      content: [],
      isEnabled: false,
      status: "complete",
    },
  ],
};

it("keeps a versioned origin independent of author edits and skips only through a selected release", () => {
  const draft = presetEditorData(preset, "profile", "model");
  draft.agentVersion = "我的修改";
  draft.name = "我的译者";
  expect(draft.presetOrigin).toEqual({ id: preset.id, baseVersion: "2.10.0" });
  expect(draft.presetMessages?.[0]).toMatchObject({ isEnabled: false });
  expect(draft.presetMessages?.[0].id).not.toBe(preset.presetMessages[0].id);
  expect(hasPresetUpdate(draft.presetOrigin, preset)).toBe(false);
  const origin = { id: preset.id, baseVersion: "2.9.0" };
  expect(hasPresetUpdate(origin, preset)).toBe(true);
  const skipped = { ...origin, skippedVersion: preset.agentVersion };
  expect(hasPresetUpdate(skipped, preset)).toBe(false);
  expect(hasPresetUpdate(skipped, { ...preset, agentVersion: "2.10.1" })).toBe(
    true
  );
  expect(hasPresetUpdate(origin, { ...preset, agentVersion: "2.8.0" })).toBe(
    false
  );
  expect(hasPresetUpdate(origin, { ...preset, id: "other" })).toBe(false);
});

it("offers the legacy wizard for comparison without subscribing an untracked role", () => {
  const { presetOrigin, ...guide } = createDefaultAgentTemplate();
  const legacy: ChatAgent = {
    ...guide,
    id: "mine",
    profileId: "p",
    modelId: "m",
    createdAt: "",
    name: "改名了",
  };
  expect(suggestedPresetId(legacy)).toBe("agent-config-wizard");
  expect(
    hasPresetUpdate(legacy.presetOrigin, {
      ...preset,
      id: "agent-config-wizard",
      agentVersion: "99.0.0",
    })
  ).toBe(false);
  expect(presetOrigin).toEqual({
    id: "agent-config-wizard",
    baseVersion: guide.agentVersion,
  });
  expect(
    suggestedPresetId({ ...legacy, name: guide.name, greetings: [] })
  ).toBe("");
});

const personal: ChatAgent = {
  ...createDefaultAgentTemplate(),
  id: "personal",
  name: "自用角色",
  agentVersion: "手改版",
  createdAt: "",
  profileId: "profile",
  modelId: "model",
  presetOrigin: {
    id: preset.id,
    baseVersion: "2.0.0",
    skippedVersion: "2.10.0",
  },
  presetGroups: [
    { id: "old", name: "私人分组", selectionMode: "radio", enabled: true },
  ],
  presetSources: ["worldbook"],
  displayPresetCount: 1,
  greetings: [{ id: "mine", role: "assistant", content: "私人开局" }],
  defaultGreetingId: "mine",
};

it("replaces only the chosen group and allows adopting the other group in the same release", () => {
  const update: VersionedPreset = {
    ...preset,
    presetMessages: [
      {
        ...preset.presetMessages[0],
        childrenIds: ["reply"],
        lastSelectedChildId: "reply",
      },
      { ...preset.presetMessages[0], id: "reply", parentId: "old" },
    ],
    greetings: [{ id: "new", role: "assistant", content: "新版开局" }],
    defaultGreetingId: "new",
    toolCallConfig: {
      ...personal.toolCallConfig!,
      enabled: !personal.toolCallConfig?.enabled,
    },
  };
  const origin = { id: preset.id, baseVersion: preset.agentVersion };
  const first = {
    ...personal,
    ...presetUpdatePatch(personal, update, ["greetings"]),
  };
  expect(first).toEqual({
    ...personal,
    greetings: update.greetings,
    defaultGreetingId: "new",
    presetOrigin: origin,
  });
  const second = {
    ...first,
    ...presetUpdatePatch(first, update, ["instructions"]),
  };
  const [parent, child] = second.presetMessages!;
  expect(parent.id).not.toBe("old");
  expect(parent.childrenIds).toEqual([child.id]);
  expect(parent.lastSelectedChildId).toBe(child.id);
  expect(child.parentId).toBe(parent.id);
  expect(second).toEqual({
    ...first,
    presetMessages: [parent, child],
    presetGroups: [],
    presetSources: [],
    displayPresetCount: 0,
  });
});

it("protects missing groups, different origins and newer baselines", () => {
  expect(() =>
    presetUpdatePatch(personal, preset, ["instructions", "greetings"])
  ).toThrow();
  expect(() =>
    presetUpdatePatch(personal, { ...preset, id: "other" }, ["instructions"])
  ).toThrow();
  expect(() =>
    presetUpdatePatch(personal, { ...preset, agentVersion: "1.0.0" }, [
      "instructions",
    ])
  ).toThrow();
  const patch = presetUpdatePatch(
    { ...personal, presetOrigin: null },
    {
      ...preset,
      greetings: [{ id: "first", role: "assistant", content: "开场" }],
      defaultGreetingId: "missing",
    },
    ["instructions", "greetings"]
  );
  expect(patch.defaultGreetingId).toBe("");
  expect(patch.presetOrigin).toEqual({
    id: preset.id,
    baseVersion: preset.agentVersion,
  });
});
