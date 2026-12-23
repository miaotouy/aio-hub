// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AppearanceSettings } from "./appSettings";

// ID 同时是文件名主干。重命名标题或调整分组时保留 ID。
function wallpaper(id: string, name: string) {
  return {
    id,
    name,
    filename: id + ".webp",
    url: "/wallpapers/" + id + ".webp",
    previewUrl: "/wallpapers/previews/" + id + ".webp",
  };
}
export type BuiltinWallpaper = ReturnType<typeof wallpaper>;

const classic = [
  wallpaper("abstract-shapes", "抽象几何"),
  wallpaper("cloud-peaks", "云海奇峰"),
  wallpaper("tech-grid", "科技网格"),
  wallpaper("aurora-night", "极光夜空"),
  wallpaper("neon-koi", "霓虹锦鲤"),
  wallpaper("void-library", "虚空书阁"),
  wallpaper("micro-forest", "林间微趣"),
];
export const BUILTIN_WALLPAPER_GROUPS = [
  {
    id: "vol-01",
    name: "第 01 期",
    items: [
      wallpaper("summer", "夏日支线"),
      wallpaper("orbit", "双曲盘面"),
      wallpaper("courier", "黄昏速递"),
      wallpaper("owl", "雪盹"),
      wallpaper("laundry", "打烊以后"),
      wallpaper("windmills", "风的手记"),
      wallpaper("dawn", "初霁"),
      wallpaper("saturn", "环星夜车"),
      wallpaper("tide", "潮汐"),
    ],
  },
  { id: "classic", name: "经典", items: classic },
];
export const BUILTIN_WALLPAPERS = BUILTIN_WALLPAPER_GROUPS.flatMap(
  (group) => group.items
);
export const builtinByUrl = new Map(
  BUILTIN_WALLPAPERS.map((item) => [item.url, item])
);

export function resolveBuiltin(filename?: string) {
  const id = filename?.replace(/\.(png|webp)$/i, "");
  return BUILTIN_WALLPAPERS.find((item) => item.id === id) ?? classic[0];
}

// 仅在读取时给首次出现的 ID 赋值；之后开关变化不重置已有选择。
export function initializeBuiltinWallpapers(
  settings: AppearanceSettings
): AppearanceSettings {
  const selection = { ...settings.builtinWallpaperSelection };
  for (const { id } of BUILTIN_WALLPAPERS) {
    selection[id] ??= settings.builtinWallpaperAutoSelectNew ?? true;
  }
  return {
    ...settings,
    builtinWallpaperName: resolveBuiltin(settings.builtinWallpaperName)
      .filename,
    builtinWallpaperSelection: selection,
    builtinWallpaperSlideshowId:
      settings.builtinWallpaperSlideshowId ??
      classic[settings.builtinWallpaperSlideshowIndex ?? 0]?.id,
  };
}
