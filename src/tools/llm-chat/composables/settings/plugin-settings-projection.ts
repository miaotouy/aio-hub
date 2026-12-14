// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, markRaw, toRaw, type Ref } from "vue";
import { get, isEqual } from "lodash-es";
import {
  Settings2,
  SlidersHorizontal,
  Type,
  ToggleLeft,
  MessageSquare,
  Sparkles,
} from "lucide-vue-next";
import {
  applyPluginChatDefaults,
  type PluginChatSettingsContribution,
} from "../../../../shared/runtime/plugin-chat-settings";
import type { SettingsSection } from "../../components/settings/settings-types";
const icons = {
  Settings2,
  SlidersHorizontal,
  Type,
  ToggleLeft,
  MessageSquare,
  Sparkles,
};
/** Window-only adapters resolve controls and visibility from the authoritative data projection. */
export function createPluginSettingsSections(
  contributions: Readonly<Ref<unknown>>
) {
  return computed<SettingsSection[]>(() => {
    const entries = structuredClone(
      toRaw(contributions.value)
    ) as PluginChatSettingsContribution[];
    const defaults = applyPluginChatDefaults({ plugins: {} }, entries);
    const titles = new Map<string, number>();
    for (const contribution of entries)
      for (const section of contribution.sections)
        titles.set(section.title, (titles.get(section.title) ?? 0) + 1);
    return entries.flatMap((contribution) =>
      contribution.sections
        .filter((section) => section.items.length)
        .map((section) => {
          const prefix =
            "plugin:" + encodeURIComponent(contribution.pluginId) + ":";
          return {
            id: prefix + encodeURIComponent(section.title),
            title:
              (titles.get(section.title) ?? 0) > 1
                ? section.title + "（" + contribution.pluginName + "）"
                : section.title,
            icon: markRaw(
              icons[section.icon as keyof typeof icons] ?? Settings2
            ),
            items: section.items.map((item) => {
              const { visibleWhen, groupCollapsible, ...data } = item;
              return {
                ...data,
                id: prefix + item.id,
                hint: item.hint ?? "",
                keywords: item.keywords ?? "",
                plainText: true,
                ...(groupCollapsible
                  ? {
                      groupCollapsible: {
                        ...groupCollapsible,
                        name: prefix + groupCollapsible.name,
                      },
                    }
                  : {}),
                ...(visibleWhen
                  ? {
                      prerequisites: () => {
                        const target = contribution.sections
                          .flatMap((section) => section.items)
                          .find(
                            (control) => control.modelPath === visibleWhen.path
                          );
                        if (!target) return [];
                        const expected = visibleWhen.equals;
                        const hint =
                          typeof expected === "boolean"
                            ? (expected ? "开启" : "关闭") +
                              "「" +
                              target.label +
                              "」"
                            : "将「" +
                              target.label +
                              "」设为 " +
                              (target.options?.find(
                                (option) => option.value === expected
                              )?.label ?? String(expected));
                        return [{ id: prefix + target.id, hint }];
                      },
                      visible: (settings: unknown) =>
                        isEqual(
                          get(
                            settings,
                            visibleWhen.path,
                            get(defaults, visibleWhen.path)
                          ),
                          visibleWhen.equals
                        ),
                    }
                  : {}),
              };
            }),
          };
        })
    );
  });
}
