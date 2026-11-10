// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  cancel: vi.fn(),
  remove: vi.fn(),
  refresh: vi.fn(),
  open: vi.fn(),
  events: [] as string[],
}));
vi.mock("../stores/transcriptionStore", () => ({
  useTranscriptionStore: () => ({
    cancelTask: mocks.cancel,
    refreshTasks: mocks.refresh,
  }),
}));
vi.mock("../result-state", () => ({ openTranscriptionResult: mocks.open }));
import { useTranscriptionManager } from "../composables/useTranscriptionManager";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.events = [];
  mocks.remove.mockImplementation(async () => {
    mocks.events.push("deleted");
  });
  mocks.refresh.mockImplementation(async () => {
    mocks.events.push("refreshed");
  });
  mocks.open.mockResolvedValue({ remove: mocks.remove });
});
it("forwards explicit cancellation to the background owner", async () => {
  await useTranscriptionManager().cancelTask("asset");
  expect(mocks.cancel).toHaveBeenCalledWith("asset");
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("uses the revision-bound background deletion and refreshes after acknowledgement", async () => {
  await useTranscriptionManager().deleteTranscription("asset");
  expect(mocks.events).toEqual(["deleted", "refreshed"]);
  expect(mocks.open).toHaveBeenCalledWith("asset");
  expect(mocks.cancel).not.toHaveBeenCalled();
});
it("keeps the caller's draft and skips refresh when deletion is unconfirmed", async () => {
  mocks.remove.mockRejectedValueOnce(Error("disconnected"));
  const draft = {
    remove: mocks.remove,
    snapshot: { assetId: "asset", revision: "a".repeat(64), text: "original" },
    save: vi.fn(),
  };
  await expect(
    useTranscriptionManager().deleteTranscription("asset", draft)
  ).rejects.toThrow("disconnected");
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it("does not turn a confirmed deletion into a second destructive request when cache refresh fails", async () => {
  mocks.refresh.mockRejectedValueOnce(Error("read unavailable"));
  await useTranscriptionManager().deleteTranscription("asset");
  expect(mocks.remove).toHaveBeenCalledOnce();
});
