// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import { createApp } from "vue";
import { flushPromises } from "@vue/test-utils";
vi.mock("@/stores/tools", () => ({ useToolsStore: () => ({ tools: [] }) }));
vi.mock("../../views/HomePage.vue", () => ({
  default: { render: () => null },
}));
vi.mock(
  "../../tools/web-canvas/components/window/CanvasWindowContainer.vue",
  () => ({ default: { render: () => null } })
);
it("preserves a dedicated preview URL while initial navigation is pending", async () => {
  const initial = "/canvas-window/cp_20261109_abc123";
  window.history.replaceState({}, "", initial);
  const { default: router, refreshCurrentRoute } = await import("../index");
  try {
    refreshCurrentRoute();
    await flushPromises();
    expect(window.location.pathname).toBe(initial);
    const app = createApp({ render: () => null });
    app.use(router);
    await router.isReady();
    expect(router.currentRoute.value.path).toBe(initial);
  } finally {
    router.options.history.destroy();
    window.history.replaceState({}, "", "/");
  }
});
