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
      retiredBindingsCleanup: { agentCount: 2, toolNames: ["目录树"] },
    })
    .mockResolvedValue(snapshot);
  await backendAgentsClient.list();
  await backendAgentsClient.list();
  await nextTick();
  setActivePinia(createPinia());
  expect(useNotificationStore().notifications).toEqual([
    expect.objectContaining({
      content: expect.stringMatching(/2 个智能体.*目录树/),
      read: false,
    }),
  ]);
});
