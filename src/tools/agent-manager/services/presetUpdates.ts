// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { compareVersions, validateStrict } from "compare-versions";
import type {
  AgentEditData,
  AgentPreset,
  ChatAgent,
} from "@/shared/agents/types";

export type VersionedPreset = AgentPreset & { agentVersion: string };

export function isVersionedPreset(
  preset: AgentPreset
): preset is VersionedPreset {
  return (
    typeof preset.agentVersion === "string" &&
    validateStrict(preset.agentVersion) &&
    Array.isArray(preset.presetMessages) &&
    !!preset.name
  );
}

export function presetOrigin(preset: AgentPreset) {
  return isVersionedPreset(preset)
    ? { id: preset.id, baseVersion: preset.agentVersion }
    : undefined;
}

export function hasPresetUpdate(
  origin: ChatAgent["presetOrigin"],
  preset?: VersionedPreset
) {
  if (
    !origin ||
    !preset ||
    origin.id !== preset.id ||
    !validateStrict(origin.baseVersion)
  )
    return false;
  const { baseVersion, skippedVersion } = origin;
  return (
    compareVersions(preset.agentVersion, baseVersion) > 0 &&
    (!skippedVersion ||
      !validateStrict(skippedVersion) ||
      compareVersions(preset.agentVersion, skippedVersion) > 0)
  );
}

/** These clues only preselect a comparison; they never create a subscription. */
export function suggestedPresetId(agent: ChatAgent) {
  if (agent.presetOrigin) return agent.presetOrigin.id;
  if (
    agent.id === "builtin-subagent" &&
    agent.subAgentConfig?.isBuiltinBaseline
  )
    return agent.id;
  if (
    agent.greetings?.some((g) => g.id === "wizard-greeting") &&
    agent.toolCallConfig?.skillAccess?.bindings?.["aio-guide"]
  )
    return "agent-config-wizard";
  if (
    agent.greetings?.some((g) => g.id === "nova-arrival") &&
    agent.presetSources?.includes("vcp-connector:memory")
  )
    return "aio-vcp-nova";
  return "";
}

/** A fresh editor draft, never a patch to the role being compared. */
export function presetEditorData(
  preset: AgentPreset,
  profileId: string,
  modelId: string
): Partial<AgentEditData> {
  const {
    id: _id,
    priority: _priority,
    builtinSkillIds: _skills,
    ...config
  } = preset;
  const draft: Partial<AgentEditData> = JSON.parse(JSON.stringify(config));
  if (draft.subAgentConfig) delete draft.subAgentConfig.isBuiltinBaseline;
  refreshMessageIds(draft.presetMessages ?? []);
  return { ...draft, profileId, modelId, presetOrigin: presetOrigin(preset) };
}

function refreshMessageIds(messages: NonNullable<ChatAgent["presetMessages"]>) {
  const ids = new Map(
    messages.map((m) => [m.id, `preset-${crypto.randomUUID()}`])
  );
  for (const message of messages) {
    message.id = ids.get(message.id)!;
    message.parentId = message.parentId
      ? (ids.get(message.parentId) ?? null)
      : null;
    message.childrenIds = (message.childrenIds ?? [])
      .map((id) => ids.get(id))
      .filter((id): id is string => !!id);
    if (message.lastSelectedChildId)
      message.lastSelectedChildId = ids.get(message.lastSelectedChildId);
    message.status = "complete";
    message.isEnabled ??= true;
    message.timestamp = new Date().toISOString();
  }
}

export type PresetSection = "instructions" | "greetings";

export function presetUpdateBlocker(agent: ChatAgent, preset: VersionedPreset) {
  const origin = agent.presetOrigin;
  if (origin && origin.id !== preset.id)
    return "要改用这个模板，请先停止跟随原模板。";
  if (
    origin &&
    validateStrict(origin.baseVersion) &&
    compareVersions(preset.agentVersion, origin.baseVersion) < 0
  )
    return "当前模板比已跟随的版本旧，可以另建角色体验。";
  if (!preset.presetMessages.length && !preset.greetings?.length)
    return "此模板没有可采用的角色指令或开局。";
  return "";
}

/** Only the selected groups and reminder baseline belong to the same write. */
export function presetUpdatePatch(
  agent: ChatAgent,
  preset: VersionedPreset,
  sections: readonly PresetSection[]
): Partial<ChatAgent> {
  const blocker = presetUpdateBlocker(agent, preset);
  if (blocker) throw new Error(blocker);
  if (!sections.length) throw new Error("请选择更新内容");
  const patch: Partial<ChatAgent> = { presetOrigin: presetOrigin(preset) };
  if (sections.includes("instructions")) {
    if (!preset.presetMessages.length) throw new Error("模板没有角色指令");
    patch.presetMessages = JSON.parse(JSON.stringify(preset.presetMessages));
    refreshMessageIds(patch.presetMessages!);
    patch.presetGroups = JSON.parse(JSON.stringify(preset.presetGroups ?? []));
    patch.presetSources = [...(preset.presetSources ?? [])];
    patch.displayPresetCount = preset.displayPresetCount ?? 0;
  }
  if (sections.includes("greetings")) {
    if (!preset.greetings?.length) throw new Error("模板没有独立开局");
    patch.greetings = JSON.parse(JSON.stringify(preset.greetings));
    patch.defaultGreetingId =
      preset.greetings.find((g) => g.id === preset.defaultGreetingId)?.id ?? "";
  }
  return patch;
}

export function newPresetName(preset: VersionedPreset, agents: ChatAgent[]) {
  const names = new Set(agents.map((a) => a.displayName || a.name));
  const base = `${preset.displayName || preset.name} · ${preset.agentVersion}`;
  let label = base;
  for (let i = 2; names.has(label); i++) label = `${base} (${i})`;
  return label;
}
