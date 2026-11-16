// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ electron: true, channel: "stable" }));
vi.mock("@/platform/core/env", () => ({
  isElectronRuntime: () => state.electron,
}));
vi.mock("@/platform/native/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@/platform/native/updater", () => ({ check: vi.fn() }));
vi.mock("@/platform/native/process", () => ({ relaunch: vi.fn() }));
vi.mock("@/platform/electron/updater", () => ({
  checkElectronUpdate: vi.fn(),
  getElectronUpdateTarget: async () => ({
    platform: "win32",
    arch: "x64",
    kind: "portable",
  }),
}));
vi.mock("@/stores/appSettingsStore", () => ({
  useAppSettingsStore: () => ({ settings: { updateChannel: state.channel } }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
import { check } from "@/platform/native/updater";
import { checkElectronUpdate } from "@/platform/electron/updater";
import { checkForAppUpdate } from "../app-updater";
const fetcher = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  state.electron = true;
  state.channel = "stable";
  vi.stubGlobal("fetch", fetcher);
});
function release(version: string, prerelease = false, electron = true) {
  const name = electron
    ? `AIO-Hub-Electron-${version}-x64-Portable.exe`
    : "AIO-Hub-setup.exe";
  return {
    tag_name: "v" + version,
    prerelease,
    assets: [
      {
        name,
        browser_download_url: `https://github.com/miaotouy/aio-hub/releases/download/v${version}/${name}`,
      },
    ],
  };
}
it("checks Electron stable and prerelease through its own updater", async () => {
  vi.mocked(checkElectronUpdate).mockResolvedValue({
    version: "2.0.0",
    currentVersion: "1.0.0",
  } as never);
  expect((await checkForAppUpdate()).info).toMatchObject({
    source: "electron",
    installable: true,
    version: "2.0.0",
  });
  state.channel = "prerelease";
  await checkForAppUpdate({ timeoutMs: 5000 });
  expect(checkElectronUpdate).toHaveBeenLastCalledWith("prerelease", {
    timeout: 5000,
  });
  expect(check).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});
it("falls back to the newest compatible Electron artifact in the selected channel", async () => {
  vi.mocked(checkElectronUpdate).mockRejectedValue({
    code: "UPDATER_MANUAL_DOWNLOAD",
  });
  fetcher.mockResolvedValue({
    ok: true,
    json: async () => [
      release("9.0.0", false, false),
      release("3.0.0-beta.1", true),
      release("2.0.0"),
      release("2.1.0"),
    ],
  });
  expect((await checkForAppUpdate()).info).toMatchObject({
    version: "2.1.0",
    installable: false,
    url: expect.stringContaining("Electron-2.1.0-x64-Portable.exe"),
  });
  state.channel = "prerelease";
  expect((await checkForAppUpdate()).info?.version).toBe("3.0.0-beta.1");
});
it("reports no compatible release separately from an up-to-date installation", async () => {
  vi.mocked(checkElectronUpdate).mockRejectedValue({
    code: "UPDATER_MANUAL_DOWNLOAD",
  });
  fetcher.mockResolvedValue({
    ok: true,
    json: async () => [release("9.0.0", false, false)],
  });
  expect(await checkForAppUpdate()).toEqual({
    available: false,
    reason: "no-compatible-release",
  });
  vi.mocked(checkElectronUpdate).mockResolvedValue(null);
  expect(await checkForAppUpdate()).toEqual({ available: false });
});
it("retains the Tauri installable-update route", async () => {
  state.electron = false;
  vi.mocked(check).mockResolvedValue({
    version: "2.0.0",
    currentVersion: "1.0.0",
  } as never);
  expect((await checkForAppUpdate()).info?.source).toBe("tauri");
  expect(checkElectronUpdate).not.toHaveBeenCalled();
});
