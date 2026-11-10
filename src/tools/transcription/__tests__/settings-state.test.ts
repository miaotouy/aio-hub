import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDefaultTranscriptionConfig } from "@/shared/transcription/settings";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  listener: undefined as undefined | (() => void),
}));
vi.mock("@/services/backend-transcription-settings-client", () => ({
  transcriptionSettingsClient: { read: mocks.read, save: mocks.save },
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
  config: createDefaultTranscriptionConfig(),
  revision,
});
it("deduplicates cold reads while execution receives the latest saved snapshot instead of an editor draft", async () => {
  const config = await import("../settings-state");
  const first = saved();
  first.config.image.modelIdentifier = "fixture-key";
  mocks.read.mockResolvedValue(first);
  const [a, b] = await Promise.all([
    config.ensureTranscriptionConfig(),
    config.ensureTranscriptionConfig(),
  ]);
  expect(a).toBe(b);
  expect(a).toBe(config.transcriptionConfig.value);
  expect(a.image.modelIdentifier).toBe("fixture-key");
  expect(mocks.read).toHaveBeenCalledTimes(1);
  a.autoStartOnImport = false;
  const latest = saved("next");
  latest.config.timeout = 30000;
  mocks.read.mockResolvedValue(latest);
  const snapshot = await config.readSavedTranscriptionConfig();
  expect(snapshot.autoStartOnImport).toBe(true);
  expect(snapshot.timeout).toBe(30000);
  expect(config.transcriptionConfig.value.autoStartOnImport).toBe(false);
});
it("retains an uncertain immutable save for retry and subsequently saves edits made while it was pending", async () => {
  const config = await import("../settings-state");
  mocks.read.mockResolvedValue(saved());
  await config.ensureTranscriptionConfig();
  config.transcriptionConfig.value.image.modelIdentifier = "fixture-first";
  mocks.save
    .mockRejectedValueOnce(Error("保存回执暂时不可用"))
    .mockResolvedValue({ revision: "accepted" });
  await expect(config.saveTranscriptionConfig()).rejects.toThrow(
    "保存回执暂时不可用"
  );
  const first = structuredClone(mocks.save.mock.calls[0][0]);
  config.transcriptionConfig.value.image.modelIdentifier = "fixture-second";
  expect(config.transcriptionSettings.hasPendingSave.value).toBe(true);
  await config.transcriptionSettings.retry();
  await config.saveTranscriptionConfig();
  expect(mocks.save.mock.calls[1][0]).toEqual(first);
  expect(mocks.save.mock.calls[2][0]).toMatchObject({
    expectedRevision: "accepted",
    config: { image: { modelIdentifier: "fixture-second" } },
  });
  expect(config.transcriptionSettings.dirty.value).toBe(false);
});
it("refreshes clean editors on invalidation and preserves dirty drafts until an explicit reload", async () => {
  const config = await import("../settings-state");
  mocks.read.mockResolvedValue(saved());
  await config.ensureTranscriptionConfig();
  const external = saved("remote");
  external.config.autoStartOnImport = false;
  mocks.read.mockResolvedValue(external);
  mocks.listener?.();
  await vi.waitFor(() =>
    expect(config.transcriptionConfig.value.autoStartOnImport).toBe(false)
  );
  config.transcriptionConfig.value.customPrompt = "draft prompt";
  const calls = mocks.read.mock.calls.length;
  mocks.listener?.();
  await Promise.resolve();
  expect(config.transcriptionConfig.value.customPrompt).toBe("draft prompt");
  expect(mocks.read).toHaveBeenCalledTimes(calls);
  const latest = saved("newest");
  latest.config.customPrompt = "saved prompt";
  mocks.read.mockResolvedValue(latest);
  await config.reloadTranscriptionConfig();
  expect(config.transcriptionConfig.value.customPrompt).toBe("saved prompt");
});

it("keeps load failures read-only and only reports a reset as accepted after a successful save", async () => {
  const config = await import("../settings-state");
  mocks.read.mockRejectedValueOnce(Error("配置暂时无法读取"));
  await expect(config.ensureTranscriptionConfig()).rejects.toThrow(
    "配置暂时无法读取"
  );
  config.saveTranscriptionConfigDebounced();
  expect(mocks.save).not.toHaveBeenCalled();
  const previous = saved();
  previous.config.timeout = 360;
  mocks.read.mockResolvedValue(previous);
  await config.ensureTranscriptionConfig();
  mocks.save.mockRejectedValueOnce(Error("磁盘写入失败"));
  await expect(config.resetTranscriptionConfig()).rejects.toThrow(
    "磁盘写入失败"
  );
  expect(config.transcriptionSettings.hasPendingSave.value).toBe(true);
  const original = structuredClone(mocks.save.mock.calls[0][0]);
  mocks.save.mockResolvedValue({ revision: "reset-accepted" });
  await config.transcriptionSettings.retry();
  expect(mocks.save.mock.calls[1][0]).toEqual(original);
  expect(config.transcriptionSettings.dirty.value).toBe(false);
});
it("debounces editor changes and cancels obsolete timers when explicitly reloading", async () => {
  vi.useFakeTimers();
  const config = await import("../settings-state");
  mocks.read.mockResolvedValue(saved());
  mocks.save.mockResolvedValue({ revision: "saved" });
  await config.ensureTranscriptionConfig();
  config.transcriptionConfig.value.timeout = 240;
  config.saveTranscriptionConfigDebounced();
  await vi.advanceTimersByTimeAsync(250);
  config.transcriptionConfig.value.timeout = 300;
  config.saveTranscriptionConfigDebounced();
  await vi.advanceTimersByTimeAsync(399);
  expect(mocks.save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0][0].config.timeout).toBe(300);
  config.transcriptionConfig.value.timeout = 360;
  config.saveTranscriptionConfigDebounced();
  await config.reloadTranscriptionConfig();
  await vi.advanceTimersByTimeAsync(500);
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(config.transcriptionConfig.value.timeout).toBe(saved().config.timeout);
});
