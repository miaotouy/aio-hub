// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createBackendToolsClient } from "@/shared/runtime/tool-client";
import {
  SKILL_QUERY_COMMANDS,
  SKILL_MANAGEMENT_TOOL_ID,
  type SkillCommand,
} from "@/shared/runtime/skills";
import type {
  SkillSettingsSnapshot,
  SkillSettingsSave,
} from "@/shared/runtime/skill-settings";
import type { ToolArguments } from "@/shared/runtime/tools";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
const client = createBackendToolsClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(method, payload, 120000),
});
/** Long writes, installs and scripts have durable task receipts; resource reads stay ephemeral. */
export function invokeSkill<T = unknown>(
  command: SkillCommand,
  args: Record<string, unknown> = {}
): Promise<T> {
  const payload = JSON.parse(JSON.stringify(args)) as ToolArguments;
  return (SKILL_QUERY_COMMANDS as readonly string[]).includes(command)
    ? client.query<T>(SKILL_MANAGEMENT_TOOL_ID, command, payload)
    : client.execute<T>(SKILL_MANAGEMENT_TOOL_ID, command, payload);
}

export const backendSkillSettingsClient = {
  read: () =>
    client.query<SkillSettingsSnapshot>(
      SKILL_MANAGEMENT_TOOL_ID,
      "get_skill_settings",
      {}
    ),
  save: (command: SkillSettingsSave) =>
    client.execute<{ revision: string }>(
      SKILL_MANAGEMENT_TOOL_ID,
      "save_skill_settings",
      JSON.parse(JSON.stringify(command)) as ToolArguments,
      { operationId: command.operationId }
    ),
};
