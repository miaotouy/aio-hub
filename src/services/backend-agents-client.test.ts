// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { expect, it, vi } from "vitest";
import { backendAgentsClient } from "./backend-agents-client";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { useNotificationStore } from "@/stores/notification";

vi.mock("./background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: vi.fn() },
}));

it("records a cleanup summary in notification history without duplicating it on list refresh", async () => {
  localStorage.clear();
  localStorage.setItem("app-notifications-initialized", "true");
  setActivePinia(createPinia());
  const snapshot = { agents: [], indexedCount: 0, issues: [] };
  vi.mocked(backgroundJsRuntimeBridge.call)
    .mockResolvedValueOnce({
      ...snapshot,
      retiredBindingsCleanup: {
        agents: [
          { name: "向导", changes: ["已移除旧绑定：目录树"] },
          { name: "编剧", changes: ["已移除旧绑定：目录搜索"] },
        ],
      },
    })
    .mockResolvedValue(snapshot);
  await backendAgentsClient.list();
  await backendAgentsClient.list();
  await nextTick();
  setActivePinia(createPinia());
  expect(useNotificationStore().notifications).toEqual([
    expect.objectContaining({
      title: "2 个智能体配置已迁移",
      content:
        "「向导」已移除旧绑定：目录树。\n「编剧」已移除旧绑定：目录搜索。",
      read: false,
    }),
  ]);
});
