// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { useStartupStore } from "./startupStore";
import type { StartupSnapshot } from "@/shared/runtime/startup";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  events: new Map<string, () => void>(),
}));
vi.mock("@/services/backend-startup-client", () => ({
  backendStartupClient: { read: mocks.read, setEnabled: mocks.save },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle() {} }),
}));
vi.mock("@/platform/native/events", () => ({
  listen: async (name: string, callback: () => void) => {
    mocks.events.set(name, callback);
    return () => mocks.events.delete(name);
  },
}));
const snapshot = (enabled = false, revision = "initial"): StartupSnapshot => ({
  generation: "fixture",
  tasks: [
    {
      id: "fixture",
      label: "Fixture",
      revision,
      state: { enabled, consecutiveFailures: 0 },
    },
  ],
});
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.events.clear();
  pinia = createPinia();
  setActivePinia(pinia);
  mocks.read.mockResolvedValue(snapshot());
});
afterEach(() => disposePinia(pinia));
// Protects pending command identity, multi-window updates and recovery from obsolete edits.
it("preserves uncertain saves across invalidation and retries the original command while releasing observation on disposal", async () => {
  const store = useStartupStore();
  await store.initPromise;
  mocks.save
    .mockRejectedValueOnce(Error("reply unavailable"))
    .mockResolvedValueOnce(snapshot(true, "saved"));
  expect(await store.setEnabled("fixture", true)).toBe(false);
  const command = structuredClone(mocks.save.mock.calls[0][0]);
  mocks.events.get("startup://changed")!();
  await flushPromises();
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(store.hasPendingSave).toBe(true);
  expect(await store.setEnabled("fixture", false)).toBe(false);
  mocks.read.mockResolvedValue(snapshot(true, "saved"));
  expect(await store.retry()).toBe(true);
  await flushPromises();
  expect(mocks.save.mock.calls[1][0]).toEqual(command);
  expect(store.snapshot?.tasks[0].state.enabled).toBe(true);
  disposePinia(pinia);
  expect(mocks.events.size).toBe(0);
});
it("requires explicit reload after conflict, then uses the new task revision for a manual reset", async () => {
  const store = useStartupStore();
  await store.initPromise;
  mocks.save.mockRejectedValueOnce(Error("configuration changed"));
  await store.setEnabled("fixture", true);
  mocks.read.mockResolvedValue({
    generation: "fixture",
    tasks: [
      {
        ...snapshot().tasks[0],
        revision: "new",
        state: { enabled: false, autoDisabled: true, consecutiveFailures: 3 },
      },
    ],
  });
  expect(await store.reload()).toBe(true);
  expect(store.hasPendingSave).toBe(false);
  expect(store.snapshot?.tasks[0].state.autoDisabled).toBe(true);
  mocks.save.mockResolvedValue(snapshot(true, "recovered"));
  await store.setEnabled("fixture", true);
  expect(mocks.save.mock.calls[1][0]).toMatchObject({
    id: "fixture",
    enabled: true,
    expectedRevision: "new",
  });
  expect(store.snapshot?.tasks[0].revision).toBe("recovered");
});
