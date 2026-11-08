// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  defaultSkillConfig,
  type SkillManagerConfig,
} from "../../shared/runtime/skill-settings";
import { ToolRuntimeError } from "../tools/types";
export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function invalid(): never {
  throw new ToolRuntimeError(
    "SKILL_SETTINGS_INVALID",
    "技能配置格式无效，原文件已保留，请检查后重试"
  );
}
function text(value: unknown, max = 4096): asserts value is string {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    invalid();
}
function strings(value: unknown) {
  if (!Array.isArray(value) || value.length > 10000) invalid();
  for (const item of value) text(item, 256);
  if (new Set(value).size !== value.length) invalid();
}
function record(value: unknown): asserts value is Record<string, unknown> {
  if (!object(value) || Object.keys(value).length > 10000) invalid();
}
/** Compatibility defaults live with the persisted owner, shared by every consumer. */
export function readSkillConfig(value: unknown): SkillManagerConfig {
  if (!object(value)) invalid();
  const defaults = defaultSkillConfig();
  const config = { ...defaults, ...value } as unknown as SkillManagerConfig;
  for (const key of ["enabled", "autoActivate", "externalScanEnabled"] as const)
    if (typeof config[key] !== "boolean") invalid();
  strings(config.disabledSkillIds);
  strings(config.disabledBundleIds);
  if (
    !Array.isArray(config.externalScanPaths) ||
    config.externalScanPaths.length > 1024
  )
    invalid();
  // Old editors wrote unfinished path rows. Retain valid rows and keep explicit opt-ins.
  config.externalScanPaths = config.externalScanPaths.filter(
    (entry) => object(entry) && typeof entry.path === "string"
  );
  for (const entry of config.externalScanPaths) {
    text(entry.id, 256);
    text(entry.path);
    if (typeof entry.enabled !== "boolean") invalid();
    if (entry.label !== undefined) text(entry.label, 256);
  }
  if (
    new Set(config.externalScanPaths.map((entry) => entry.id)).size !==
    config.externalScanPaths.length
  )
    invalid();
  const runtime = value.runtimeSettings;
  if (runtime !== undefined && !object(runtime)) invalid();
  config.runtimeSettings = defaultSkillConfig().runtimeSettings;
  for (const key of ["javascript", "python", "shell", "powershell"] as const) {
    const setting = object(runtime) ? runtime[key] : undefined;
    if (setting !== undefined && !object(setting)) invalid();
    const command = object(setting) ? (setting.command ?? "") : "";
    text(command);
    config.runtimeSettings[key] = { command };
  }
  if (
    value.terminalPreferences !== undefined &&
    !object(value.terminalPreferences)
  )
    invalid();
  config.terminalPreferences = {
    ...defaults.terminalPreferences,
    ...((value.terminalPreferences as object) ?? {}),
  };
  if (
    !["auto-detect", "powershell", "cmd", "bash", "zsh"].includes(
      config.terminalPreferences.defaultShell
    ) ||
    !["auto", "semicolon", "ampersand"].includes(
      config.terminalPreferences.commandChainStyle
    )
  )
    invalid();
  record(config.skillEnvVars);
  for (const [name, vars] of Object.entries(config.skillEnvVars)) {
    text(name, 256);
    record(vars);
    for (const [key, value] of Object.entries(vars)) {
      text(key, 256);
      text(value, 65536);
    }
  }
  if (!Array.isArray(config.sources) || config.sources.length > 1024) invalid();
  for (const source of config.sources) {
    if (
      !object(source) ||
      !["builtin", "remote-registry", "git-repo"].includes(source.type) ||
      typeof source.enabled !== "boolean"
    )
      invalid();
    text(source.id, 256);
    text(source.name, 256);
    if (source.url !== undefined) text(source.url);
    if (source.description !== undefined) text(source.description);
  }
  config.builtinInstallRecords = (value.builtinInstallRecords ??
    value.ejectedBuiltins ??
    {}) as SkillManagerConfig["builtinInstallRecords"];
  record(config.builtinInstallRecords);
  for (const [name, info] of Object.entries(config.builtinInstallRecords)) {
    text(name, 256);
    if (!object(info)) invalid();
    text(info.version, 256);
    text(info.installedAt, 256);
    if (
      info.userModified !== undefined &&
      typeof info.userModified !== "boolean"
    )
      invalid();
  }
  return Object.fromEntries(
    Object.keys(defaults).map((key) => [
      key,
      config[key as keyof SkillManagerConfig],
    ])
  ) as unknown as SkillManagerConfig;
}
/** Commands must contain a complete editable projection, including intentionally empty lists. */
export function validateSkillConfig(value: unknown): SkillManagerConfig {
  if (
    !object(value) ||
    Object.keys(value).length !== Object.keys(defaultSkillConfig()).length ||
    Object.keys(defaultSkillConfig()).some((key) => !(key in value))
  )
    invalid();
  const config = readSkillConfig(value);
  // A missing path is malformed; an empty custom row stays editable and is skipped during scanning.
  if (
    config.externalScanPaths.length !==
    (value.externalScanPaths as unknown[]).length
  )
    invalid();
  return config;
}
