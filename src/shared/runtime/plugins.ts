// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  PluginManifest,
  SettingsSchema,
} from "../../services/plugin-types";
export interface PluginCatalogEntry {
  id: string;
  manifest: PluginManifest;
  installPath: string;
  devMode: boolean;
  revision: string;
}
export interface PluginCatalogSnapshot {
  entries: PluginCatalogEntry[];
  failures: Array<{ id: string; message: string }>;
}
export interface PluginSettingsSnapshot {
  id: string;
  revision: string;
  schemaRevision: string;
  schema?: SettingsSchema;
  values: Record<string, unknown>;
  publicValues: Record<string, unknown>;
}
export interface PluginSettingsSave {
  id: string;
  operationId: string;
  expectedRevision: string;
  schemaRevision: string;
  values: Record<string, unknown>;
}
export interface PluginStatesSnapshot {
  revision: string;
  enabledStates: Record<string, boolean>;
}
export interface PluginStatesSave {
  operationId: string;
  expectedRevision: string;
  states: Record<string, boolean | null>;
}
export const PLUGIN_PACKAGE_TOOL_ID = "aio-plugin-manager";
export interface PluginPackagePreflight {
  manifest: PluginManifest;
  archiveRevision: string;
  expectedRevision: string | null;
}
export interface PluginRuntimeEntry {
  chatSettings?: import("./plugin-chat-settings").PluginChatSettingsSection[];
  methods?: import("./tools").ToolMethodDescriptor[];
  sourceRevision?: string;
  id: string;
  enabled: boolean;
  status:
    "starting" | "running" | "stopped" | "disabled" | "failed" | "pending";
  error?: string;
}
export interface PluginRuntimeSnapshot {
  generation: string;
  entries: PluginRuntimeEntry[];
  error?: string;
}
export interface PluginManagementRpc {
  "plugins.readRuntime": { params: null; result: PluginRuntimeSnapshot };
  "plugins.refreshRuntime": { params: null; result: PluginRuntimeSnapshot };
  "plugins.catalog": { params: null; result: PluginCatalogSnapshot };
  "plugins.readSettings": {
    params: { id: string };
    result: PluginSettingsSnapshot;
  };
  "plugins.saveSettings": {
    params: PluginSettingsSave;
    result: PluginSettingsSnapshot;
  };
  "plugins.readStates": { params: null; result: PluginStatesSnapshot };
  "plugins.saveStates": {
    params: PluginStatesSave;
    result: PluginStatesSnapshot;
  };
}
export const PLUGIN_MANAGEMENT_METHODS = [
  "plugins.readRuntime",
  "plugins.refreshRuntime",
  "plugins.catalog",
  "plugins.readSettings",
  "plugins.saveSettings",
  "plugins.readStates",
  "plugins.saveStates",
] as const;
