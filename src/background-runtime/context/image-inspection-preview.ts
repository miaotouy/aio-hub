// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  createCanvas,
  type Canvas,
  type Image,
  type SKRSContext2D,
} from "@napi-rs/canvas";

export const MAX_SINGLE_PREVIEW_EDGE = 2048;
export const MAX_ORIGINAL_PREVIEW_BYTES = 4 * 1024 ** 2;
const margin = 16;
const labelHeight = 36;
const light = "#f5f5f5";
const dark = "#20242b";

// 3×5 glyphs keep numbers legible on workers without system fonts.
const digits = [
  "111101101101111",
  "010110010010111",
  "111001111100111",
  "111001111001111",
  "101101111001001",
  "111100111001111",
  "111100111101111",
  "111001010010010",
  "111101111101111",
  "111101111001111",
];

function drawNumber(ctx: SKRSContext2D, number: number, x: number, y: number) {
  const label = String(number);
  ctx.fillStyle = dark;
  ctx.fillRect(x, y, 16 + 12 * label.length - 3, 27);
  ctx.fillStyle = "#ffffff";
  for (const [index, digit] of Array.from(label).entries()) {
    const glyph = digits[Number(digit)];
    for (let pixel = 0; pixel < glyph.length; pixel++) {
      if (glyph[pixel] === "1")
        ctx.fillRect(
          x + 8 + index * 12 + (pixel % 3) * 3,
          y + 6 + Math.floor(pixel / 3) * 3,
          3,
          3
        );
    }
  }
}

function drawPanel(
  ctx: SKRSContext2D,
  image: Image,
  x: number,
  y: number,
  width: number,
  panelHeight: number,
  background: "light" | "dark" | "checker"
) {
  ctx.fillStyle = background === "dark" ? dark : light;
  ctx.fillRect(x, y, width, panelHeight);
  if (background === "checker") {
    ctx.fillStyle = "#dddddd";
    const tile = 16;
    for (let row = 0; row < panelHeight / tile; row++)
      for (let col = row % 2; col < width / tile; col += 2)
        ctx.fillRect(x + col * tile, y + row * tile, tile, tile);
  }
  const scale = Math.min(width / image.width, panelHeight / image.height);
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  ctx.drawImage(
    image,
    x + Math.floor((width - w) / 2),
    y + Math.floor((panelHeight - h) / 2),
    w,
    h
  );
}

export function createInspectionSheet(count: number, contrast: boolean) {
  // Give a pair enough room to compare details within the full sheet's pixel budget.
  const pair = !contrast && count === 2;
  const panelWidth = pair ? 640 : contrast ? 320 : 288;
  const panelHeight = pair ? 448 : 224;
  const pairGap = 8;
  const cellWidth = contrast ? 2 * panelWidth + pairGap : panelWidth;
  const cellHeight = labelHeight + panelHeight;
  const columns = Math.min(count, contrast ? 2 : 3);
  const rows = Math.ceil(count / columns);
  const canvas = createCanvas(
    margin + columns * (cellWidth + margin),
    margin + rows * (cellHeight + margin)
  );
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#eef0f3";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return {
    draw(image: Image, index: number) {
      const x = margin + (index % columns) * (cellWidth + margin);
      const y = margin + Math.floor(index / columns) * (cellHeight + margin);
      drawNumber(ctx, index + 1, x, y);
      drawPanel(
        ctx,
        image,
        x,
        y + labelHeight,
        panelWidth,
        panelHeight,
        contrast ? "light" : "checker"
      );
      if (contrast)
        drawPanel(
          ctx,
          image,
          x + panelWidth + pairGap,
          y + labelHeight,
          panelWidth,
          panelHeight,
          "dark"
        );
    },
    encode: () => pngDataUrl(canvas),
  };
}

export function singleImagePreview(image: Image) {
  const scale = Math.min(
    1,
    MAX_SINGLE_PREVIEW_EDGE / Math.max(image.width, image.height)
  );
  const canvas = createCanvas(
    Math.max(1, Math.round(image.width * scale)),
    Math.max(1, Math.round(image.height * scale))
  );
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return pngDataUrl(canvas);
}

function pngDataUrl(canvas: Canvas) {
  return (
    "data:image/png;base64," + canvas.toBuffer("image/png").toString("base64")
  );
}
