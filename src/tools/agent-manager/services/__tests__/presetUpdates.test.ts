// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { ChatAgent } from "@/shared/agents/types";
import { textMessageParts } from "@/shared/chat/message-parts";
import {
  adoptInstructions,
  greetingChanges,
  instructionChanges,
} from "../presetDifferences";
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

const instruction = (id: string, name: string, body: string) => ({
  ...preset.presetMessages[0],
  id,
  name,
  isEnabled: true,
  content: textMessageParts(body),
});

it("inserts selected additions in template order and leaves private instructions and openings in place", () => {
  const mine = instruction("mine", "人设", "私人称呼");
  const local = instruction("extra", "私人约定", "留着");
  const history = {
    ...instruction("history", "会话历史", "历史"),
    type: "chat_history",
  };
  const agent = { ...personal, presetMessages: [mine, local, history] };
  const next = {
    ...preset,
    presetMessages: [
      instruction("new", "人设", "模板称呼"),
      instruction("visual", "图文", "图文指南"),
      instruction("desk", "工作台", "工作台说明"),
      { ...history, id: "new-history" },
    ],
  };
  const patch = adoptInstructions(agent, next, [2, 1]);
  const updated = { ...agent, ...patch };
  const messages = updated.presetMessages!;
  expect(messages.map((m) => m.name)).toEqual([
    "人设",
    "私人约定",
    "图文",
    "工作台",
    "会话历史",
  ]);
  expect([messages[0], messages[1], messages[4]]).toEqual([
    mine,
    local,
    history,
  ]);
  expect(updated.greetings).toEqual(personal.greetings);
  expect(updated.presetSources).toEqual(personal.presetSources);
  expect(messages[2].id).not.toBe("visual");
  expect(
    instructionChanges(updated, next)
      .slice(1, 4)
      .every((r) => !r.changes.length)
  ).toBe(true);
  expect(() => adoptInstructions(updated, next, [1])).toThrow();
});

it("matches a renamed source across regenerated ids, keeps a disabled local group member and its attachments", () => {
  const old = {
    ...instruction("mine", "笔记", "手写"),
    type: "character_description",
    isEnabled: false,
    groupId: "old",
    presetAttachments: [{ assetId: "asset" }],
  };
  const agent = { ...personal, presetMessages: [old] };
  const incoming = {
    ...instruction("new", "角色描述", "新版"),
    type: "character_description",
  };
  const next: VersionedPreset = {
    ...preset,
    presetMessages: [incoming],
    presetSources: ["character_description"],
  };
  const [diff] = instructionChanges(agent, next);
  expect(diff.current?.index).toBe(0);
  expect(diff.enabledChange).toBe(true);
  const patch = adoptInstructions(agent, next, [0]);
  expect(patch.presetMessages).toEqual([
    { ...old, name: incoming.name, content: incoming.content },
  ]);
  expect(patch.presetSources).toEqual(["worldbook", "character_description"]);
  expect(old.content).toEqual(textMessageParts("手写"));
  expect(
    instructionChanges({ ...agent, ...patch }, next)[0].action
  ).toBeUndefined();
});

it("does not guess a replacement for duplicate names, or apply a different template", () => {
  const agent = {
    ...personal,
    presetMessages: [
      instruction("a", "日记", "私人"),
      instruction("b", "日记", "工作"),
    ],
  };
  const next = {
    ...preset,
    presetMessages: [instruction("c", "日记", "新版")],
  };
  expect(
    instructionChanges(agent, next).filter((r) => r.current && !r.next)
  ).toHaveLength(2);
  expect(() => adoptInstructions(agent, next, [0])).toThrow();
  expect(() =>
    adoptInstructions(
      { ...agent, presetMessages: [] },
      { ...next, id: "other" },
      [0]
    )
  ).toThrow();
});

it("flags changed opening text and a changed default even with identical titles", () => {
  const greetings = [
    { ...personal.greetings![0], name: "开局" },
    { ...personal.greetings![0], id: "other", name: "下班" },
  ];
  const agent = { ...personal, greetings };
  const next = {
    ...agent,
    greetings: [{ ...greetings[0], content: "新版开局" }, greetings[1]],
    defaultGreetingId: "other",
  };
  const changes = greetingChanges(agent, next);
  expect(changes.filter((r) => r.changes.length)).toHaveLength(2);
  expect(changes[0].current?.text).toBe("私人开局");
  expect(changes[0].next?.text).toBe("新版开局");
});
