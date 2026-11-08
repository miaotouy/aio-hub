// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invokeSkill } from "@/services/backend-skills-client";
import type { SkillEnvironmentSnapshot } from "@/shared/runtime/skill-environment";
export const loadEnvironment = (skillId: string) =>
  invokeSkill<SkillEnvironmentSnapshot>("read_skill_environment", { skillId });
export const migrateEnvironment = (skillId: string) =>
  invokeSkill<boolean>("migrate_skill_environment", { skillId });
export async function saveEnvFile(
  skillId: string,
  variables: Record<string, string>,
  expectedRevision: string
) {
  await invokeSkill("save_skill_environment", {
    skillId,
    variables,
    expectedRevision,
  });
}
export async function syncFromExample(
  skillId: string,
  expectedRevision: string
): Promise<string[]> {
  return (
    await invokeSkill<{ addedKeys: string[] }>("sync_skill_environment", {
      skillId,
      expectedRevision,
    })
  ).addedKeys;
}
export async function resetToDefaults(
  skillId: string,
  expectedRevision: string
) {
  await invokeSkill("reset_skill_environment", { skillId, expectedRevision });
}
