// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  compileOperationMap,
  operationMapHtml,
  operationMapMarkdown,
} from "./operation-map";
import { createUiManual } from "./ui-manual";
import type { ManualOperationMap } from "../../src/shared/manual/types";

function fixture(): ManualOperationMap {
  return {
    summary: "Example",
    operations: [
      {
        id: "page",
        label: "页面",
        kind: "workspace",
        entry: "打开页面。",
        condition: "工具已启用。",
        location: { path: "/example", query: { tab: "models" } },
        persistence: "自动保存。",
        sources: ["src/example.vue"],
        children: [
          {
            id: "edit",
            label: "编辑",
            kind: "dialog",
            entry: "点击编辑。",
            condition: "已有选中项。",
            persistence: "确认后保存，取消放弃。",
            children: [
              {
                id: "confirm",
                label: "确定",
                kind: "action",
                entry: "点击确定。",
                result: "保存修改。",
              },
            ],
          },
        ],
      },
    ],
    workflows: [
      {
        id: "update",
        label: "更新",
        goal: "更新配置。",
        steps: [{ operation: "confirm", instruction: "确认修改。" }],
      },
    ],
  };
}

describe("operation map compilation", () => {
  it("keeps full navigation, conditions and the nearest save contract when a leaf is retrieved on its own", () => {
    const compiled = compileOperationMap("example", "Example", "1", fixture());
    expect(compiled.nodes.find(({ id }) => id === "confirm")).toMatchObject({
      parent: "edit",
      children: [],
      workspace: "page",
      breadcrumb: ["页面", "编辑", "确定"],
      entryPath: ["打开页面。", "点击编辑。", "点击确定。"],
      conditions: ["工具已启用。", "已有选中项。"],
      persistence: "确认后保存，取消放弃。",
      location: { path: "/example", query: { tab: "models" } },
      sources: ["src/example.vue"],
    });
    expect(operationMapMarkdown(compiled)).toContain("[确定](#confirm)");
  });

  it("rejects ambiguous operation IDs and workflows that cannot resolve their target", () => {
    const duplicate = fixture();
    duplicate.operations.push({ ...duplicate.operations[0] });
    expect(() =>
      compileOperationMap("example", "Example", "1", duplicate)
    ).toThrow("重复");
    const missing = fixture();
    missing.workflows[0].steps[0].operation = "removed-operation";
    expect(() =>
      compileOperationMap("example", "Example", "1", missing)
    ).toThrow("未知操作");
  });

  it("emits the same versioned map for LLM retrieval and offline preview while preserving literal script-like labels", () => {
    const map = fixture();
    const label = '</script><script>throw new Error("injected")</script>';
    map.operations[0].label = label;
    const { artifacts } = createUiManual(
      "version-under-review",
      [
        {
          definition: {
            id: "example",
            name: "Example",
            path: "/example",
            category: [],
            version: "1.0.0",
          },
          source: "example.definition.ts",
          operationMap: map,
        },
      ],
      [],
      []
    );
    const json = JSON.parse(artifacts["operations/example.json"]);
    expect(json.appVersion).toBe("version-under-review");
    expect(json.nodes[0].label).toBe(label);
    const html = operationMapHtml(json);
    const embedded = html.match(
      /<script type="application\/json" id="map-data">([\s\S]*?)<\/script>/
    )?.[1];
    expect(JSON.parse(embedded!)).toEqual(json);
    expect(embedded).not.toContain("</script>");
    expect(artifacts["operations/example.md"]).toContain("&lt;/script&gt;");
  });
});
