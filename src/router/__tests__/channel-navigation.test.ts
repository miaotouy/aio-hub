// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import router from "../index";

vi.mock("@/stores/tools", () => ({ useToolsStore: () => ({ tools: [] }) }));

it("opens a bookmarked settings channel in the workspace with its profile selected in the URL", async () => {
  const removeRoute = router.addRoute({
    path: "/channel-manager",
    component: { render: () => null },
  });
  try {
    await router.push("/settings?section=llm-service&profileId=example");
    expect(router.currentRoute.value.path).toBe("/channel-manager");
    expect(router.currentRoute.value.query).toEqual({
      tab: "llm-service",
      profileId: "example",
    });
  } finally {
    removeRoute();
    router.options.history.destroy();
    window.history.replaceState({}, "", "/");
  }
});
