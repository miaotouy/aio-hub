// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  checkSheetSize,
  gridCuts,
  sheetRects,
  clearConnectedBackground,
  sheetRequest,
} from "../../shared/sticker-sheet";
// 只接收已授权的图片字节，和 PDF 渲染共用打包的 Canvas 运行库。
async function split() {
  const request = sheetRequest(JSON.parse(process.argv[2]));
  const parts: Buffer[] = [];
  for await (const chunk of process.stdin) parts.push(Buffer.from(chunk));
  const image = await loadImage(Buffer.concat(parts));
  const { width, height } = image;
  checkSheetSize(width, height);
  const boxes = sheetRects(
    gridCuts(width, request.columns),
    gridCuts(height, request.rows)
  );
  return request.cells.map((number) => {
    const cell = boxes[number - 1];
    const canvas = createCanvas(cell.width, cell.height),
      ctx = canvas.getContext("2d");
    ctx.drawImage(
      image,
      cell.x,
      cell.y,
      cell.width,
      cell.height,
      0,
      0,
      cell.width,
      cell.height
    );
    if (request.background) {
      const pixels = ctx.getImageData(0, 0, cell.width, cell.height);
      clearConnectedBackground(
        pixels.data,
        cell.width,
        cell.height,
        request.background,
        request.tolerance
      );
      ctx.putImageData(pixels, 0, 0);
    }
    return canvas.toBuffer("image/png").toString("base64");
  });
}
try {
  process.stdout.write(JSON.stringify({ images: await split() }));
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      error: error instanceof Error ? error.message : "图片切分失败",
    })
  );
}
