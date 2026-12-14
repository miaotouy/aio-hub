// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { createPinia, setActivePinia } from "pinia";
import { expect, it, vi } from "vitest";
import { useNotificationStore } from "@/stores/notification";
import { initializeUpgradeFlow, refreshUpgradeFlow } from "..";
import type { AppLifecycleState } from "../types";

const fixture = vi.hoisted(() => ({
  appVersion: "2.0.0",
  lifecycle: {
    schemaVersion: 1,
    lastLaunchedVersion: "1.0.0",
    releaseNotes: {},
  } as AppLifecycleState,
}));

vi.mock("@/config/appContext", () => ({
  getAppContext: () => ({ appVersion: fixture.appVersion }),
}));

vi.mock("@/services/guided-flow", () => ({
  guidedFlowManager: {
    initialize: async () => {},
    getState: () => undefined,
  },
}));

vi.mock("@/utils/configManager", () => ({
  createConfigManager: () => ({
    load: async () => fixture.lifecycle,
    save: async (state: AppLifecycleState) => {
      fixture.lifecycle = state;
    },
  }),
}));

vi.mock("../releases", () => ({
  registerBuiltInReleaseNotes: () => {},
}));

vi.mock("../upgradeFlowComposer", () => ({}));

it("publishes a notification for each upgrade, even without release notes", async () => {
  localStorage.clear();
  localStorage.setItem("app-notifications-initialized", "true");
  setActivePinia(createPinia());
  const store = useNotificationStore();

  await initializeUpgradeFlow();
  await refreshUpgradeFlow();
  expect(store.notifications).toEqual([
    expect.objectContaining({
      type: "system",
      read: false,
      content: "已从 v1.0.0 升级到 v2.0.0。",
    }),
  ]);

  fixture.appVersion = "1.0.0";
  await initializeUpgradeFlow();
  expect(store.notifications).toHaveLength(1);

  fixture.appVersion = "2.0.0";
  await initializeUpgradeFlow();
  expect(store.notifications).toHaveLength(2);
});

it("routes the rollout upgrade notice to the template comparison once, even across skipped versions", async () => {
  localStorage.clear();
  localStorage.setItem("app-notifications-initialized", "true");
  setActivePinia(createPinia());
  const store = useNotificationStore();
  fixture.appVersion = "0.8.0-alpha.3";
  await initializeUpgradeFlow();
  fixture.appVersion = "0.8.0-alpha.5";
  await initializeUpgradeFlow();
  await refreshUpgradeFlow();
  fixture.appVersion = "0.8.0-alpha.6";
  await initializeUpgradeFlow();
  expect(store.notifications.map((item) => item.metadata?.path)).toEqual([
    "/agent-manager?view=template-updates",
    undefined,
  ]);
});
