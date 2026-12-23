// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { defaultAppearanceSettings } from "../appSettings";
import {
  BUILTIN_WALLPAPERS,
  initializeBuiltinWallpapers,
} from "../builtinWallpapers";

it("only applies auto-selection to previously unseen IDs", () => {
  const saved = {
    ...defaultAppearanceSettings,
    builtinWallpaperSelection: { "cloud-peaks": false, "neon-koi": true },
  };
  const on = initializeBuiltinWallpapers(saved);
  expect(on.builtinWallpaperSelection).toMatchObject({
    "cloud-peaks": false,
    "neon-koi": true,
    summer: true,
  });
  const off = initializeBuiltinWallpapers({
    ...saved,
    builtinWallpaperAutoSelectNew: false,
  });
  expect(off.builtinWallpaperSelection).toMatchObject({
    "cloud-peaks": false,
    "neon-koi": true,
    summer: false,
  });
  expect(
    initializeBuiltinWallpapers({ ...off, builtinWallpaperAutoSelectNew: true })
      .builtinWallpaperSelection
  ).toEqual(off.builtinWallpaperSelection);
});

it("ships WebP originals and previews for every unique wallpaper ID", () => {
  expect(new Set(BUILTIN_WALLPAPERS.map((w) => w.id)).size).toBe(
    BUILTIN_WALLPAPERS.length
  );
  for (const item of BUILTIN_WALLPAPERS)
    for (const path of [item.url, item.previewUrl]) {
      expect(readFileSync("public" + path).toString("ascii", 8, 12)).toBe(
        "WEBP"
      );
    }
});
