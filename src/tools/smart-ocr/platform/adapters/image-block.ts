// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ImageBlock } from "../../types";
import type { OcrImageInput } from "../../../../shared/ocr/platform";

export function ocrImageToImageBlock(image: OcrImageInput): ImageBlock {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;

  return {
    id: image.id,
    imageId: image.groupId ?? image.id,
    canvas,
    dataUrl: image.dataUrl ?? "",
    path: image.path,
    startY: Number(image.metadata?.startY ?? 0),
    endY: Number(image.metadata?.endY ?? image.height),
    width: image.width,
    height: image.height,
  };
}
