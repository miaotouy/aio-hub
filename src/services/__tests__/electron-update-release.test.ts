// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import {
  electronReleaseAsset,
  type ElectronRelease,
} from "../electron-update-release";
function release(names: string[], tag = "v2.0.0"): ElectronRelease {
  return {
    tag_name: tag,
    assets: names.map((name) => ({
      name,
      browser_download_url:
        "https://github.com/miaotouy/aio-hub/releases/download/" +
        tag +
        "/" +
        name,
    })),
  };
}
it("selects the matching host, architecture and Windows package format", () => {
  const value = release([
    "AIO-Hub_2.0.0_x64-setup.exe",
    "AIO-Hub-Electron-2.0.0-x64-Setup.exe",
    "AIO-Hub-Electron-2.0.0-arm64-Setup.exe",
    "AIO-Hub-Electron-2.0.0-x64-Portable.exe",
  ]);
  expect(
    electronReleaseAsset(value, {
      platform: "win32",
      arch: "x64",
      kind: "nsis",
    })
  ).toMatch(/x64-Setup.exe$/);
  expect(
    electronReleaseAsset(value, {
      platform: "win32",
      arch: "x64",
      kind: "portable",
    })
  ).toMatch(/x64-Portable.exe$/);
  expect(
    electronReleaseAsset(value, {
      platform: "win32",
      arch: "arm64",
      kind: "nsis",
    })
  ).toMatch(/arm64-Setup.exe$/);
});
it("matches macOS and Linux artifacts and excludes draft/mobile or foreign downloads", () => {
  const value = release([
    "AIO-Hub-Electron-2.0.0-mac-arm64.dmg",
    "AIO-Hub-Electron-2.0.0-linux-x64.AppImage",
    "AIO-Hub-Electron-2.0.0-linux-x64.deb",
  ]);
  expect(
    electronReleaseAsset(value, {
      platform: "darwin",
      arch: "arm64",
      kind: "dmg",
    })
  ).toMatch(/arm64.dmg$/);
  expect(
    electronReleaseAsset(value, {
      platform: "linux",
      arch: "x64",
      kind: "appimage",
    })
  ).toMatch(/x64.AppImage$/);
  expect(
    electronReleaseAsset(value, { platform: "linux", arch: "x64", kind: "deb" })
  ).toMatch(/x64.deb$/);
  const target = { platform: "darwin", arch: "arm64", kind: "dmg" } as const;
  expect(
    electronReleaseAsset({ ...value, draft: true }, target)
  ).toBeUndefined();
  expect(
    electronReleaseAsset({ ...value, tag_name: "mv2.0.0" }, target)
  ).toBeUndefined();
  value.assets![0].browser_download_url = "https://example.com/installer";
  expect(electronReleaseAsset(value, target)).toBeUndefined();
});
