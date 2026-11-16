// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import type { AppUpdater, UpdateCheckResult } from "electron-updater";
import { AppUpdates } from "./app-updates";
let fake: EventEmitter & {
  checkForUpdates: ReturnType<typeof vi.fn>;
  downloadUpdate: ReturnType<typeof vi.fn>;
  quitAndInstall: ReturnType<typeof vi.fn>;
  allowPrerelease?: boolean;
  allowDowngrade?: boolean;
  autoDownload?: boolean;
  autoInstallOnAppQuit?: boolean;
};
let manager: AppUpdates,
  cancel: ReturnType<typeof vi.fn>,
  emit: ReturnType<typeof vi.fn>;
let result: UpdateCheckResult;
beforeEach(() => {
  cancel = vi.fn();
  emit = vi.fn();
  result = {
    isUpdateAvailable: true,
    updateInfo: {
      version: "2.0.0",
      releaseDate: "2026-11-16",
      files: [],
      releaseNotes: "Changes",
    },
    cancellationToken: { cancel },
  } as unknown as UpdateCheckResult;
  fake = Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn(async () => result),
    downloadUpdate: vi.fn(async () => ["installer.exe"]),
    quitAndInstall: vi.fn(),
  });
  manager = new AppUpdates({
    available: async () => true,
    create: () => fake as unknown as AppUpdater,
    version: "1.0.0",
    emit,
    report: vi.fn(),
  });
});
it("selects stable/prerelease without downgrades and invalidates old update handles", async () => {
  const old = await manager.check(1, { channel: "stable" });
  expect(old).toMatchObject({
    version: "2.0.0",
    currentVersion: "1.0.0",
    body: "Changes",
  });
  expect(fake).toMatchObject({
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: false,
  });
  await manager.check(1, { channel: "prerelease" });
  expect(fake.allowPrerelease).toBe(true);
  await expect(
    manager.download(1, { id: old!.id, event: "updater:test" })
  ).rejects.toThrow("更新已失效");
});
it("streams byte deltas only to the owner, stages installation explicitly and yields it once after shutdown", async () => {
  const update = await manager.check(1, { channel: "stable" });
  await expect(
    manager.download(2, { id: update!.id, event: "updater:test" })
  ).rejects.toThrow("更新已失效");
  expect(() => manager.install(1, update!.id)).toThrow("请先下载");
  fake.downloadUpdate.mockImplementation(async () => {
    fake.emit("download-progress", { total: 100, transferred: 25 });
    fake.emit("download-progress", { total: 100, transferred: 100 });
    return ["installer.exe"];
  });
  await manager.download(1, { id: update!.id, event: "updater:test" });
  expect(emit.mock.calls).toEqual([
    [1, "updater:test", { event: "Started", data: { contentLength: 100 } }],
    [1, "updater:test", { event: "Progress", data: { chunkLength: 25 } }],
    [1, "updater:test", { event: "Progress", data: { chunkLength: 75 } }],
    [1, "updater:test", { event: "Finished" }],
  ]);
  expect(manager.hasPendingInstall).toBe(false);
  manager.install(1, update!.id);
  expect(fake.quitAndInstall).not.toHaveBeenCalled();
  manager.shutdown();
  manager.takeInstallation()!();
  expect(fake.quitAndInstall).toHaveBeenCalledWith(false, true);
  expect(manager.takeInstallation()).toBeUndefined();
});
it("cancels page-owned downloads and suppresses their late completion events", async () => {
  const update = await manager.check(1, { channel: "stable" });
  let finish!: () => void;
  fake.downloadUpdate.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const downloading = manager.download(1, {
    id: update!.id,
    event: "updater:test",
  });
  manager.disposeOwner(2);
  expect(cancel).not.toHaveBeenCalled();
  manager.disposeOwner(1);
  expect(cancel).toHaveBeenCalledOnce();
  finish();
  await expect(downloading).rejects.toThrow("已取消");
  expect(emit).not.toHaveBeenCalled();
});
it("keeps a timed-out provider reserved until it settles, then allows a fresh check", async () => {
  let finish!: (value: UpdateCheckResult) => void;
  fake.checkForUpdates.mockImplementationOnce(
    () =>
      new Promise<UpdateCheckResult>((resolve) => {
        finish = resolve;
      })
  );
  await expect(
    manager.check(1, { channel: "stable", timeout: 5 })
  ).rejects.toThrow("超时");
  await expect(manager.check(1, { channel: "stable" })).rejects.toThrow(
    "正在进行"
  );
  finish(result);
  await Promise.resolve();
  await Promise.resolve();
  expect(await manager.check(1, { channel: "stable" })).toMatchObject({
    version: "2.0.0",
  });
});
it("rejects a late package probe after navigation and leaves no update handle", async () => {
  let finish!: (value: boolean) => void;
  manager = new AppUpdates({
    available: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    create: () => fake as unknown as AppUpdater,
    version: "1.0.0",
    emit,
    report: vi.fn(),
  });
  const checking = manager.check(1, { channel: "stable" });
  manager.disposeOwner(1);
  finish(true);
  await expect(checking).rejects.toThrow("页面已关闭");
  expect(fake.checkForUpdates).not.toHaveBeenCalled();
});
it("routes unsupported installation formats to manual download without opening the updater", async () => {
  const create = vi.fn();
  manager = new AppUpdates({
    available: async () => false,
    create,
    version: "1.0.0",
    emit,
    report: vi.fn(),
  });
  await expect(manager.check(1, { channel: "stable" })).rejects.toMatchObject({
    code: "UPDATER_MANUAL_DOWNLOAD",
  });
  expect(create).not.toHaveBeenCalled();
});
