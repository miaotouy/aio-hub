// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import * as tauri from "@tauri-apps/plugin-clipboard-manager";
import * as electron from "../electron/image-clipboard";
import { getElectronBridge, request } from "../electron/client";
import { animatedImageMime } from "../../shared/animated-image";
import { invoke } from "./core";
import { readFile } from "./fs";
import { platform } from "./os";
export * from "@tauri-apps/plugin-clipboard-manager";

export const readText: typeof tauri.readText = getElectronBridge()
  ? () => request("clipboard.readText")
  : tauri.readText;
export const writeText: typeof tauri.writeText = getElectronBridge()
  ? (text) => request("clipboard.writeText", { text })
  : tauri.writeText;
export const writeImage: typeof tauri.writeImage = getElectronBridge()
  ? electron.writeImage
  : tauri.writeImage;

/** Copy a preview's original file when its image has multiple frames. */
export async function writePreviewImage(path: string): Promise<void> {
  if (getElectronBridge()) {
    await request("clipboard.writeImage", {
      image: path,
      preserveAnimation: true,
    });
    return;
  }
  if (/\.(gif|webp)$/i.test(path)) {
    const bytes = await readFile(path);
    const mime = animatedImageMime(bytes);
    if (mime) {
      if (platform() === "windows") {
        await invoke("copy_animated_image_file", { path });
        return;
      }
      const format = `web ${mime}`;
      if (
        typeof ClipboardItem === "undefined" ||
        !ClipboardItem.supports?.(format)
      ) {
        throw new Error("当前系统的剪贴板无法保留动图");
      }
      const image = new Blob([new Uint8Array(bytes).buffer], { type: mime });
      await navigator.clipboard.write([new ClipboardItem({ [format]: image })]);
      return;
    }
  }
  await writeImage(path);
}
export const readImage: typeof tauri.readImage = getElectronBridge()
  ? (electron.readImage as unknown as typeof tauri.readImage)
  : tauri.readImage;
export const clear: typeof tauri.clear = getElectronBridge()
  ? () => request("clipboard.clear")
  : tauri.clear;

export const hasQqRichClipboard = (): Promise<boolean> =>
  getElectronBridge()
    ? request("clipboard.hasQqRichContent")
    : invoke("has_qq_rich_clipboard");
