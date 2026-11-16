// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ElectronUpdateTarget } from "@/platform/electron/updater";
export interface ElectronRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: { name?: string; browser_download_url?: string }[];
}
/** Match the filenames emitted by electron/builder.config.cjs, never a different host package. */
export function electronReleaseAsset(
  release: ElectronRelease,
  target: ElectronUpdateTarget
): string | undefined {
  const version = release.tag_name?.match(
    /^v(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/
  )?.[1];
  if (!version || release.draft) return;
  const arch = target.arch;
  let name: string;
  switch (target.platform) {
    case "win32":
      name = `AIO-Hub-Electron-${version}-${arch}-${target.kind === "portable" ? "Portable" : "Setup"}.exe`;
      break;
    case "darwin":
      name = `AIO-Hub-Electron-${version}-mac-${arch}.dmg`;
      break;
    case "linux":
      name = `AIO-Hub-Electron-${version}-linux-${arch}.${target.kind === "appimage" ? "AppImage" : "deb"}`;
      break;
    default:
      return;
  }
  const value = release.assets?.find(
    (asset) => asset.name === name
  )?.browser_download_url;
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      url.hostname === "github.com" &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith("/miaotouy/aio-hub/releases/download/")
    )
      return url.href;
  } catch {
    /* Ignore malformed release assets. */
  }
}
