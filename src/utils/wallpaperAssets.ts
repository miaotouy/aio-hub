// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset, AssetSidecarAction } from "@/types/asset-management";
import { invoke } from "@/platform/native/core";
import { exists, stat } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import { emit } from "@/platform/native/events";
import { getAppConfigDir } from "@/utils/appPath";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

export const WALLPAPER_DIRECTORY_CHANGED = "wallpaper-directory-changed";
export const WALLPAPER_ASSET_SELECTED = "wallpaper-asset-selected";
const logger = createModuleLogger("wallpaper-assets");
const errorHandler = createModuleErrorHandler("wallpaper-assets");
const extensions = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "bmp",
  "gif",
  "avif",
]);

export function canUseAssetAsWallpaper(asset: Asset): boolean {
  return (
    asset.type === "image" &&
    !!asset.id &&
    (!asset.importStatus || asset.importStatus === "complete") &&
    extensions.has(asset.path?.split(".").pop()?.toLowerCase() ?? "")
  );
}

export async function getWallpaperDirectory(): Promise<string> {
  return join(await getAppConfigDir(), "wallpapers");
}

async function saveAsset(asset: Asset): Promise<string> {
  if (!canUseAssetAsWallpaper(asset))
    throw new Error("请选择已入库的 PNG、JPEG、WebP、BMP、GIF 或 AVIF 图片");
  const { assetManagerEngine } = await import("@/composables/useAssetManager");
  const source = await join(
    await assetManagerEngine.getAssetBasePath(),
    asset.path
  );
  const info = await stat(source);
  if (!info.isFile) throw new Error(`图片文件无法读取：${asset.name}`);
  const extension = asset.path.split(".").pop()!.toLowerCase();
  const filename = `${encodeURIComponent(asset.id)}.${extension}`;
  const destination = await join(await getWallpaperDirectory(), filename);
  if (await exists(destination)) {
    const saved = await stat(destination);
    if (saved.isFile && saved.size === info.size) return destination;
  }
  await invoke("copy_file_to_app_data", {
    sourcePath: source,
    subdirectory: "wallpapers",
    newFilename: filename,
  });
  return destination;
}

async function notifyDirectoryChanged() {
  try {
    await emit(WALLPAPER_DIRECTORY_CHANGED, {
      directory: await getWallpaperDirectory(),
    });
  } catch (error) {
    logger.warn("通知壁纸目录刷新失败", error);
  }
}

export async function setAssetAsWallpaper(asset: Asset): Promise<void> {
  const path = await saveAsset(asset);
  const { useThemeAppearance } =
    await import("@/composables/useThemeAppearance");
  useThemeAppearance().updateAppearanceSetting({
    enableWallpaper: true,
    wallpaperSource: "custom",
    wallpaperMode: "static",
    wallpaperPath: path,
  });
  await emit(WALLPAPER_ASSET_SELECTED, { path });
  await notifyDirectoryChanged();
}

export async function addAssetsToWallpaperDirectory(assets: Asset[]) {
  const paths: string[] = [];
  const failures: { asset: Asset; error: unknown }[] = [];
  for (const asset of new Map(
    assets.map((asset) => [asset.id, asset])
  ).values()) {
    try {
      paths.push(await saveAsset(asset));
    } catch (error) {
      failures.push({ asset, error });
    }
  }
  if (paths.length) await notifyDirectoryChanged();
  return { paths, failures };
}

export async function useWallpaperDirectorySlideshow(): Promise<void> {
  const directory = await getWallpaperDirectory();
  await invoke("create_dir_force", { path: directory });
  const { useThemeAppearance } =
    await import("@/composables/useThemeAppearance");
  const theme = useThemeAppearance();
  const current = theme.appearanceSettings.value;
  const alreadyActive =
    current.wallpaperMode === "slideshow" &&
    current.wallpaperSource === "custom" &&
    current.wallpaperSlideshowPath === directory;
  theme.updateAppearanceSetting({
    enableWallpaper: true,
    wallpaperSource: "custom",
    wallpaperMode: "slideshow",
    wallpaperSlideshowPath: directory,
    wallpaperSlideshowCurrentIndex: 0,
    customWallpaperSlideshowIndex: 0,
  });
  if (alreadyActive) await theme.refreshWallpaperList();
}

export async function openWallpaperDirectory(): Promise<void> {
  const path = await getWallpaperDirectory();
  await invoke("create_dir_force", { path });
  await invoke("open_file_directory", { filePath: path });
}

export async function performWallpaperAssetAction(
  action: "set" | "add",
  assets: Asset[]
): Promise<boolean> {
  try {
    if (action === "set") {
      if (!assets[0]) return false;
      await setAssetAsWallpaper(assets[0]);
      customMessage.success("已设为壁纸");
      return true;
    }
    const { paths, failures } = await addAssetsToWallpaperDirectory(assets);
    if (failures.length) {
      for (const failure of failures)
        logger.warn(`加入壁纸目录失败：${failure.asset.name}`, failure.error);
      const first = failures[0];
      const reason =
        first.error instanceof Error
          ? first.error.message
          : String(first.error);
      customMessage.warning(
        `已加入 ${paths.length} 张，失败 ${failures.length} 张；${first.asset.name}：${reason}`
      );
    } else customMessage.success(`已加入壁纸目录，共 ${paths.length} 张`);
    return failures.length === 0;
  } catch (error) {
    errorHandler.error(
      error,
      action === "set" ? "设置壁纸失败" : "加入壁纸目录失败"
    );
    return false;
  }
}

export function getWallpaperSidecarActions(): AssetSidecarAction[] {
  return [
    {
      id: "set-as-wallpaper",
      label: "设为壁纸",
      order: 20,
      isVisible: canUseAssetAsWallpaper,
      handler: async (asset) => {
        await performWallpaperAssetAction("set", [asset]);
      },
    },
    {
      id: "add-to-wallpaper-directory",
      label: "加入壁纸目录",
      order: 21,
      isVisible: canUseAssetAsWallpaper,
      handler: async (asset) => {
        await performWallpaperAssetAction("add", [asset]);
      },
    },
  ];
}
