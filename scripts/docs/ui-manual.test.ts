// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createUiManual, describeSetting } from "./ui-manual";
import toolCalling from "../../src/tools/tool-calling/tool-calling.definition";
import channels from "../../src/tools/channel-manager/channel-manager.definition";
import {
  settingsGroups,
  settingsPages,
  settingsLocation,
} from "../../src/config/settings-navigation";
import {
  channelTabs,
  channelLocation,
} from "../../src/tools/channel-manager/navigation";
import { manualLocationHref } from "../../src/shared/manual/types";

describe("UI manual compilation", () => {
  it("publishes actual tool routes, channel tabs and settings navigation from the UI declarations", () => {
    const { catalog, artifacts } = createUiManual(
      "test-version",
      [
        { definition: toolCalling, source: "tool-calling.definition.ts" },
        { definition: channels, source: "channel-manager.definition.ts" },
      ],
      settingsGroups,
      settingsPages
    );
    expect(catalog.appVersion).toBe("test-version");
    expect(catalog.tools.find((tool) => tool.id === "tool-calling")?.path).toBe(
      "/tool-calling-tester"
    );
    expect(
      catalog.tools[0].manual?.destinations?.map(({ id, label, location }) => ({
        id,
        label,
        location,
      }))
    ).toEqual(
      channelTabs.map(({ id, label }) => ({
        id,
        label,
        location: channelLocation(id),
      }))
    );
    expect(
      catalog.settings.find((page) => page.id === "storage")?.location
    ).toEqual(settingsLocation("asset-management"));
    expect(artifacts["tools/tool-calling.md"]).toContain(
      "`/tool-calling-tester`"
    );
    expect(artifacts["tools/channel-manager.md"]).toContain(
      "`/channel-manager?tab=llm-service`"
    );
    expect(artifacts["settings.md"]).toContain("`/settings?section=storage`");
  });

  it("keeps false and zero defaults, option values, bounds and window scope in the generated reference", () => {
    const { catalog } = createUiManual(
      "test-version",
      [
        {
          definition: toolCalling,
          source: "example.definition.ts",
          settingsSchema: [
            {
              id: "enabled",
              label: "启用",
              modelPath: "enabled",
              hint: "开关",
              keywords: "",
              component: "ElSwitch",
              defaultValue: false,
            },
            {
              id: "limit",
              label: "上限",
              modelPath: "limit",
              hint: "数量",
              keywords: "",
              component: "ElSelect",
              defaultValue: 0,
              props: { min: 0, max: 5, options: [{ label: "不限", value: 0 }] },
            },
          ],
        },
      ],
      [],
      []
    );
    expect(catalog.tools[0].runMode).toBe("main-only");
    expect(JSON.parse(JSON.stringify(catalog.tools[0].settings))).toMatchObject(
      [
        { defaultValue: false },
        {
          defaultValue: 0,
          options: [{ value: 0, label: "不限" }],
          range: { min: 0, max: 5 },
        },
      ]
    );
  });

  it("describes dynamic controls without evaluating callbacks against a fabricated configuration", () => {
    const evaluate = vi.fn(() => {
      throw new Error("requires live configuration");
    });
    const reference = describeSetting({
      id: "dynamic",
      label: "动态设置",
      modelPath: "dynamic",
      hint: "说明",
      keywords: "",
      component: "ElSelect",
      visible: evaluate,
      options: evaluate,
      props: evaluate,
      manual: {
        condition: "选择支持此能力的模型后显示。",
        effect: "保存后用于后续请求。",
      },
    });
    expect(reference.dynamic).toEqual({
      visibility: true,
      options: true,
      props: true,
    });
    expect(reference.manual?.condition).toBe("选择支持此能力的模型后显示。");
    expect(reference.options).toBeUndefined();
    expect(reference.range).toBeUndefined();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("encodes deep-link arguments and preserves page selection when resolving a setting module", () => {
    expect(
      manualLocationHref({
        path: "/example",
        query: { tab: "a&b", name: "中文 空格" },
      })
    ).toBe("/example?tab=a%26b&name=%E4%B8%AD%E6%96%87%20%E7%A9%BA%E6%A0%BC");
    expect(
      settingsLocation("theme-colors", { from: "help", section: "about" })
    ).toEqual({
      path: "/settings",
      query: { from: "help", section: "appearance" },
    });
  });
});
