// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { shallowRef } from "vue";
import type { UserProfile } from "@/shared/user-profiles/types";
import { checkSheetSize } from "@/shared/sticker-sheet";
import { showOpenFile } from "@/platform/modules/dialog";
import { readFile } from "@/platform/native/fs";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("StickerSheet");
export type SheetProfile = Pick<UserProfile, "id" | "name" | "displayName">;
export const sheetSource = shallowRef<{
  source: HTMLCanvasElement;
  managedProfile?: SheetProfile;
}>();
/** 在查看器释放临时地址前取得独立像素副本。 */
export function openStickerSheet(
  image: HTMLImageElement,
  managedProfile?: SheetProfile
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
    sheetSource.value = { source: canvas, managedProfile };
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
export async function openLocalSheet(managedProfile?: SheetProfile) {
  try {
    const path = await showOpenFile({
      title: "选择表情拼图",
      filters: [
        { name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] },
      ],
    });
    if (!path) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(await readFile(path))])
    );
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      openStickerSheet(image, managedProfile);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    errors.error(error, "无法打开拼图，请检查图片文件");
  }
}
