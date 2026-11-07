// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const PDF_MAX_DIMENSION = 4096;
export const PDF_MAX_TOTAL_PIXELS = 16_000_000;
export interface PdfPageImage {
  pageNumber: number;
  base64: string;
  width: number;
  height: number;
}
/** Shared browser/Bun page geometry; applies both side and total-pixel limits. */
export function computeSafeScale(
  width: number,
  height: number,
  requestedScale: number
): number {
  if (
    ![width, height, requestedScale].every(
      (value) => Number.isFinite(value) && value > 0
    )
  )
    throw new Error("PDF 页面尺寸或缩放比例无效");
  return Math.min(
    requestedScale,
    PDF_MAX_DIMENSION / Math.max(width, height),
    Math.sqrt(PDF_MAX_TOTAL_PIXELS / (width * height))
  );
}
