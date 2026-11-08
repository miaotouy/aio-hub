// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { pluginManager } from "@/services/plugin-manager";
import { createPluginSettingsSections } from "./plugin-settings-projection";

const sections = createPluginSettingsSections(pluginManager.chatSettings);
/** The window observes backend contributions; it owns only rendered components and interactions. */
export function getPluginSettingsSections() {
  return sections;
}
export function usePluginSettings() {
  return { pluginSettingsSections: sections };
}
