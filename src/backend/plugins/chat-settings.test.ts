// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import {
  PluginChatSettingsRegistry,
  normalizePluginChatSettings,
  applyPluginChatDefaults,
} from "../../shared/runtime/plugin-chat-settings";
const item = {
  id: "enabled",
  label: "Enabled",
  component: "ElSwitch" as const,
  modelPath: "enabled",
  defaultValue: true,
};
it("isolates plugin paths, preserves literal metadata and applies defaults without changing saved values", () => {
  const sections = normalizePluginChatSettings("id.with.dots", [
    {
      title: "Settings",
      items: [
        item,
        {
          id: "nested",
          label: "{{ literal }}",
          component: "ElInput",
          modelPath: "group.value",
          defaultValue: "default",
          visibleWhen: { path: "enabled", equals: true },
        },
      ],
    },
  ]);
  expect(sections[0].items[0].modelPath).toBe(
    'plugins["id.with.dots"].enabled'
  );
  const saved = {
    plugins: { "id.with.dots": { enabled: false }, other: { kept: 1 } },
  };
  const next = applyPluginChatDefaults(saved, [
    { pluginId: "id.with.dots", sections },
  ]);
  expect(next.plugins["id.with.dots"]).toEqual({
    enabled: false,
    group: { value: "default" },
  });
  expect(next.plugins.other).toEqual({ kept: 1 });
  expect(saved.plugins["id.with.dots"]).toEqual({ enabled: false });
  expect(normalizePluginChatSettings("id.with.dots", sections)).toEqual(
    sections
  );
});
it("publishes section and item replacement atomically, and supports contribution removal", () => {
  const changed = vi.fn(),
    registry = new PluginChatSettingsRegistry("one", changed);
  registry.registerItem("First", item);
  registry.registerSection({
    title: "First",
    items: [{ ...item, label: "Replacement" }],
  });
  registry.registerItem("First", { ...item, label: "Updated" });
  const before = registry.snapshot(),
    notifications = changed.mock.calls.length;
  expect(() =>
    registry.registerItem("First", {
      ...item,
      modelPath: "plugins.other.value",
    })
  ).toThrow("命名空间");
  expect(registry.snapshot()).toEqual(before);
  expect(changed).toHaveBeenCalledTimes(notifications);
  const copy = registry.snapshot();
  copy[0].items[0].label = "caller edit";
  expect(registry.snapshot()[0].items[0].label).toBe("Updated");
  registry.unregisterItem("First", item.id);
  expect(registry.snapshot()[0].items).toEqual([]);
  registry.unregisterSection("First");
  expect(registry.snapshot()).toEqual([]);
});
it.each([
  { ...item, modelPath: "__proto__.polluted" },
  { ...item, props: { onChange: "handler" } },
  { ...item, component: () => null },
  { ...item, visible: () => true },
  { ...item, props: { formatter: () => "" } },
])(
  "rejects executable or out-of-namespace declarations before publication (%#)",
  (declaration) => {
    const changed = vi.fn(),
      registry = new PluginChatSettingsRegistry("one", changed);
    expect(() =>
      registry.registerSection({
        title: "Invalid",
        items: [declaration as typeof item],
      })
    ).toThrow();
    expect(changed).not.toHaveBeenCalled();
  }
);

it("renders option controls and paired sliders with their complete block renderer", () => {
  const sections = normalizePluginChatSettings("plugin", [
    {
      title: "Options",
      items: ["ElSelect", "ElRadioGroup", "SliderWithInput"].map(
        (component) => ({
          id: component,
          label: component,
          component,
          modelPath: component,
          layout: "inline",
        })
      ),
    },
  ]);
  expect(sections[0].items.map((item) => item.layout)).toEqual([
    "block",
    "block",
    "block",
  ]);
});
