import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  cancel: vi.fn(),
  remove: vi.fn(),
  hide: vi.fn(),
  events: [] as string[],
  store: { tasks: [{ id: "task", assetId: "asset" }] },
}));
vi.mock("@/composables/useAssetManager", () => ({ assetManagerEngine: {} }));
vi.mock("@/services/backend-assets-client", () => ({
  invokeAsset: mocks.remove,
}));
vi.mock("../stores/transcriptionStore", () => ({
  useTranscriptionStore: () => ({
    ...mocks.store,
    cancelTask: mocks.cancel,
    removeTask: mocks.hide,
  }),
}));
vi.mock("@/utils/encoding", () => ({ smartDecode: vi.fn() }));
import { useTranscriptionManager } from "../composables/useTranscriptionManager";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.events = [];
  mocks.cancel.mockImplementation(async () => {
    mocks.events.push("drained");
  });
  mocks.remove.mockImplementation(async () => {
    mocks.events.push("removed");
  });
  mocks.hide.mockImplementation(async () => {
    mocks.events.push("hidden");
  });
});
it("forwards explicit cancellation to the background owner", async () => {
  await useTranscriptionManager().cancelTask("asset");
  expect(mocks.cancel).toHaveBeenCalledWith("asset");
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("waits for cancellation drain before removing derived data and history", async () => {
  await useTranscriptionManager().deleteTranscription("asset");
  expect(mocks.events).toEqual(["drained", "removed", "hidden"]);
  expect(mocks.remove).toHaveBeenCalledWith("remove_asset_derived_data", {
    assetId: "asset",
    key: "transcription",
  });
  expect(mocks.hide).toHaveBeenCalledWith("task");
});
it("leaves derived data intact if cancellation is unconfirmed", async () => {
  mocks.cancel.mockRejectedValueOnce(Error("disconnected"));
  await expect(
    useTranscriptionManager().deleteTranscription("asset")
  ).rejects.toThrow("disconnected");
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.hide).not.toHaveBeenCalled();
});
