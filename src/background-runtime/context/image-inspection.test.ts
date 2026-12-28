// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectImages } from "./image-inspection";

const execFileAsync = promisify(execFile);

function solid(color: string, width = 4, height = 4) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

function pngChunk(kind: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(kind, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

async function decodePreview(preview: string | undefined) {
  expect(preview).toMatch(/^data:image\/png;base64,/);
  const bytes = Buffer.from(preview!.split(",")[1], "base64");
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  );
  const image = await loadImage(bytes);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return { image, ctx };
}

// Exercise the packaged Bun worker and its native binding from a separate runtime root.
describe.skipIf(!process.versions.bun)("packaged image inspection", () => {
  let root: string;
  const signal = new AbortController().signal;
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "aio-image-inspection-"));
    await execFileAsync(process.execPath, [
      "--no-env-file",
      "-e",
      `import { preparePdfRuntime } from "./scripts/prepare-pdf-runtime";
       import { nativeHostTarget } from "./scripts/prepare-context-runtime";
       await preparePdfRuntime(${JSON.stringify(root)}, nativeHostTarget());`,
    ]);
  }, 20000);
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("detects PNG transparent color keys and the alpha in a WebP sticker", async () => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(2, 0);
    header.writeUInt32BE(1, 4);
    header[8] = 8;
    header[9] = 2;
    const start = [
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      pngChunk("IHDR", header),
    ];
    const end = [
      pngChunk("IDAT", deflateSync(Buffer.from([0, 0, 0, 0, 255, 255, 255]))),
      pngChunk("IEND", Buffer.alloc(0)),
    ];
    const plain = Buffer.concat([...start, ...end]);
    const keyed = Buffer.concat([
      ...start,
      pngChunk("tRNS", Buffer.alloc(6)),
      ...end,
    ]);
    const sticker = solid("#dd5522");
    sticker.getContext("2d").clearRect(0, 0, 2, 4);
    const { images } = await inspectImages(
      root,
      [plain, keyed, sticker.toBuffer("image/webp")],
      "info",
      signal
    );
    expect(images).toMatchObject([
      { format: "png", alpha: false, transparent_ratio: 0 },
      { format: "png", alpha: true, transparent_ratio: 0.5 },
      { format: "webp", alpha: true, transparent_ratio: 0.5 },
    ]);
  });

  it("decodes the PNG pixels when a provenance chunk contains an SVG thumbnail", async () => {
    const png = solid("#0080ff", 7, 3).toBuffer("image/png");
    const source = Buffer.concat([
      png.subarray(0, 33),
      pngChunk("caBX", Buffer.from('<svg width="1" height="1"></svg>')),
      png.subarray(33),
    ]);
    const result = await inspectImages(root, [source], "info", signal);
    expect(result.images[0]).toMatchObject({
      format: "png",
      width: 7,
      height: 3,
      transparent_ratio: 0,
    });
  });

  it("measures full transparency separately from partial alpha and detects opaque RGBA", async () => {
    const canvas = solid("#ff0000", 2048, 129);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 127, 2048, 2);
    ctx.fillStyle = "#ff000080";
    ctx.fillRect(0, 127, 2048, 1);
    const opaqueRgba = solid("#008000").toBuffer("image/png");
    const jpeg = solid("#0000ff").toBuffer("image/jpeg");
    expect(opaqueRgba[25]).toBe(6);
    const result = await inspectImages(
      root,
      [canvas.toBuffer("image/png"), opaqueRgba, jpeg],
      "info",
      signal
    );
    expect(result).toEqual({
      images: [
        {
          width: 2048,
          height: 129,
          format: "png",
          alpha: true,
          transparent_ratio: 1 / 129,
        },
        {
          width: 4,
          height: 4,
          format: "png",
          alpha: true,
          transparent_ratio: 0,
        },
        {
          width: 4,
          height: 4,
          format: "jpeg",
          alpha: false,
          transparent_ratio: 0,
        },
      ],
    });
  });

  it("uses a larger auto pair for comparing wide scenes without cropping either edge", async () => {
    const scene = solid("#112233", 1600, 900);
    const ctx = scene.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 50, 900);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(1550, 0, 50, 900);
    const bytes = scene.toBuffer("image/png");
    const pair = await inspectImages(root, [bytes, bytes], "auto", signal);
    const preview = await decodePreview(pair.preview);
    expect(preview.image.width).toBe(1328);
    expect(preview.image.height).toBe(516);
    for (const x of [16, 672]) {
      const pixel = (dx: number) =>
        Array.from(preview.ctx.getImageData(x + dx, 276, 1, 1).data);
      expect(pixel(5)).toEqual([255, 0, 0, 255]);
      expect(pixel(634)).toEqual([0, 0, 255, 255]);
    }
  });

  it("keeps input order across rows in a full sheet", async () => {
    const colors = Array.from({ length: 12 }, (_, i) => [20 * i, 80, 220]);
    const inputs = colors.map((rgb) =>
      solid(`rgb(${rgb.join(",")})`).toBuffer("image/png")
    );
    const { preview, images } = await inspectImages(
      root,
      inputs,
      "auto",
      signal
    );
    expect(images).toHaveLength(12);
    const { ctx } = await decodePreview(preview);
    for (const [i, rgb] of colors.entries()) {
      const x = 16 + (i % 3) * 304;
      const y = 16 + Math.floor(i / 3) * 276;
      expect(Array.from(ctx.getImageData(x + 144, y + 148, 1, 1).data)).toEqual(
        [...rgb, 255]
      );
    }
  });

  it("composites transparent and semitransparent pixels against both backgrounds", async () => {
    const canvas = createCanvas(8, 4);
    const graphics = canvas.getContext("2d");
    graphics.fillStyle = "rgba(255, 0, 0, 0.5)";
    graphics.fillRect(4, 0, 4, 4);
    const { preview, images } = await inspectImages(
      root,
      [canvas.toBuffer("image/png")],
      "contrast",
      signal
    );
    expect(images[0].transparent_ratio).toBe(0.5);
    const { ctx } = await decodePreview(preview);
    const pixel = (x: number) =>
      Array.from(ctx.getImageData(x, 164, 1, 1).data);
    expect(pixel(96)).toEqual([245, 245, 245, 255]);
    expect(pixel(424)).toEqual([32, 36, 43, 255]);
    expect(pixel(256)[0]).toBeGreaterThan(245);
    expect(pixel(584)[0]).toBeGreaterThan(130);
    expect(pixel(584)[0]).toBeLessThan(160);
  });

  it("only renders an auto preview for a single image above either threshold", async () => {
    const ordinary = solid("#149db1", 2048, 32).toBuffer("image/png");
    const wide = solid("#149db1", 3000, 1500).toBuffer("image/png");
    // A valid ancillary chunk makes a small image exceed the byte threshold.
    const padded = Buffer.concat([
      ordinary.subarray(0, 33),
      pngChunk(
        "tEXt",
        Buffer.concat([
          Buffer.from("Comment\0"),
          Buffer.alloc(4 * 1024 ** 2, 65),
        ])
      ),
      ordinary.subarray(33),
    ]);
    expect(
      (await inspectImages(root, [ordinary], "auto", signal)).preview
    ).toBeUndefined();
    const resized = await inspectImages(root, [wide], "auto", signal);
    expect(resized.images[0]).toMatchObject({ width: 3000, height: 1500 });
    expect((await decodePreview(resized.preview)).image).toMatchObject({
      width: 2048,
      height: 1024,
    });
    const repacked = await inspectImages(root, [padded], "auto", signal);
    expect((await decodePreview(repacked.preview)).image).toMatchObject({
      width: 2048,
      height: 32,
    });
    expect(
      (await inspectImages(root, [wide], "info", signal)).preview
    ).toBeUndefined();
  }, 15000);

  it("rejects oversized source dimensions and preserves cancellation", async () => {
    const png = solid("#fff").toBuffer("image/png");
    const oversized = Buffer.from(png);
    oversized.writeUInt32BE(60000, 16);
    oversized.writeUInt32BE(crc32(oversized.subarray(12, 29)), 29);
    await expect(
      inspectImages(root, [png, oversized], "info", signal)
    ).rejects.toThrow(/第 2 张图片.*像素过多/);
    const controller = new AbortController();
    const pending = inspectImages(root, [png], "auto", controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      inspectImages(root, [png], "auto", controller.signal)
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      inspectImages(root, [png], "info", signal)
    ).resolves.toHaveProperty("images.0.width", 4);
  });
});
