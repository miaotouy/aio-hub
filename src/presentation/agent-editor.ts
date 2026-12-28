// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type AgentEditorSectionId =
  | "character.identity"
  | "character.prompts"
  | "character.assets"
  | "model.generation"
  | "model.context"
  | "memory.worldbooks"
  | "memory.knowledge"
  | "memory.recall"
  | "abilities.tools"
  | "abilities.delivery"
  | "abilities.execution"
  | "abilities.skills"
  | "abilities.delegation"
  | "abilities.perception"
  | "scene.variables"
  | "scene.timeline"
  | "interaction.actions"
  | "interaction.rendering"
  | "interaction.appearance"
  | "interaction.visual";

export interface AgentEditorLocation {
  sectionId: AgentEditorSectionId;
  settingId?: string;
}
