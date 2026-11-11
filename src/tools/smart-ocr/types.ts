// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ImageBlock as OcrImageBlock } from "../../shared/ocr/types";

/**
 * 上传的图片信息
 */
export interface UploadedImage {
  id: string;
  file: File;
  img: HTMLImageElement;
  name: string;
  size: number;
  dataUrl: string;
}

/** Renderer-owned image pixels for slicing and interactive previews. */
export interface ImageBlock extends OcrImageBlock<HTMLCanvasElement> {}
