// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ref, nextTick } from "vue";

const state = vi.hoisted(() => ({
  files: ["C:/app/wallpapers/a.png", "C:/app/wallpapers/b.png"],
  stop: vi.fn(),
  invoke: vi.fn(),
  update: vi.fn(),
  listeners: new Map<
    string,
    (event: { payload: Record<string, string> }) => void
  >(),
  defaults: {
    enableWallpaper: true,
    wallpaperMode: "slideshow",
    builtinWallpaperName: "neon-koi.png",
    builtinWallpaperSlideshowIndex: 3,
    wallpaperSource: "custom",
    wallpaperSlideshowPath: "C:/app/wallpapers",
    wallpaperSlideshowInterval: 1,
    wallpaperSlideshowCurrentIndex: 0,
    wallpaperSlideshowShuffle: false,
    wallpaperFit: "cover",
    wallpaperOpacity: 1,
    enableUiEffects: false,
    enableWindowEffects: false,
  },
}));
vi.mock("@/utils/appSettings", () => ({
  defaultAppearanceSettings: state.defaults,
}));
vi.mock("@/utils/wallpaperAssets", () => ({
  WALLPAPER_DIRECTORY_CHANGED: "wallpaper-directory-changed",
  WALLPAPER_ASSET_SELECTED: "wallpaper-asset-selected",
}));
vi.mock("@/stores/appSettingsStore", () => ({
  useAppSettingsStore: () => ({
    isLoaded: true,
    settings: { appearance: { ...state.defaults } },
    update: state.update,
  }),
}));
vi.mock("@/composables/useTheme", () => ({
  useTheme: () => ({ isDark: ref(false) }),
}));
vi.mock("@/platform/native/core", () => ({
  invoke: state.invoke,
  convertFileSrc: (path: string) => `asset://${path}`,
}));
vi.mock("@/platform/native/dialog", () => ({ open: vi.fn() }));
vi.mock("@/platform/native/events", () => ({
  listen: async (
    event: string,
    handler: (event: { payload: Record<string, string> }) => void
  ) => {
    state.listeners.set(event, handler);
    return () => {
      state.listeners.delete(event);
      state.stop();
    };
  },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn(), warn: vi.fn() }),
}));

import {
  cleanupThemeAppearance,
  initThemeAppearance,
  refreshWallpaperDirectory,
  useThemeAppearance,
} from "../useThemeAppearance";

beforeAll(async () => {
  vi.useFakeTimers();
  state.invoke.mockImplementation(async (command: string) =>
    command === "list_directory_images" ? [...state.files] : undefined
  );
  await initThemeAppearance();
});
afterAll(() => {
  cleanupThemeAppearance();
  vi.useRealTimers();
});

it("refreshes the active directory while preserving the image and paused state", async () => {
  const theme = useThemeAppearance();
  theme.switchToWallpaper(1);
  theme.toggleSlideshowPlayback();
  await nextTick();
  const previous = theme.currentWallpaper.value;
  state.files.unshift("C:/app/wallpapers/new.png");
  await refreshWallpaperDirectory("C:\\app\\wallpapers\\");
  expect(theme.currentWallpaperList.value).toHaveLength(3);
  expect(theme.currentWallpaper.value).toBe(previous);
  expect(theme.isSlideshowPaused.value).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(theme.currentWallpaper.value).toBe(previous);
});

it("keeps the displayed wallpaper and reveal target together when its list entry changes", async () => {
  const theme = useThemeAppearance();
  const index =
    theme.appearanceSettings.value.wallpaperSlideshowCurrentIndex ?? 0;
  const replacement = "C:/app/wallpapers/replacement.png";
  state.files[index] = replacement;
  await refreshWallpaperDirectory("C:/app/wallpapers");
  expect(theme.currentWallpaper.value).toBe(`asset://${replacement}`);
  expect(theme.currentWallpaperPath.value).toBe(replacement);
});

it("ignores changes to a directory other than the selected one", async () => {
  state.invoke.mockClear();
  await refreshWallpaperDirectory("D:/other");
  expect(state.invoke).not.toHaveBeenCalled();
});

