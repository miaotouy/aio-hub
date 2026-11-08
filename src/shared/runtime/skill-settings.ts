// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ExternalScanPath,
  RuntimeSettings,
  TerminalPreferences,
  SkillSource,
  BuiltinInstallInfo,
} from "../../tools/skill-manager/types";
/** Saved domain configuration. Execution scopes resolve this on the backend. */
export interface SkillManagerConfig {
  enabled: boolean;
  disabledSkillIds: string[];
  disabledBundleIds: string[];
  autoActivate: boolean;
  externalScanEnabled: boolean;
  externalScanPaths: ExternalScanPath[];
  runtimeSettings: RuntimeSettings;
  terminalPreferences: TerminalPreferences;
  skillEnvVars: Record<string, Record<string, string>>;
  sources: SkillSource[];
  builtinInstallRecords: Record<string, BuiltinInstallInfo>;
}
export function defaultSkillConfig(): SkillManagerConfig {
  return {
    enabled: true,
    disabledSkillIds: [],
    disabledBundleIds: [],
    autoActivate: false,
    externalScanEnabled: false,
    externalScanPaths: [],
    runtimeSettings: {
      javascript: { command: "" },
      python: { command: "" },
      shell: { command: "" },
      powershell: { command: "" },
    },
    terminalPreferences: {
      defaultShell: "auto-detect",
      commandChainStyle: "auto",
    },
    skillEnvVars: {},
    sources: [
      { id: "builtin", type: "builtin", name: "内置技能", enabled: true },
    ],
    builtinInstallRecords: {},
  };
}
export interface SkillSettingsSnapshot {
  config: SkillManagerConfig;
  revision: string;
}
export interface SkillSettingsSave {
  operationId: string;
  expectedRevision: string;
  config: SkillManagerConfig;
}
