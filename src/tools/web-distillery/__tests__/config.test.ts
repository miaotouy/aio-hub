import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDefaultWebDistilleryConfig } from "@/shared/web-distillery/settings";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  listener: undefined as undefined | (() => void),
}));
vi.mock("@/services/backend-distillery-settings-client", () => ({
  distillerySettingsClient: { read: mocks.read, save: mocks.save },
}));
vi.mock("@/platform/native/events", () => ({
  listen: vi.fn(async (_: string, listener: () => void) => {
    mocks.listener = listener;
    return () => {};
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.listener = undefined;
});
afterEach(() => vi.useRealTimers());
const saved = (revision = "first") => ({
  config: createDefaultWebDistilleryConfig(),
  revision,
});
it("deduplicates cold reads while execution receives the latest saved snapshot instead of an editor draft", async () => {
  const config = await import("../config");
  const first = saved();
  first.config.jina.apiKey = "fixture-key";
  mocks.read.mockResolvedValue(first);
  const [a, b] = await Promise.all([
    config.ensureDistilleryConfig(),
    config.ensureDistilleryConfig(),
  ]);
  expect(a).toBe(b);
  expect(a).toBe(config.distilleryConfig.value);
  expect(a.jina.apiKey).toBe("fixture-key");
  expect(mocks.read).toHaveBeenCalledTimes(1);
  a.defaultCleanMode = true;
  const latest = saved("next");
  latest.config.network.timeout = 30000;
  mocks.read.mockResolvedValue(latest);
  const snapshot = await config.readSavedDistilleryConfig();
  expect(snapshot.defaultCleanMode).toBe(false);
  expect(snapshot.network.timeout).toBe(30000);
  expect(config.distilleryConfig.value.defaultCleanMode).toBe(true);
});
it("retains an uncertain immutable save for retry and subsequently saves edits made while it was pending", async () => {
  const config = await import("../config");
  mocks.read.mockResolvedValue(saved());
  await config.ensureDistilleryConfig();
  config.distilleryConfig.value.jina.apiKey = "fixture-first";
  mocks.save
    .mockRejectedValueOnce(Error("保存回执暂时不可用"))
    .mockResolvedValue({ revision: "accepted" });
  await expect(config.saveDistilleryConfig()).rejects.toThrow(
    "保存回执暂时不可用"
  );
  const first = structuredClone(mocks.save.mock.calls[0][0]);
  config.distilleryConfig.value.jina.apiKey = "fixture-second";
  expect(config.distillerySettings.hasPendingSave.value).toBe(true);
  await config.distillerySettings.retry();
  await config.saveDistilleryConfig();
  expect(mocks.save.mock.calls[1][0]).toEqual(first);
  expect(mocks.save.mock.calls[2][0]).toMatchObject({
    expectedRevision: "accepted",
    config: { jina: { apiKey: "fixture-second" } },
  });
  expect(config.distillerySettings.dirty.value).toBe(false);
});
it("refreshes clean editors on invalidation and preserves dirty drafts until an explicit reload", async () => {
  const config = await import("../config");
  mocks.read.mockResolvedValue(saved());
  await config.ensureDistilleryConfig();
  const external = saved("remote");
  external.config.defaultCleanMode = true;
  mocks.read.mockResolvedValue(external);
  mocks.listener?.();
  await vi.waitFor(() =>
    expect(config.distilleryConfig.value.defaultCleanMode).toBe(true)
  );
  config.distilleryConfig.value.lastUrl = "https://draft.test";
  const calls = mocks.read.mock.calls.length;
  mocks.listener?.();
  await Promise.resolve();
  expect(config.distilleryConfig.value.lastUrl).toBe("https://draft.test");
  expect(mocks.read).toHaveBeenCalledTimes(calls);
  const latest = saved("newest");
  latest.config.lastUrl = "https://saved.test";
  mocks.read.mockResolvedValue(latest);
  await config.reloadDistilleryConfig();
  expect(config.distilleryConfig.value.lastUrl).toBe("https://saved.test");
});
