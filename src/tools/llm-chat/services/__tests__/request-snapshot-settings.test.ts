// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  listen: vi.fn(),
  listener: undefined as undefined | (() => void),
}));
vi.mock("@/services/backend-request-snapshot-settings-client", () => ({
  requestSnapshotSettingsClient: { read: mocks.read, save: mocks.save },
}));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
const saved = (revision = "base", enabled = true, saveTextPreview = false) => ({
  revision,
  config: { enabled, saveTextPreview },
});
beforeEach(() => {
  vi.resetModules();
  mocks.read.mockReset();
  mocks.save.mockReset();
  mocks.listen.mockReset();
  mocks.listener = undefined;
  mocks.listen.mockImplementation(async (_: string, listener: () => void) => {
    mocks.listener = listener;
    return () => {};
  });
});
it("subscribes before the shared cold read and refreshes a clean editor across windows", async () => {
  const state = await import("../request-snapshot-settings");
  mocks.read.mockResolvedValue(saved());
  await Promise.all([
    state.loadSnapshotSettings(),
    state.loadSnapshotSettings(),
  ]);
  expect(mocks.read).toHaveBeenCalledOnce();
  expect(mocks.listen).toHaveBeenCalledOnce();
  expect(mocks.listen.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.read.mock.invocationCallOrder[0]
  );
  mocks.read.mockResolvedValue(saved("remote", false, true));
  mocks.listener?.();
  await vi.waitFor(() =>
    expect(state.snapshotSettings.value).toEqual(
      saved("remote", false, true).config
    )
  );
});
it("retains dirty edits and their original revision on invalidation, and exposes explicit reload", async () => {
  const state = await import("../request-snapshot-settings");
  mocks.read.mockResolvedValue(saved());
  await state.loadSnapshotSettings();
  state.snapshotSettings.value.saveTextPreview = true;
  mocks.read.mockResolvedValue(saved("remote", false));
  mocks.listener?.();
  await Promise.resolve();
  expect(state.snapshotSettings.value).toEqual(
    saved("base", true, true).config
  );
  expect(mocks.read).toHaveBeenCalledOnce();
  mocks.save.mockRejectedValue(Error("其他窗口已更新，请重新加载"));
  await expect(state.saveSnapshotSettings()).rejects.toThrow("其他窗口已更新");
  expect(mocks.save.mock.calls[0][0]).toMatchObject({
    expectedRevision: "base",
    config: saved("base", true, true).config,
  });
  expect(state.snapshotSettingsState.hasPendingSave.value).toBe(true);
  await state.reloadSnapshotSettings();
  expect(state.snapshotSettings.value).toEqual(saved("remote", false).config);
  expect(state.snapshotSettingsState.hasPendingSave.value).toBe(false);
});
it("retries an uncertain accepted write with the same identity and preserves later edits", async () => {
  const state = await import("../request-snapshot-settings");
  mocks.read.mockResolvedValue(saved());
  await state.loadSnapshotSettings();
  state.snapshotSettings.value.enabled = false;
  mocks.save
    .mockRejectedValueOnce(Error("回执丢失"))
    .mockResolvedValue({ revision: "accepted" });
  await expect(state.saveSnapshotSettings()).rejects.toThrow("回执丢失");
  const command = structuredClone(mocks.save.mock.calls[0][0]);
  state.snapshotSettings.value.saveTextPreview = true;
  await state.saveSnapshotSettings();
  expect(mocks.save.mock.calls[1][0]).toEqual(command);
  expect(mocks.save.mock.calls[2][0]).toMatchObject({
    expectedRevision: "accepted",
    config: { enabled: false, saveTextPreview: true },
  });
  expect(state.snapshotSettingsState.hasPendingSave.value).toBe(false);
  expect(state.snapshotSettingsState.dirty.value).toBe(false);
});
it("keeps read failures retryable and reestablishes a failed subscription on the next open", async () => {
  const state = await import("../request-snapshot-settings");
  mocks.listen.mockRejectedValueOnce(Error("监听不可用"));
  mocks.read.mockRejectedValueOnce(Error("读取失败"));
  await expect(state.loadSnapshotSettings()).rejects.toThrow("读取失败");
  await expect(state.saveSnapshotSettings()).rejects.toThrow("读取失败");
  expect(mocks.save).not.toHaveBeenCalled();
  mocks.read.mockResolvedValue(saved());
  await state.loadSnapshotSettings();
  expect(mocks.listen).toHaveBeenCalledTimes(2);
  expect(state.snapshotSettingsState.ready.value).toBe(true);
});
