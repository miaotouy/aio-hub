// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { createCanvas, loadImage, type Image } from "@napi-rs/canvas";
import type { ImageInfo } from "./image-inspection";
import {
  checkImageSize,
  pngForCanvas,
  readImageHeader,
} from "./image-inspection-header";
import {
  createInspectionSheet,
  MAX_ORIGINAL_PREVIEW_BYTES,
  MAX_SINGLE_PREVIEW_EDGE,
  singleImagePreview,
} from "./image-inspection-preview";

// This entry runs in Bun. Keep its runtime types local to the worker.
declare const Bun: { gc(sync: boolean): void };

// The parent provides lengths separately so stdin can carry the original bytes
// without Base64 or a concatenated copy of the batch.
async function* readInputs(sizes: number[]) {
  let index = 0;
  let filled = 0;
  let image: Buffer | undefined;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    let offset = 0;
    while (offset < chunk.length) {
      const size = sizes[index];
      if (!size) throw new Error("图片输入长度不一致");
      image ??= Buffer.allocUnsafe(size);
      const count = Math.min(size - filled, chunk.length - offset);
      chunk.copy(image, filled, offset, offset + count);
      filled += count;
      offset += count;
      if (filled === size) {
        const complete = image;
        image = undefined;
        filled = 0;
        index++;
        yield complete;
      }
    }
  }
  if (index !== sizes.length) throw new Error("图片输入不完整");
}

function measureAlpha(image: Image) {
  const { width, height } = image;
  // Read the original bitmap in strips to avoid a second full-size RGBA surface.
  const rows = Math.min(height, Math.max(1, Math.floor(262144 / width)));
  const ctx = createCanvas(width, rows).getContext("2d");
  ctx.imageSmoothingEnabled = false;
  let transparent = 0;
  let alpha = false;
  for (let y = 0; y < height; y += rows) {
    const span = Math.min(rows, height - y);
    ctx.clearRect(0, 0, width, rows);
    ctx.drawImage(image, 0, y, width, span, 0, 0, width, span);
    const { data } = ctx.getImageData(0, 0, width, span);
    for (let i = 3; i < data.length; i += 4) {
      alpha ||= data[i] !== 255;
      if (data[i] === 0) transparent++;
    }
  }
  return { alpha, transparent_ratio: transparent / (width * height) };
}

async function inspectOne(bytes: Buffer) {
  const header = readImageHeader(bytes);
  const image = await loadImage(
    header.format === "png" ? pngForCanvas(bytes) : bytes
  ).catch(() => {
    throw new Error("图片文件损坏或格式无法解码");
  });
  const { width, height } = image;
  checkImageSize(width, height);
  const measured =
    header.format === "jpeg"
      ? { alpha: false, transparent_ratio: 0 }
      : measureAlpha(image);
  const info: ImageInfo = {
    width,
    height,
    format: header.format,
    alpha: header.alpha || measured.alpha,
    transparent_ratio: measured.transparent_ratio,
  };
  return { image, info };
}

async function inspect() {
  const { sizes, view } = JSON.parse(process.argv[2]) as {
    sizes: number[];
    view: "auto" | "contrast" | "info";
  };
  const images: ImageInfo[] = [];
  const sheet =
    view === "contrast" || (view === "auto" && sizes.length > 1)
      ? createInspectionSheet(sizes.length, view === "contrast")
      : undefined;
  let preview: string | undefined;
  let decodedPixels = 0;
  for await (const bytes of readInputs(sizes)) {
    try {
      if (decodedPixels >= 8 * 1024 ** 2) {
        Bun.gc(true);
        decodedPixels = 0;
      }
      const { image, info } = await inspectOne(bytes);
      sheet?.draw(image, images.length);
      if (
        view === "auto" &&
        sizes.length === 1 &&
        (Math.max(info.width, info.height) > MAX_SINGLE_PREVIEW_EDGE ||
          bytes.length > MAX_ORIGINAL_PREVIEW_BYTES)
      )
        preview = singleImagePreview(image);
      images.push(info);
      decodedPixels += info.width * info.height;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "图片解码失败";
      throw new Error(`第 ${images.length + 1} 张图片：${detail}`);
    }
  }
  return { images, preview: sheet?.encode() ?? preview };
}

try {
  process.stdout.write(JSON.stringify(await inspect()));
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      error: error instanceof Error ? error.message : "图片检视失败",
    })
  );
}
