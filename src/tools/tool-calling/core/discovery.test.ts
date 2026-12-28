// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { createToolDiscoveryService } from "./discovery";

vi.mock("@/services/backend-tools-client", () => ({ backendToolsClient: {} }));
vi.mock("@/stores/tools", () => ({
  useToolsStore: () => ({
    tools: ["recall", "plugin-demo", "media-generator"].map((name) => ({
      path: "/" + name,
      icon: name,
    })),
  }),
}));
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: {
    list: () =>
      [
        "recall-basic",
        "media-generator:agent",
        "process",
        "sub-agent",
        "media",
      ].map((id) => ({
        id,
        factoryId: id === "media" ? "plugin:demo" : undefined,
        methods: [{ name: "query", agentCallable: true }],
      })),
  },
}));

it("按实际页面或所属插件取图标，保留调用 ID，区分没有页面的内置工具", () => {
  const tools = createToolDiscoveryService().getDiscoveredMethods();
  const icons = new Map(tools.map((tool) => [tool.toolId, tool.icon]));
  expect(icons.get("recall-basic")).toBe("recall");
  expect(icons.get("media-generator:agent")).toBe("media-generator");
  expect(icons.get("media")).toBe("plugin-demo");
  expect(icons.get("process")).toBeTruthy();
  expect(icons.get("sub-agent")).toBeTruthy();
  expect(icons.get("process")).not.toBe(icons.get("sub-agent"));
});
