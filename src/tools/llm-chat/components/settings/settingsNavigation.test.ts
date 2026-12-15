// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { shallowRef } from "vue";
import { DEFAULT_SETTINGS } from "@/shared/chat/default-settings";
import { createPluginSettingsSections } from "../../composables/settings/plugin-settings-projection";
import { normalizePluginChatSettings } from "@/shared/runtime/plugin-chat-settings";
import { groupPages, searchSettings } from "./settingsNavigation";

it("routes a hidden plugin result across pages without modifying defaults, and retires it with the plugin", () => {
  const entries = shallowRef([
    {
      pluginId: "sample",
      pluginName: "Sample",
      sections: normalizePluginChatSettings("sample", [
        {
          title: "General",
          items: [
            {
              id: "enabled",
              modelPath: "enabled",
              label: "Enabled",
              component: "ElSwitch",
              defaultValue: false,
            },
          ],
        },
        {
          title: "Extra",
          items: [
            {
              id: "limit",
              modelPath: "limit",
              label: "Limit",
              component: "ElSelect",
              options: [{ label: "Compact mode", value: "compact" }],
              visibleWhen: { path: "enabled", equals: true },
            },
          ],
        },
      ]),
    },
  ]);
  const pages = createPluginSettingsSections(entries);
  const settings = structuredClone(DEFAULT_SETTINGS);
  const lookup = () =>
    searchSettings(groupPages([], pages.value), settings, "compact mode");
  const before = structuredClone(settings);
  expect(lookup()[0]).toMatchObject({
    page: pages.value[0].id,
    id: pages.value[0].items[0].id,
  });
  expect(settings).toEqual(before);
  settings.plugins = { sample: { enabled: true } };
  expect(lookup()[0]).toMatchObject({
    page: pages.value[1].id,
    id: pages.value[1].items[0].id,
  });
  entries.value = [];
  expect(lookup()).toEqual([]);
});
