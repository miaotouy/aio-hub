// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { isSheetPlan, type SheetPlan } from "@/shared/sticker-sheet-plan";
import { shallowRef } from "vue";
import type { UserProfile } from "@/shared/user-profiles/types";
import { checkSheetSize } from "@/shared/sticker-sheet";
import { showOpenFile } from "@/platform/modules/dialog";
import { join } from "@/platform/native/path";
import { readFile, readTextFile } from "@/platform/native/fs";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("StickerSheet");
export type SheetProfile = Pick<UserProfile, "id" | "name" | "displayName">;
export type SheetOrigin =
  { kind: "public" } | { kind: "profile" | "agent"; id: string };
export interface SheetOptions {
  managedProfile?: SheetProfile;
  origin?: SheetOrigin;
  sheetPlan?: SheetPlan;
}
export const sheetSource = shallowRef<
  SheetOptions & {
    source: HTMLCanvasElement;
  }
>();
/** 在查看器释放临时地址前取得独立像素副本。 */
export function openStickerSheet(
  image: HTMLImageElement,
  options: SheetOptions = {}
) {
  try {
    const { naturalWidth: width, naturalHeight: height } = image;
    checkSheetSize(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    ctx.getImageData(0, 0, 1, 1);
    sheetSource.value = { source: canvas, ...options };
    return true;
  } catch (error) {
    errors.error(
      error,
      error instanceof DOMException
        ? "请先把图片保存到本地，再从聊天素材打开拼图。"
        : (error as Error).message
    );
    return false;
  }
}
async function loadSheetImage(path: string) {
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(await readFile(path))])
  );
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 画廊用跨域的资产协议预览。仅在切分时从原文件解码可读像素。 */
export async function loadGallerySheetImage(assetId: string) {
  try {
    const { assetManagerEngine } = await import("./useAssetManager");
    const asset = await assetManagerEngine.getAssetById(assetId);
    if (!asset || asset.type !== "image") throw new Error("找不到图片资产");
    const root = await assetManagerEngine.getAssetBasePath();
    const image = await loadSheetImage(await join(root, asset.path));
    const record = asset.metadata?.derived?.generation?.path;
    let plan = (asset.metadata as { generation?: SheetOptions } | undefined)
      ?.generation?.sheetPlan;
    if (record)
      try {
        plan = JSON.parse(
          await readTextFile(await join(root, record))
        ).sheetPlan;
      } catch (error) {
        errors.handle(error, { showToUser: false });
      }
    return { image, sheetPlan: isSheetPlan(plan) ? plan : undefined };
  } catch (error) {
    errors.error(error, "无法读取画廊原图，请检查图片文件");
  }
}

export async function openLocalSheet(
  managedProfile?: SheetProfile,
  origin?: SheetOrigin
) {
  try {
    const path = await showOpenFile({
      title: "选择表情拼图",
      filters: [
        { name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] },
      ],
    });
    if (!path) return;
    openStickerSheet(await loadSheetImage(path), { managedProfile, origin });
  } catch (error) {
    errors.error(error, "无法打开拼图，请检查图片文件");
  }
}
