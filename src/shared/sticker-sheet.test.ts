// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import {
  clearConnectedBackground,
  gridCuts,
  sheetRects,
} from "./sticker-sheet";
it("keeps every pixel once after shifting a cut on an uneven sheet", () => {
  const xs = gridCuts(11, 3);
  xs[1] = 2;
  const counts = new Uint8Array(11 * 7);
  for (const cell of sheetRects(xs, gridCuts(7, 2)))
    for (let y = cell.y; y < cell.y + cell.height; y++)
      for (let x = cell.x; x < cell.x + cell.width; x++) counts[y * 11 + x]++;
  expect(counts.every((n) => n === 1)).toBe(true);
});
it("clears edge-connected pixels without crossing an outline or flattening translucent detail", () => {
  const pixels = new Uint8ClampedArray(5 * 5 * 4).fill(255);
  for (const i of [7, 11, 13, 17]) pixels.set([28, 22, 13, 108], 4 * i);
  clearConnectedBackground(pixels, 5, 5, "#ffffff", 24);
  expect(pixels[6 * 4 + 3]).toBe(0);
  expect(pixels[12 * 4 + 3]).toBe(255);
  expect(pixels[7 * 4 + 3]).toBe(108);
});
