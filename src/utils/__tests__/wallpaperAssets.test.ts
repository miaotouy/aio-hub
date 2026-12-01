// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset } from "@/types/asset-management";

const mocks = vi.hoisted(() => ({
  files: new Map<string, number>(),
  update: vi.fn(),
  emit: vi.fn(),
  copy: vi.fn(),
  settings: {
    wallpaperMode: "static",
    wallpaperSource: "builtin",
    wallpaperPath: "old.jpg",
    wallpaperSlideshowPath: "D:/pictures",
  },
}));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "C:/app" }));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetBasePath: async () => "D:/assets" },
}));
vi.mock("@/platform/native/fs", () => ({
  exists: async (path: string) => mocks.files.has(path),
  stat: async (path: string) => {
    if (!mocks.files.has(path)) throw new Error("文件不存在");
    return { isFile: true, size: mocks.files.get(path) };
  },
}));
vi.mock("@/platform/native/core", () => ({
  invoke: async (command: string, args: any) => {
    if (command === "copy_file_to_app_data") {
      mocks.copy(args);
      mocks.files.set(
        `C:/app/${args.subdirectory}/${args.newFilename}`,
        mocks.files.get(args.sourcePath)!
      );
    }
  },
}));
vi.mock("@/platform/native/events", () => ({ emit: mocks.emit }));
vi.mock("@/composables/useThemeAppearance", () => ({
  useThemeAppearance: () => ({
    appearanceSettings: { value: mocks.settings },
    updateAppearanceSetting: mocks.update,
    refreshWallpaperList: vi.fn(),
  }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ warn: vi.fn() }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn() },
}));

import {
  addAssetsToWallpaperDirectory,
  setAssetAsWallpaper,
  useWallpaperDirectorySlideshow,
} from "../wallpaperAssets";

const image = (id = "image-1", path = "images/source.png") =>
  ({ id, type: "image", path, name: "风景.png" }) as Asset;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.files.clear();
  mocks.files.set("D:/assets/images/source.png", 100);
  mocks.update.mockImplementation((updates) =>
    Object.assign(mocks.settings, updates)
  );
  Object.assign(mocks.settings, {
    wallpaperMode: "static",
    wallpaperSource: "builtin",
    wallpaperPath: "old.jpg",
    wallpaperSlideshowPath: "D:/pictures",
  });
});

describe("wallpaper copies", () => {
  it("sets a durable independent copy and keeps the source intact", async () => {
    await setAssetAsWallpaper(image());
    expect(mocks.settings).toMatchObject({
      wallpaperMode: "static",
      wallpaperSource: "custom",
      wallpaperPath: "C:/app/wallpapers/image-1.png",
      enableWallpaper: true,
    });
    expect(mocks.files.get("D:/assets/images/source.png")).toBe(100);
    expect(mocks.emit).toHaveBeenCalledWith("wallpaper-asset-selected", {
      path: "C:/app/wallpapers/image-1.png",
    });
    mocks.files.delete("D:/assets/images/source.png");
    expect(mocks.files.get(mocks.settings.wallpaperPath)).toBe(100);
  });
  it("reuses repeated assets while retaining different assets with the same name", async () => {
    await addAssetsToWallpaperDirectory([image(), image("image-2")]);
    const result = await addAssetsToWallpaperDirectory([image(), image()]);
    expect(result.paths).toEqual(["C:/app/wallpapers/image-1.png"]);
    expect(mocks.copy).toHaveBeenCalledTimes(2);
    expect(mocks.files.has("C:/app/wallpapers/image-2.png")).toBe(true);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("keeps existing settings when the source is missing or copying fails", async () => {
    const original = { ...mocks.settings };
    await expect(
      setAssetAsWallpaper(image("missing", "missing.png"))
    ).rejects.toThrow("文件不存在");
    mocks.copy.mockImplementationOnce(() => {
      throw new Error("磁盘已满");
    });
    await expect(setAssetAsWallpaper(image())).rejects.toThrow("磁盘已满");
    expect(mocks.settings).toEqual(original);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.emit).not.toHaveBeenCalled();
  });
  it("returns batch partial success without changing the current background", async () => {
    const original = { ...mocks.settings };
    const result = await addAssetsToWallpaperDirectory([
      image(),
      image("missing", "missing.png"),
    ]);
    expect(result.paths).toHaveLength(1);
    expect(result.failures.map((failure) => failure.asset.id)).toEqual([
      "missing",
    ]);
    expect(mocks.emit).toHaveBeenCalledWith("wallpaper-directory-changed", {
      directory: "C:/app/wallpapers",
    });
    expect(mocks.settings).toEqual(original);
  });
  it("retries an incomplete copy instead of treating it as a saved image", async () => {
    mocks.files.set("C:/app/wallpapers/image-1.png", 1);
    await setAssetAsWallpaper(image());
    expect(mocks.files.get("C:/app/wallpapers/image-1.png")).toBe(100);
  });
  it("enables the default slideshow only through the explicit action", async () => {
    await addAssetsToWallpaperDirectory([image()]);
    expect(mocks.settings.wallpaperSlideshowPath).toBe("D:/pictures");
    await useWallpaperDirectorySlideshow();
    expect(mocks.settings).toMatchObject({
      wallpaperMode: "slideshow",
      wallpaperSource: "custom",
      wallpaperSlideshowPath: "C:/app/wallpapers",
    });
  });
});
