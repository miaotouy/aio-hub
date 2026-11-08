// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import { shallowRef } from "vue";
import { get, set } from "lodash-es";
import { createPluginSettingsSections } from "./plugin-settings-projection";
import {
  normalizePluginChatSettings,
  type PluginChatSettingsContribution,
} from "../../../../shared/runtime/plugin-chat-settings";
it("adapts duplicate labels into isolated control identities, data bindings and visibility", () => {
  const entries = shallowRef<PluginChatSettingsContribution[]>(
    ["first", "second"].map((pluginId) => ({
      pluginId,
      pluginName: pluginId,
      sections: normalizePluginChatSettings(pluginId, [
        {
          title: "Settings",
          items: [
            {
              id: "value",
              label: "Value",
              component: "ElInput",
              modelPath: "nested.value",
              visibleWhen: { path: "enabled", equals: true },
            },
          ],
        },
      ]),
    }))
  );
  const sections = createPluginSettingsSections(entries),
    a = sections.value[0],
    b = sections.value[1];
  expect(a.id).not.toBe(b.id);
  expect(a.items[0].id).not.toBe(b.items[0].id);
  expect(a.title).not.toBe(b.title);
  const settings = {
    plugins: { first: { enabled: true }, second: { enabled: false } },
  };
  expect(a.items[0].visible?.(settings as any)).toBe(true);
  expect(b.items[0].visible?.(settings as any)).toBe(false);
  set(settings, a.items[0].modelPath, "saved");
  expect(get(settings, b.items[0].modelPath)).toBeUndefined();
  expect(settings.plugins.second).toEqual({ enabled: false });
  entries.value = [];
  expect(sections.value).toEqual([]);
});

it("uses registered visibility defaults until the owner saves an explicit value", () => {
  const entries = shallowRef<PluginChatSettingsContribution[]>([
    {
      pluginId: "id.with.dots",
      pluginName: "Plugin",
      sections: normalizePluginChatSettings("id.with.dots", [
        {
          title: "Settings",
          items: [
            {
              id: "enabled",
              label: "Enabled",
              component: "ElSwitch",
              modelPath: "enabled",
              defaultValue: true,
            },
            {
              id: "prefix",
              label: "Prefix",
              component: "ElInput",
              modelPath: "prefix",
              visibleWhen: { path: "enabled", equals: true },
            },
          ],
        },
      ]),
    },
  ]);
  const item = createPluginSettingsSections(entries).value[0].items[1];
  const settings = { plugins: {} };
  expect(item.visible?.(settings as any)).toBe(true);
  expect(settings).toEqual({ plugins: {} });
  set(settings, entries.value[0].sections[0].items[0].modelPath, false);
  expect(item.visible?.(settings as any)).toBe(false);
});
