// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope } from "vue";
import { expect, it, vi } from "vitest";
vi.mock("@/services/app-updater", () => ({
  checkForAppUpdate: vi.fn(),
  downloadAndInstallAppUpdate: vi.fn(),
  relaunchApp: vi.fn(),
  setStoredUpdateChannel: vi.fn(),
  getActiveUpdateChannel: () => "stable",
}));
import { checkForAppUpdate } from "@/services/app-updater";
import { useAppUpdater } from "../useAppUpdater";
it("closes the previous update when checking again and publishes actionable check failures", async () => {
  const scope = effectScope();
  const state = scope.run(() => useAppUpdater())!;
  const close = vi.fn(async () => {});
  vi.mocked(checkForAppUpdate).mockResolvedValueOnce({
    available: true,
    info: { version: "2.0.0", installable: true },
    update: { close },
  } as never);
  await state.checkForUpdates();
  expect(state.canInstallUpdate.value).toBe(true);
  vi.mocked(checkForAppUpdate).mockRejectedValueOnce(
    new Error("network unavailable")
  );
  await expect(state.checkForUpdates()).rejects.toThrow("network unavailable");
  expect(close).toHaveBeenCalledOnce();
  expect(state.status.value).toBe("failed");
  expect(state.lastError.value).toBe("network unavailable");
  expect(state.canInstallUpdate.value).toBe(false);
  scope.stop();
});
it("closes an update that arrives after the settings page has been disposed", async () => {
  const scope = effectScope();
  const state = scope.run(() => useAppUpdater())!;
  let resolve!: (value: never) => void;
  const close = vi.fn(async () => {});
  vi.mocked(checkForAppUpdate).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const checking = state.checkForUpdates();
  await Promise.resolve();
  scope.stop();
  resolve({
    available: true,
    info: { version: "2.0.0", installable: true },
    update: { close },
  } as never);
  await checking;
  expect(close).toHaveBeenCalledOnce();
  expect(state.canInstallUpdate.value).toBe(false);
});