it("applies a wallpaper selected in another window and saves it after stopping playback", async () => {
  const theme = useThemeAppearance();
  if (theme.isSlideshowPaused.value) theme.toggleSlideshowPlayback();
  state.update.mockClear();
  const path = "C:/app/wallpapers/selected.png";
  state.listeners.get("wallpaper-asset-selected")!({ payload: { path } });
  await nextTick();

  expect(theme.appearanceSettings.value).toMatchObject({
    enableWallpaper: true,
    wallpaperMode: "static",
    wallpaperSource: "custom",
    wallpaperPath: path,
  });
  expect(theme.currentWallpaper.value).toBe(`asset://${path}`);
  expect(theme.currentWallpaperPath.value).toBe(path);
  expect(theme.currentWallpaperList.value).toEqual([]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(theme.currentWallpaper.value).toBe(`asset://${path}`);
  expect(state.update).toHaveBeenLastCalledWith({
    appearance: expect.objectContaining({
      wallpaperMode: "static",
      wallpaperPath: path,
    }),
  });
});

it("restores old PNG names and original indices, including new images in the pool", async () => {
  const theme = useThemeAppearance();
  theme.updateAppearanceSetting({ wallpaperSource: "builtin" });
  await nextTick();
  expect(theme.currentWallpaper.value).toBe("/wallpapers/neon-koi.webp");
  theme.updateAppearanceSetting({ wallpaperMode: "slideshow" });
  await nextTick();
  expect(theme.currentWallpaper.value).toBe("/wallpapers/aurora-night.webp");
  expect(theme.currentWallpaperList.value).toContain(
    "/wallpapers/courier.webp"
  );
});

it("filters both orders, preserves the active ID and keeps empty selection out of static mode", async () => {
  const theme = useThemeAppearance();
  const selection = Object.fromEntries(
    Object.keys(theme.appearanceSettings.value.builtinWallpaperSelection!).map(
      (id) => [id, ["courier", "aurora-night"].includes(id)]
    )
  );
  theme.updateAppearanceSetting({ builtinWallpaperSelection: selection });
  await nextTick();
  expect(theme.currentWallpaperList.value).toEqual([
    "/wallpapers/courier.webp",
    "/wallpapers/aurora-night.webp",
  ]);
  expect(theme.currentWallpaper.value).toBe("/wallpapers/aurora-night.webp");
  theme.toggleShuffle();
  await nextTick();
  theme.playNextWallpaper();
  await nextTick();
  expect(theme.currentWallpaper.value).toBe("/wallpapers/courier.webp");
  expect(theme.appearanceSettings.value.builtinWallpaperSlideshowId).toBe(
    "courier"
  );
  theme.updateAppearanceSetting({
    builtinWallpaperSelection: { ...selection, courier: false },
  });
  await nextTick();
  expect(theme.currentWallpaperList.value).toEqual([
    "/wallpapers/aurora-night.webp",
  ]);
  expect(theme.currentWallpaper.value).toBe("/wallpapers/aurora-night.webp");
  theme.updateAppearanceSetting({
    builtinWallpaperSelection: {
      ...selection,
      courier: false,
      "aurora-night": false,
    },
  });
  await nextTick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(theme.currentWallpaper.value).toBe("");
  expect(theme.currentWallpaperList.value).toEqual([]);
  theme.selectBuiltinWallpaper("courier.webp");
  expect(theme.appearanceSettings.value.wallpaperMode).toBe("slideshow");
  theme.updateAppearanceSetting({ wallpaperMode: "static" });
  await nextTick();
  expect(theme.currentWallpaper.value).toBe("/wallpapers/neon-koi.webp");
  theme.updateAppearanceSetting({
    wallpaperMode: "slideshow",
    builtinWallpaperSelection: selection,
  });
  await nextTick();
  expect(theme.currentWallpaper.value).toBe("/wallpapers/aurora-night.webp");
});

it("releases wallpaper subscriptions during cleanup", () => {
  cleanupThemeAppearance();
  expect(state.listeners.size).toBe(0);
});
