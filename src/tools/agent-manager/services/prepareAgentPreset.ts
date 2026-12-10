// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invokeSkill } from "@/services/backend-skills-client";
import type { AgentPreset } from "@/shared/agents/types";
import type { SkillManifest } from "@/shared/skills/types";
import type { SkillCatalogEntry } from "@/shared/runtime/skills";
import { fileOperatorSettingsClient } from "@/services/file-operator-settings-client";
import { AIO_GUIDE_SKILL_ID } from "@/config/agent-presets/agent-config-wizard";

/** Install declared bundled resources through the existing skill installation owner. */
export async function prepareAgentPreset(
  preset: Pick<AgentPreset, "builtinSkillIds">
): Promise<void> {
  if (!preset.builtinSkillIds?.length) return;
  let installed = await invokeSkill<SkillManifest[]>("get_all_skill_manifests");
  let changed = false;
  for (const skillId of new Set(preset.builtinSkillIds)) {
    if (!installed.some((skill) => skill.name === skillId)) {
      await invokeSkill("install_builtin_skill", { skillId });
      changed = true;
    }
  }
  if (changed)
    installed = await invokeSkill<SkillManifest[]>("get_all_skill_manifests");
  const available = await invokeSkill<SkillCatalogEntry[]>(
    "get_skill_agent_catalog"
  );
  for (const skillId of preset.builtinSkillIds)
    if (!available.some((skill) => skill.name === skillId))
      throw new Error(`请在技能管理中启用技能 ${skillId}，然后重新创建向导。`);
  const guide = preset.builtinSkillIds.includes(AIO_GUIDE_SKILL_ID)
    ? installed.find(
        (skill) =>
          skill.name === AIO_GUIDE_SKILL_ID &&
          skill.metadata?.installedFrom === "builtin"
      )
    : undefined;
  if (guide) {
    const directory = `${guide.basePath.replace(/[\\/]+$/, "")}/references`;
    const snapshot = await fileOperatorSettingsClient.read();
    if (
      !snapshot.config.allowedDirectories.some(
        (entry) => entry.replace(/\\/g, "/") === directory.replace(/\\/g, "/")
      )
    )
      await fileOperatorSettingsClient.save({
        operationId: crypto.randomUUID(),
        expectedRevision: snapshot.revision,
        config: {
          ...snapshot.config,
          allowedDirectories: [
            ...snapshot.config.allowedDirectories,
            directory,
          ],
        },
      });
  }
}
