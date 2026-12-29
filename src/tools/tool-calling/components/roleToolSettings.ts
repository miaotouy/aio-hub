// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toolPresentationRegistry } from "@/presentation/tools";
import type { ToolSettingField } from "@/shared/runtime/tool-settings";
import {
  MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
} from "@/shared/runtime/media-generation";

/** Keep role overrides separate from global process settings and media bindings. */
export function roleToolSettings(tool: {
  toolId: string;
  settingsFields?: ToolSettingField[];
}) {
  const { toolId } = tool;
  let fields = tool.settingsFields ?? [];
  if (toolId === "process") fields = [];
  if (toolId === MEDIA_AGENT_TOOL_ID)
    fields = fields.filter(
      (field) => field.name === MEDIA_AGENT_IMAGE_RETURN_SETTING
    );
  const schema = fields.length
    ? []
    : (toolPresentationRegistry.get(toolId)?.settingsSchema ?? []);
  if (!fields.length && !schema.length) return;
  const compact =
    !schema.length &&
    fields.length <= 3 &&
    fields.every(
      (field) =>
        field.type === "boolean" || (field.options && field.type !== "array")
    );
  return { fields, schema, compact };
}
export type RoleToolSettings = NonNullable<ReturnType<typeof roleToolSettings>>;
