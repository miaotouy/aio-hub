// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Human management commands. Agent-facing skill methods are disclosed separately. */
export const SKILL_QUERY_COMMANDS = [
  "get_skill_settings",
  "read_skill_environment",
  "get_all_skill_manifests",
  "get_skill_agent_catalog",
  "get_well_known_skill_paths",
  "read_skill_resource",
  "list_skill_directory",
  "list_builtin_skills",
  "get_builtin_skill_version",
  "preview_skill_manifest",
  "detect_skill_package",
  "get_installed_bundles",
] as const;
export const SKILL_TASK_COMMANDS = [
  "save_skill_settings",
  "migrate_skill_environment",
  "save_skill_environment",
  "sync_skill_environment",
  "reset_skill_environment",
  "write_skill_resource",
  "run_skill_script",
  "install_builtin_skill",
  "reset_skill_to_builtin",
  "prepare_and_detect_package",
  "clean_temp_dir",
  "install_skill_from_dir",
  "install_skill_from_zip_file",
  "install_skill_from_zip",
  "install_skill_from_git",
  "uninstall_skill",
  "rename_skill",
  "install_bundle",
  "uninstall_bundle",
] as const;
export type SkillCommand =
  (typeof SKILL_QUERY_COMMANDS)[number] | (typeof SKILL_TASK_COMMANDS)[number];
export const SKILL_AGENT_TOOL_ID = "skill:system";
export const SKILL_MANAGEMENT_TOOL_ID = "skill-manager";

/** Safe directory display for the Agent editor and prompt assembly. */
export interface SkillCatalogEntry {
  name: string;
  description: string;
  source: string;
}
