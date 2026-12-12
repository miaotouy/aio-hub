// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { defineComponent, markRaw } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import type { ToolConfig } from "@/presentation/tools";
import { useToolsStore } from "../tools";
import { useAppSettingsStore } from "../appSettingsStore";
import { appSettingsManager } from "@/utils/appSettings";

const TestIcon = markRaw(defineComponent({ template: "<span />" }));
const TestComponent = () => Promise.resolve(TestIcon);

function createTool(index: number): ToolConfig {
  return {
    name: `工具 ${index}`,
    path: `/tool-${index}`,
    icon: TestIcon,
    component: TestComponent,
    version: "1.0.0",
  };
}

describe("tools store", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.spyOn(appSettingsManager, "save").mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("persists more than six tiles and keeps missing tools in their slots across reordering and reload", async () => {
    const store = useToolsStore();
    const tools = Array.from({ length: 8 }, (_, i) => createTool(i + 1));
    store.tools.push(...tools);
    for (const tool of tools.slice(0, 7)) store.toggleHomeTile(tool.path);
    store.resizeHomeTile("/tool-1");
    store.removeTool("/tool-2");
    store.toggleHomeTile("/tool-8");
    store.reorderHomeTiles(["/tool-3", "/tool-1"]);
    await vi.runAllTimersAsync();
    const saved = vi.mocked(appSettingsManager.save).mock.lastCall![0];
    setActivePinia(createPinia());
    vi.spyOn(appSettingsManager, "load").mockResolvedValueOnce(saved);
    await useAppSettingsStore().load();
    const restored = useToolsStore();
    restored.tools.push(...tools);
    expect(restored.homeTiles).toEqual([
      { path: "/tool-3" },
      { path: "/tool-2" },
      { path: "/tool-1", size: "wide" },
      ...tools.slice(3).map(({ path }) => ({ path })),
    ]);
  });

  it("restores only registered opened tools and compacts stale cached records", () => {
    const store = useToolsStore();
    const tools = [createTool(1), createTool(2)];
    store.tools.push(...tools);
    localStorage.setItem(
      "app-opened-tools",
      JSON.stringify([
        tools[1].path,
        "/removed-tool",
        tools[1].path,
        tools[0].path,
      ])
    );

    store.initializeOrder();

    expect(store.openedToolPaths).toEqual([tools[1].path, tools[0].path]);
    expect(localStorage.getItem("app-opened-tools")).toBe(
      JSON.stringify([tools[1].path, tools[0].path])
    );
  });

  it("clears opened tools by removing the persisted cache", () => {
    const store = useToolsStore();
    const tool = createTool(1);
    store.tools.push(tool);
    store.openTool(tool.path);

    store.clearOpenedTools();

    expect(store.openedToolPaths).toEqual([]);
    expect(localStorage.getItem("app-opened-tools")).toBeNull();

    setActivePinia(createPinia());
    const restoredStore = useToolsStore();
    restoredStore.tools.push(tool);
    restoredStore.initializeOrder();
    expect(restoredStore.openedToolPaths).toEqual([]);
  });
});
