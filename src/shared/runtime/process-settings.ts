// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ToolSettingField } from "./tool-settings";
import type { RuntimeSettings } from "../skills/types";
import type { ToolArguments } from "./tools";

export const sessionShellMethod = "shell_session";
export const closeSessionShellMethod = "close_shell_session";

export const bunSnippetMethod = "run_js";

export function needsExplicitProcessBinding(toolId: string, method: string) {
  return (
    toolId === "process" &&
    (method === sessionShellMethod || method === bunSnippetMethod)
  );
}

export const shellKinds = ["powershell", "pwsh", "sh", "bash"] as const;
export type ShellKind = (typeof shellKinds)[number];
export const scriptEngines = {
  javascript: { field: "javascriptEngine", label: "JavaScript / TypeScript" },
  python: { field: "pythonEngine", label: "Python" },
  shell: { field: "shellEngine", label: "Shell / Bash" },
  powershell: { field: "powershellEngine", label: "PowerShell 脚本" },
} as const;
export type ScriptEngine = keyof typeof scriptEngines;
export const processSettingsFields: ToolSettingField[] = [
  { name: "defaultShell", label: "默认 Shell", type: "string" },
  { name: "shellPath", label: "Shell 可执行文件", type: "string" },
  { name: "defaultCwd", label: "默认工作目录", type: "string" },
  { name: "extraPath", label: "追加 PATH 目录", type: "array" },
  ...Object.values(scriptEngines).map(({ field, label }) => ({
    name: field,
    label,
    type: "string" as const,
  })),
];

export function migrateScriptEngines(
  settings: ToolArguments,
  legacy: RuntimeSettings
) {
  const next = { ...settings };
  for (const key of Object.keys(scriptEngines) as ScriptEngine[]) {
    const { field } = scriptEngines[key];
    const command = legacy[key].command.trim();
    if (!Object.prototype.hasOwnProperty.call(settings, field) && command)
      next[field] = command;
  }
  return next;
}
