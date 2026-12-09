// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
const RESOLUTION_BOUNDS: Record<string, [number, number]> = {
  "3840": [3840, 2160],
  "2560": [2560, 1440],
  "1920": [1920, 1080],
  "1280": [1280, 720],
  "854": [854, 480],
};

/** 快捷分辨率沿用已保存的值，执行时按横竖屏选择边界，且只缩小。 */
export function resolveScaleFilter(scale: string): string {
  const bounds = RESOLUTION_BOUNDS[scale.match(/^scale=(\d+):-2$/)?.[1] ?? ""];
  if (!bounds) return scale;
  const [long, short] = bounds;
  return `scale=w='min(iw,if(gte(iw,ih),${long},${short}))':h='min(ih,if(gte(iw,ih),${short},${long}))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
}

export function getOutputDimensions(
  width?: number,
  height?: number,
  scale?: string
): string | undefined {
  if (!width || !height) return undefined;
  if (!scale) return `${width} × ${height}`;
  const bounds = RESOLUTION_BOUNDS[scale.match(/^scale=(\d+):-2$/)?.[1] ?? ""];
  if (!bounds) return undefined;
  const [long, short] = bounds;
  const ratio = Math.min(
    1,
    long / Math.max(width, height),
    short / Math.min(width, height)
  );
  const even = (value: number, source: number) =>
    Math.max(
      2,
      Math.min(Math.floor(source / 2) * 2, Math.round(value / 2) * 2)
    );
  return `${even(width * ratio, width)} × ${even(height * ratio, height)}`;
}
