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
  const messages = draft.presetMessages ?? [];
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
  return { ...draft, profileId, modelId, presetOrigin: presetOrigin(preset) };
}

export function newPresetName(preset: VersionedPreset, agents: ChatAgent[]) {
  const names = new Set(agents.map((a) => a.displayName || a.name));
  const base = `${preset.displayName || preset.name} · ${preset.agentVersion}`;
  let label = base;
  for (let i = 2; names.has(label); i++) label = `${base} (${i})`;
  return label;
}
